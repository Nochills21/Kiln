"""Local training loop for the Kiln model.

Runs fully on CPU: tokenises local corpus items with the Kiln tokenizer, cuts
fixed-length windows, trains with AdamW + cosine schedule + gradient clipping,
evaluates on a held-out split, and writes a checkpoint and a JSONL log.

CLI:
  python -m kiln_model.train tokenize --corpus model/corpus.json \
      --tokenizer-out kiln_model/artifacts/tokenizer.json --vocab-size 512
  python -m kiln_model.train train --corpus model/corpus.json \
      --tokenizer kiln_model/artifacts/tokenizer.json \
      --out-dir kiln_model/artifacts --steps 300
"""
from __future__ import annotations

import argparse
import json
import math
import random
import time
from pathlib import Path

import torch
import torch.nn.functional as F

from .model import KilnConfig, KilnModel
from .tokenizer import KilnTokenizer

USER = "<|user|>"
ASSISTANT = "<|assistant|>"
EOS = "<|endoftext|>"


def format_example(item: dict) -> str:
    return (
        f"{USER}\n{item.get('prompt', '')}\n"
        f"{ASSISTANT}\n{item.get('answer', '')}{EOS}"
    )


def build_sequences(items, tokenizer, seq_len):
    """Tokenise items into one stream and cut it into (x, y) windows."""
    stream = []
    for item in items:
        stream.extend(tokenizer.encode(format_example(item)))
    stream = torch.tensor(stream, dtype=torch.long)
    xs, ys = [], []
    for start in range(0, len(stream) - seq_len - 1 + 1, seq_len):
        chunk = stream[start:start + seq_len + 1]
        if chunk.numel() < seq_len + 1:
            break
        xs.append(chunk[:-1])
        ys.append(chunk[1:])
    if not xs:
        raise ValueError("not enough tokens for one window")
    return torch.stack(xs), torch.stack(ys)


def prepare_data(corpus_path, tokenizer, seq_len=64, max_items=1200, seed=7,
                 val_fraction=0.05):
    items = json.loads(Path(corpus_path).read_text(encoding="utf-8"))
    rng = random.Random(seed)
    order = list(range(len(items)))
    rng.shuffle(order)
    chosen = [items[i] for i in order[:max_items]]
    n_val = max(4, int(len(chosen) * val_fraction))
    val_items = chosen[:n_val]
    train_items = chosen[n_val:]
    x_tr, y_tr = build_sequences(train_items, tokenizer, seq_len)
    x_va, y_va = build_sequences(val_items, tokenizer, seq_len)
    return {
        "train_x": x_tr, "train_y": y_tr,
        "val_x": x_va, "val_y": y_va,
        "train_items": len(train_items), "val_items": len(val_items),
        "train_tokens": int(x_tr.numel()), "val_tokens": int(x_va.numel()),
    }


@torch.no_grad()
def evaluate(model, xs, ys, batch_size=16, use_adaptive=None):
    was_training = model.training
    model.eval()
    total_ce = 0.0
    total_correct = 0
    total_tokens = 0
    layers_sum = 0.0
    n_batches = 0
    for start in range(0, xs.shape[0], batch_size):
        x = xs[start:start + batch_size]
        y = ys[start:start + batch_size]
        logits, _, stats = model(x, targets=y, use_adaptive=use_adaptive)
        ce = F.cross_entropy(
            logits.reshape(-1, logits.shape[-1]), y.reshape(-1)
        ).item()
        total_ce += ce * x.numel()
        total_correct += int((logits.argmax(dim=-1) == y).sum().item())
        total_tokens += x.numel()
        layers_sum += stats["mean_layers_used"]
        n_batches += 1
    model.train(was_training)
    mean_ce = total_ce / max(1, total_tokens)
    return {
        "loss": mean_ce,
        "perplexity": math.exp(min(mean_ce, 20.0)),
        "token_accuracy": total_correct / max(1, total_tokens),
        "tokens": total_tokens,
        "mean_layers_used": layers_sum / max(1, n_batches),
    }


def save_checkpoint(path, model, cfg, step, meta=None):
    payload = {
        "format": "kiln-checkpoint-v1",
        "config": cfg.to_dict(),
        "model": model.state_dict(),
        "step": int(step),
    }
    if meta:
        for k, v in meta.items():
            if isinstance(v, (int, float, str, bool)):
                payload[k] = v
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(payload, path)
    return path


def load_checkpoint(path):
    payload = torch.load(path, map_location="cpu", weights_only=True)
    if payload.get("format") != "kiln-checkpoint-v1":
        raise ValueError("not a kiln-checkpoint-v1 file")
    cfg = KilnConfig.from_dict(payload["config"])
    model = KilnModel(cfg)
    model.load_state_dict(payload["model"])
    model.eval()
    return model, cfg, payload


def train_model(corpus_path, tokenizer_path, out_dir, steps=300, batch_size=8,
                seq_len=64, lr=3e-3, weight_decay=0.01, max_items=1200,
                seed=7, dim=96, n_layers=4, n_heads=4, ffn_dim=192,
                n_experts=4, n_experts_active=2, moe_start_layer=2,
                adaptive=True, exit_threshold=0.85, min_layers=2,
                eval_every=50, log_every=10, gradient_clip=1.0):
    torch.manual_seed(seed)
    random.seed(seed)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tok = KilnTokenizer.load(tokenizer_path)
    cfg = KilnConfig(
        vocab_size=tok.vocab_size, dim=dim, n_layers=n_layers, n_heads=n_heads,
        ffn_dim=ffn_dim, max_seq_len=max(seq_len, 128), n_experts=n_experts,
        n_experts_active=n_experts_active, moe_start_layer=moe_start_layer,
        adaptive=adaptive, exit_threshold=exit_threshold, min_layers=min_layers,
    )
    data = prepare_data(corpus_path, tok, seq_len=seq_len,
                        max_items=max_items, seed=seed)
    model = KilnModel(cfg)
    n_params = model.num_parameters()
    print(f"[kiln-train] params={n_params:,} vocab={cfg.vocab_size} "
          f"windows={data['train_x'].shape[0]} val_windows={data['val_x'].shape[0]}")

    optimizer = torch.optim.AdamW(
        model.parameters(), lr=lr, weight_decay=weight_decay
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
        optimizer, T_max=max(1, steps), eta_min=lr * 0.05
    )
    rng = random.Random(seed + 1)
    n_train = data["train_x"].shape[0]
    history = []
    start_time = time.time()
    last_val = {}

    for step in range(1, steps + 1):
        model.train()
        idx = torch.tensor(
            [rng.randrange(n_train) for _ in range(batch_size)], dtype=torch.long
        )
        x = data["train_x"][idx]
        y = data["train_y"][idx]
        _, loss, stats = model(x, targets=y)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), gradient_clip)
        optimizer.step()
        scheduler.step()

        rec = {
            "step": step,
            "train_loss": round(float(loss.item()), 4),
            "lr": round(float(scheduler.get_last_lr()[0]), 6),
            "mean_layers_used": round(float(stats["mean_layers_used"]), 3),
            "elapsed_ms": int((time.time() - start_time) * 1000),
        }
        if step % eval_every == 0 or step == steps:
            val = evaluate(model, data["val_x"], data["val_y"])
            last_val = val
            rec["val_loss"] = round(val["loss"], 4)
            rec["val_perplexity"] = round(val["perplexity"], 2)
            rec["val_token_accuracy"] = round(val["token_accuracy"], 4)
        history.append(rec)
        if step % log_every == 0 or step == steps:
            msg = (f"[kiln-train] step {step}/{steps} train_loss="
                   f"{rec['train_loss']:.3f} depth={rec['mean_layers_used']:.2f}"
                   f"/{cfg.n_layers} elapsed={rec['elapsed_ms']}ms")
            if "val_loss" in rec:
                msg += (f" val_loss={rec['val_loss']:.3f}"
                        f" ppl={rec['val_perplexity']:.1f}"
                        f" acc={rec['val_token_accuracy']:.3f}")
            print(msg)

    elapsed = time.time() - start_time
    meta = {
        "seed": seed, "max_items": max_items, "seq_len": seq_len,
        "steps": steps, "batch_size": batch_size, "lr": lr,
        "val_loss": float(last_val.get("loss", 0.0)),
        "val_perplexity": float(last_val.get("perplexity", 0.0)),
        "val_token_accuracy": float(last_val.get("token_accuracy", 0.0)),
        "parameters": n_params,
        "train_seconds": round(elapsed, 2),
    }
    ckpt_path = save_checkpoint(out / "checkpoint.pt", model, cfg, steps, meta)
    log_path = out / "training_log.jsonl"
    with log_path.open("w", encoding="utf-8") as fh:
        for rec in history:
            fh.write(json.dumps(rec) + "\n")
    summary = {
        "checkpoint": str(ckpt_path),
        "tokenizer": str(tokenizer_path),
        "parameters": n_params,
        "estimated_parameters": cfg and KilnModel(cfg).summary()["estimated_parameters"],
        "train_seconds": round(elapsed, 2),
        "steps": steps,
        "log": str(log_path),
        "final": {
            "val_loss": round(float(last_val.get("loss", 0.0)), 4),
            "val_perplexity": round(float(last_val.get("perplexity", 0.0)), 2),
            "val_token_accuracy": round(float(last_val.get("token_accuracy", 0.0)), 4),
            "mean_layers_used": round(float(last_val.get("mean_layers_used", 0.0)), 3),
        },
    }
    (out / "train_summary.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    return summary


def main(argv=None):
    ap = argparse.ArgumentParser(description="Kiln local model trainer")
    sub = ap.add_subparsers(dest="cmd", required=True)

    t = sub.add_parser("tokenize", help="train the Kiln tokenizer")
    t.add_argument("--corpus", default="model/corpus.json")
    t.add_argument("--tokenizer-out", default="kiln_model/artifacts/tokenizer.json")
    t.add_argument("--vocab-size", type=int, default=512)
    t.add_argument("--max-items", type=int, default=1500)
    t.add_argument("--max-words", type=int, default=8000)

    r = sub.add_parser("train", help="train a Kiln model checkpoint")
    r.add_argument("--corpus", default="model/corpus.json")
    r.add_argument("--tokenizer", default="kiln_model/artifacts/tokenizer.json")
    r.add_argument("--out-dir", default="kiln_model/artifacts")
    r.add_argument("--steps", type=int, default=300)
    r.add_argument("--batch-size", type=int, default=8)
    r.add_argument("--seq-len", type=int, default=64)
    r.add_argument("--lr", type=float, default=3e-3)
    r.add_argument("--max-items", type=int, default=1200)
    r.add_argument("--seed", type=int, default=7)
    r.add_argument("--dim", type=int, default=96)
    r.add_argument("--layers", type=int, default=4)
    r.add_argument("--heads", type=int, default=4)
    r.add_argument("--ffn", type=int, default=192)
    r.add_argument("--experts", type=int, default=4)
    r.add_argument("--experts-active", type=int, default=2)
    r.add_argument("--moe-start-layer", type=int, default=2)
    r.add_argument("--exit-threshold", type=float, default=0.85)
    r.add_argument("--min-layers", type=int, default=2)
    r.add_argument("--eval-every", type=int, default=50)
    r.add_argument("--log-every", type=int, default=10)

    args = ap.parse_args(argv)
    if args.cmd == "tokenize":
        tok = KilnTokenizer.train_from_corpus(
            args.corpus, args.tokenizer_out, vocab_size=args.vocab_size,
            max_items=args.max_items, max_words=args.max_words,
        )
        print(json.dumps(tok.stats(), indent=2))
    else:
        summary = train_model(
            corpus_path=args.corpus, tokenizer_path=args.tokenizer,
            out_dir=args.out_dir, steps=args.steps,
            batch_size=args.batch_size, seq_len=args.seq_len, lr=args.lr,
            max_items=args.max_items, seed=args.seed, dim=args.dim,
            n_layers=args.layers, n_heads=args.heads, ffn_dim=args.ffn,
            n_experts=args.experts, n_experts_active=args.experts_active,
            moe_start_layer=args.moe_start_layer,
            exit_threshold=args.exit_threshold, min_layers=args.min_layers,
            eval_every=args.eval_every, log_every=args.log_every,
        )
        print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
