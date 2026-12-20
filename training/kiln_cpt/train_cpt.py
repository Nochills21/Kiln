#!/usr/bin/env python3
"""Continued pretraining (CPT) of a small open base model on Kiln's domain.

Default: full-parameter CPT of HuggingFaceTB/SmolLM2-360M (Apache-2.0) on the
corpus from build_domain_corpus.py, with replay of FineWeb-Edu (part of
SmolLM2's own pretraining data) so the model keeps its general ability.

    python training/kiln_cpt/train_cpt.py --out training/runs/cpt-360m-001

Built for a laptop GPU (AMD Radeon 860M through ROCm, which PyTorch exposes as
"cuda"), and it also runs on NVIDIA or, slowly, CPU:
- fp32 master weights with bf16 autocast, gradient checkpointing on;
- checkpoints every --save-every steps and on Ctrl+C, and resumes from the
  last checkpoint automatically, so the laptop can sleep between sessions;
- measures domain and general perplexity before and after, and writes
  report.json with an accept/reject decision (see cpt_core.decide).

`--smoke` trains a tiny random model with a tokenizer built on the spot, so
the whole loop can be tested offline in seconds.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import random
import shutil
import signal
import sys
import time
from pathlib import Path
from typing import Any, Iterator

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import lora  # noqa: E402
from cpt_core import choose_precision, decide, is_heldout, plan_tokens, steps_for, wsd_lr_factor  # noqa: E402

TRAINING = HERE.parent
DEFAULT_DOMAIN = TRAINING / "data" / "domain"
BASE_MODEL = "HuggingFaceTB/SmolLM2-360M"
BASE_LICENCE = "Apache-2.0"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model", default=BASE_MODEL)
    p.add_argument("--domain-dir", type=Path, default=DEFAULT_DOMAIN)
    p.add_argument("--replay-dataset", default="HuggingFaceFW/fineweb-edu")
    p.add_argument("--replay-config", default="sample-10BT")
    p.add_argument("--replay-file", type=Path, default=None, help="local JSONL with a 'text' field instead of streaming")
    p.add_argument("--replay-ratio", type=float, default=0.4)
    p.add_argument("--replay-heldout-percent", type=int, default=1, help="replay docs kept for general eval only")
    p.add_argument("--domain-epochs", type=float, default=3.0, help="passes over the domain corpus")
    p.add_argument("--tokens", type=int, default=None, help="override the planned total token budget")
    p.add_argument("--seq-len", type=int, default=2048)
    p.add_argument("--micro-batch", type=int, default=2)
    p.add_argument("--grad-accum", type=int, default=16)
    p.add_argument("--lr", type=float, default=2e-4, help="peak LR after re-warming")
    p.add_argument("--min-lr-ratio", type=float, default=0.1)
    p.add_argument("--warmup-frac", type=float, default=0.01)
    p.add_argument("--decay-frac", type=float, default=0.15)
    p.add_argument("--weight-decay", type=float, default=0.1)
    p.add_argument("--eval-tokens", type=int, default=200_000)
    p.add_argument("--eval-every", type=int, default=0, help="steps between evals (0 = only before and after)")
    p.add_argument("--save-every", type=int, default=50)
    p.add_argument("--max-steps", type=int, default=None, help="stop early (for timing runs)")
    p.add_argument("--max-general-increase", type=float, default=0.05)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--device", default="auto")
    p.add_argument("--no-grad-checkpointing", action="store_true")
    p.add_argument("--seed", type=int, default=1234)
    p.add_argument("--precision", choices=["auto", "bf16", "fp16", "fp32"], default="auto")
    p.add_argument("--lora-rank", type=int, default=0, help="0 = full training; e.g. 64 to fit 1.7B on a 16 GB GPU")
    p.add_argument("--smoke", action="store_true", help="tiny random model and local tokenizer (offline test)")
    return p.parse_args(argv)


# --- data ------------------------------------------------------------------------

def read_jsonl(path: Path) -> list[dict[str, Any]]:
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def domain_texts(docs: list[Any], seed: int, start: int, counter: dict[str, int]) -> Iterator[Any]:
    """Endless, reshuffled-per-epoch domain documents (text or token ids), resumable by doc count."""
    index = 0
    epoch = 0
    while True:
        order = list(range(len(docs)))
        random.Random(f"{seed}:epoch:{epoch}").shuffle(order)
        for position in order:
            if index >= start:
                counter["domain_docs"] = index + 1
                yield docs[position]
            index += 1
        epoch += 1


HELDOUT_SCAN_LIMIT = 100_000  # replay docs scanned to collect the general eval set


def replay_source(args: argparse.Namespace, repeat: bool) -> Iterator[str]:
    if args.replay_file:
        while True:  # a small local file is repeated for training
            for row in read_jsonl(args.replay_file):
                yield row["text"]
            if not repeat:
                return
    from datasets import load_dataset

    stream = load_dataset(args.replay_dataset, args.replay_config, split="train", streaming=True)
    for row in stream:
        yield row["text"]


def replay_texts(args: argparse.Namespace, start: int, counter: dict[str, int], heldout: bool) -> Iterator[str]:
    """Replay documents; held-out documents (by hash) are kept for eval only."""
    for index, text in enumerate(replay_source(args, repeat=not heldout)):
        if heldout and index >= HELDOUT_SCAN_LIMIT:
            return
        if not heldout and index < start:
            continue
        if is_heldout(text, args.replay_heldout_percent) != heldout:
            continue
        if not heldout:
            counter["replay_docs"] = index + 1
        yield text


def sequences(texts: Iterator[str], tokenizer, seq_len: int) -> Iterator[list[int]]:
    eos = tokenizer.eos_token_id
    buffer: list[int] = []
    for text in texts:
        buffer.extend(tokenizer(text, add_special_tokens=False)["input_ids"])
        buffer.append(eos)
        while len(buffer) >= seq_len:
            yield buffer[:seq_len]
            buffer = buffer[seq_len:]


def id_sequences(docs: Iterator[list[int]], seq_len: int) -> Iterator[list[int]]:
    """Pack already-tokenized documents (each ending in EOS) into fixed-length rows."""
    buffer: list[int] = []
    for ids in docs:
        buffer.extend(ids)
        while len(buffer) >= seq_len:
            yield buffer[:seq_len]
            buffer = buffer[seq_len:]


def tokenize_all(texts: list[str], tokenizer, batch: int = 256) -> list[list[int]]:
    """Batched tokenization (fast tokenizers use every CPU core); EOS appended."""
    eos = tokenizer.eos_token_id
    out: list[list[int]] = []
    for i in range(0, len(texts), batch):
        for ids in tokenizer(texts[i : i + batch], add_special_tokens=False)["input_ids"]:
            out.append(ids + [eos])
    return out


def prefetch_replay(args: argparse.Namespace, tokenizer, needed: int, cache: Path) -> "array":
    """Download and tokenize all the replay text the run needs, before training.

    Streaming and tokenizing inside the training loop left the GPU waiting on
    the network and one CPU core (stage 1 on a T4 ran at ~1,000 tokens/s).
    The tokens are cached next to the run, so a resumed run starts at once.
    """
    from array import array

    if cache.exists():
        tokens = array("i")
        with cache.open("rb") as handle:
            tokens.frombytes(handle.read())
        if len(tokens) >= needed:
            print(f"replay: {len(tokens):,} cached tokens")
            return tokens
    started = time.time()
    tokens = array("i")
    batch: list[str] = []
    counter: dict[str, int] = {}
    for text in replay_texts(args, 0, counter, heldout=False):
        batch.append(text)
        if len(batch) == 512:
            for ids in tokenize_all(batch, tokenizer):
                tokens.extend(ids)
            batch = []
            if len(tokens) >= needed:
                break
            print(f"replay: {len(tokens):,}/{needed:,} tokens ({time.time() - started:.0f}s)", flush=True)
    if batch and len(tokens) < needed:
        for ids in tokenize_all(batch, tokenizer):
            tokens.extend(ids)
    tmp = cache.with_suffix(".tmp")
    with tmp.open("wb") as handle:
        tokens.tofile(handle)
    os.replace(tmp, cache)
    print(f"replay: {len(tokens):,} tokens ready in {time.time() - started:.0f}s")
    return tokens


def replay_rows(tokens, seq_len: int, start: int, counter: dict[str, int]) -> Iterator[list[int]]:
    """Fixed-length rows from the prefetched replay tokens, resumable by row."""
    rows = max(1, len(tokens) // seq_len)
    index = start
    while True:
        offset = (index % rows) * seq_len  # wraps only if the plan outgrew the prefetch
        index += 1
        counter["replay_rows"] = index
        yield tokens[offset : offset + seq_len].tolist()


def take_tokens(seqs: Iterator[list[int]], tokens: int) -> list[list[int]]:
    out: list[list[int]] = []
    while sum(len(s) for s in out) < tokens:
        try:
            out.append(next(seqs))
        except StopIteration:
            break
    return out


# --- model -----------------------------------------------------------------------

def smoke_model_and_tokenizer(texts: list[str]):
    from tokenizers import Tokenizer, models, pre_tokenizers, trainers
    from transformers import LlamaConfig, LlamaForCausalLM, PreTrainedTokenizerFast

    raw = Tokenizer(models.BPE(unk_token="<unk>"))
    raw.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
    raw.train_from_iterator(texts, trainers.BpeTrainer(vocab_size=512, special_tokens=["<unk>", "</s>"]))
    tokenizer = PreTrainedTokenizerFast(tokenizer_object=raw, unk_token="<unk>", eos_token="</s>")
    config = LlamaConfig(
        vocab_size=len(tokenizer), hidden_size=64, intermediate_size=128, num_hidden_layers=2,
        num_attention_heads=4, num_key_value_heads=2, max_position_embeddings=512,
        eos_token_id=tokenizer.eos_token_id, tie_word_embeddings=True,
    )
    return LlamaForCausalLM(config), tokenizer


def load_model_and_tokenizer(args: argparse.Namespace, domain_docs: list[str], dtype=None):
    if args.smoke:
        return smoke_model_and_tokenizer(domain_docs[:200])
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(args.model)
    # fp32 master weights for full training (compute in bf16/fp16 under
    # autocast); a frozen 16-bit base for LoRA.
    model = AutoModelForCausalLM.from_pretrained(args.model, torch_dtype=dtype or torch.float32, attn_implementation="sdpa")
    return model, tokenizer


def pick_device(name: str):
    import torch

    if name != "auto":
        return torch.device(name)
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def hardware(device) -> dict[str, Any]:
    import torch

    info = {"torch": torch.__version__, "hip": getattr(torch.version, "hip", None), "cuda": torch.version.cuda,
            "device": str(device), "platform": platform.platform(), "python": platform.python_version()}
    if device.type == "cuda":
        info["gpu"] = torch.cuda.get_device_name(device)
    return info


def perplexity(model, seqs: list[list[int]], device, micro_batch: int, autocast) -> float:
    import torch

    if not seqs:
        return float("nan")
    model.eval()
    total_loss, total_tokens = 0.0, 0
    with torch.no_grad():
        for i in range(0, len(seqs), micro_batch):
            batch = torch.tensor(seqs[i : i + micro_batch], dtype=torch.long, device=device)
            with autocast():
                loss = model(input_ids=batch, labels=batch).loss
            n = batch.numel() - batch.shape[0]  # predicted positions
            total_loss += float(loss) * n
            total_tokens += n
    model.train()
    return math.exp(total_loss / max(1, total_tokens))


def keep_awake() -> None:
    """Ask Windows not to sleep while this process trains (released on exit)."""
    if sys.platform != "win32":
        return
    import ctypes

    ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
    ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)


# --- training ----------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    import torch

    torch.manual_seed(args.seed)
    args.out.mkdir(parents=True, exist_ok=True)
    device = pick_device(args.device)
    capability = torch.cuda.get_device_capability(device) if device.type == "cuda" and not getattr(torch.version, "hip", None) else None
    precision = choose_precision(args.precision, device.type, capability)
    compute_dtype = {"bf16": torch.bfloat16, "fp16": torch.float16}.get(precision)
    # fp16 needs loss scaling; bf16 and fp32 do not.
    scaler = torch.amp.GradScaler("cuda", enabled=precision == "fp16")
    print(f"precision: {precision}")

    def autocast():
        if compute_dtype is not None:
            return torch.autocast(device_type="cuda", dtype=compute_dtype)
        return torch.autocast(device_type=device.type, enabled=False)

    domain_train = [row["text"] for row in read_jsonl(args.domain_dir / "domain_train.jsonl")]
    domain_eval = [row["text"] for row in read_jsonl(args.domain_dir / "domain_eval.jsonl")]
    if not domain_train:
        raise SystemExit(f"no domain documents in {args.domain_dir}; run build_domain_corpus.py first")

    model, tokenizer = load_model_and_tokenizer(args, domain_train, lora.base_dtype(precision, args.lora_rank > 0))
    if args.smoke:
        args.seq_len = min(args.seq_len, 128)
    if not args.no_grad_checkpointing and not args.smoke:
        model.gradient_checkpointing_enable()
        model.config.use_cache = False
    if args.lora_rank > 0:
        model = lora.apply(model, args.lora_rank)
    model.to(device)

    domain_ids = tokenize_all(domain_train, tokenizer)
    domain_tokens = sum(len(ids) for ids in domain_ids)
    total_tokens = args.tokens or plan_tokens(domain_tokens, args.domain_epochs, args.replay_ratio)
    total_steps = steps_for(total_tokens, args.seq_len, args.micro_batch, args.grad_accum)
    run_steps = min(total_steps, args.max_steps) if args.max_steps else total_steps

    decay, no_decay = [], []
    for name, param in model.named_parameters():
        if not param.requires_grad:
            continue
        (no_decay if param.ndim < 2 or "norm" in name.lower() else decay).append(param)
    optimizer = torch.optim.AdamW(
        [{"params": decay, "weight_decay": args.weight_decay}, {"params": no_decay, "weight_decay": 0.0}],
        lr=args.lr, betas=(0.9, 0.95), eps=1e-8,
    )

    eval_counter: dict[str, int] = {}
    domain_eval_seqs = take_tokens(sequences(iter(domain_eval), tokenizer, args.seq_len), args.eval_tokens)
    general_eval_seqs = take_tokens(sequences(replay_texts(args, 0, eval_counter, heldout=True), tokenizer, args.seq_len), args.eval_tokens)

    checkpoint_path = args.out / "checkpoint.pt"
    state = {"step": 0, "domain_docs": 0, "replay_rows": 0, "tokens_seen": 0, "seconds": 0.0, "before": None}
    if checkpoint_path.exists():
        saved = torch.load(checkpoint_path, map_location="cpu", weights_only=False)
        if saved.get("total_steps") != total_steps or saved.get("model") != args.model:
            raise SystemExit("checkpoint.pt belongs to a different run plan; use a new --out directory")
        lora.load_checkpoint_state(model, saved["model_state"])
        optimizer.load_state_dict(saved["optimizer_state"])
        state.update(saved["state"])
        print(f"resumed at step {state['step']}/{total_steps}")

    if state["before"] is None:
        state["before"] = {
            "domain": perplexity(model, domain_eval_seqs, device, args.micro_batch, autocast),
            "general": perplexity(model, general_eval_seqs, device, args.micro_batch, autocast),
        }
    print(f"plan: {total_tokens:,} tokens = {total_steps} steps; domain corpus {domain_tokens:,} tokens; "
          f"before ppl domain {state['before']['domain']:.2f} general {state['before']['general']:.2f}")

    # All data is tokenized before the first step, so the GPU never waits.
    replay_needed = int(total_tokens * args.replay_ratio * 1.1) + args.seq_len * args.micro_batch * args.grad_accum
    replay_tokens = prefetch_replay(args, tokenizer, replay_needed, args.out / "replay_tokens.bin")
    counter = {"domain_docs": state["domain_docs"], "replay_rows": state.get("replay_rows", 0)}
    domain_seqs = id_sequences(domain_texts(domain_ids, args.seed, state["domain_docs"], counter), args.seq_len)
    replay_seqs = replay_rows(replay_tokens, args.seq_len, counter["replay_rows"], counter)

    def save_checkpoint() -> None:
        payload = {
            "model": args.model, "total_steps": total_steps,
            "model_state": lora.checkpoint_state(model), "optimizer_state": optimizer.state_dict(),
            "state": {**state, "domain_docs": counter["domain_docs"], "replay_rows": counter["replay_rows"]},
        }
        tmp = checkpoint_path.with_suffix(".tmp")
        torch.save(payload, tmp)
        os.replace(tmp, checkpoint_path)

    stop = {"now": False}
    signal.signal(signal.SIGINT, lambda *_: stop.__setitem__("now", True))
    keep_awake()

    metrics = (args.out / "metrics.jsonl").open("a", encoding="utf-8")
    model.train()
    started = time.time() - state["seconds"]
    while state["step"] < run_steps and not stop["now"]:
        step = state["step"]
        factor = wsd_lr_factor(step, total_steps, args.warmup_frac, args.decay_frac, args.min_lr_ratio)
        for group in optimizer.param_groups:
            group["lr"] = args.lr * factor
        optimizer.zero_grad(set_to_none=True)
        step_loss = torch.zeros((), device=device)
        for micro in range(args.grad_accum):
            pick = random.Random(f"{args.seed}:{step}:{micro}")
            rows = [next(replay_seqs) if pick.random() < args.replay_ratio else next(domain_seqs) for _ in range(args.micro_batch)]
            batch = torch.tensor(rows, dtype=torch.long, device=device)
            with autocast():
                loss = model(input_ids=batch, labels=batch).loss / args.grad_accum
            scaler.scale(loss).backward()
            step_loss += loss.detach()  # no GPU sync per micro-batch
            state["tokens_seen"] += batch.numel()
        step_loss = float(step_loss)  # one sync per optimizer step
        scaler.unscale_(optimizer)
        grad_norm = float(torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0))
        scaler.step(optimizer)
        scaler.update()
        state["step"] += 1
        state["seconds"] = time.time() - started
        record = {"step": state["step"], "loss": round(step_loss, 4), "lr": args.lr * factor, "grad_norm": round(grad_norm, 3),
                  "tokens": state["tokens_seen"], "tokens_per_s": round(state["tokens_seen"] / max(1e-9, state["seconds"]), 1)}
        if args.eval_every and state["step"] % args.eval_every == 0:
            record["ppl_domain"] = perplexity(model, domain_eval_seqs, device, args.micro_batch, autocast)
            record["ppl_general"] = perplexity(model, general_eval_seqs, device, args.micro_batch, autocast)
        metrics.write(json.dumps(record) + "\n")
        metrics.flush()
        if state["step"] % 10 == 0 or state["step"] == run_steps:
            print(f"step {state['step']}/{total_steps} loss {step_loss:.3f} lr {args.lr * factor:.2e} {record['tokens_per_s']:.0f} tok/s")
        if state["step"] % args.save_every == 0:
            save_checkpoint()
    metrics.close()

    if state["step"] < total_steps:
        save_checkpoint()
        reason = "interrupted" if stop["now"] else "stopped at --max-steps"
        print(f"{reason} at step {state['step']}/{total_steps}; run the same command to resume")
        (args.out / "progress.json").write_text(json.dumps({"step": state["step"], "total_steps": total_steps,
            "tokens_seen": state["tokens_seen"], "seconds": round(state["seconds"], 1)}, indent=2) + "\n")
        return 130 if stop["now"] else 0

    after = {
        "domain": perplexity(model, domain_eval_seqs, device, args.micro_batch, autocast),
        "general": perplexity(model, general_eval_seqs, device, args.micro_batch, autocast),
    }
    verdict = decide(state["before"], after, args.max_general_increase)
    final = args.out / "final"
    model = lora.merged(model)
    model.save_pretrained(final, safe_serialization=True)
    tokenizer.save_pretrained(final)
    attribution = args.domain_dir / "ATTRIBUTION.md"
    if attribution.exists():
        shutil.copy(attribution, final / "ATTRIBUTION.md")
    (final / "NOTICE").write_text(
        f"This model is a continued-pretraining derivative of {args.model} ({BASE_LICENCE}).\n"
        "Training data attribution: see ATTRIBUTION.md.\n",
        encoding="utf-8",
    )
    domain_manifest = args.domain_dir / "manifest.json"
    report = {
        "model": args.model, "smoke": args.smoke, "steps": state["step"], "tokens_seen": state["tokens_seen"],
        "planned_tokens": total_tokens, "domain_tokens": domain_tokens, "replay_ratio": args.replay_ratio,
        "domain_epochs": args.domain_epochs, "seconds": round(state["seconds"], 1),
        "tokens_per_s": round(state["tokens_seen"] / max(1e-9, state["seconds"]), 1),
        "before": state["before"], "after": after, "decision": verdict.as_dict(),
        "hardware": hardware(device),
        "peak_memory_gb": round(torch.cuda.max_memory_allocated(device) / 1e9, 2) if device.type == "cuda" else None,
        "domain_manifest": json.loads(domain_manifest.read_text(encoding="utf-8"))["outputs"] if domain_manifest.exists() else None,
        "hyperparameters": {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(args).items()},
    }
    (args.out / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    checkpoint_path.unlink(missing_ok=True)
    print(json.dumps({"before": state["before"], "after": after, "decision": verdict.as_dict()}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
