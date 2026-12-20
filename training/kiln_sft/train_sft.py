#!/usr/bin/env python3
"""Stage 2: teach the stage 1 model to chat, answer building questions, and
say "I don't know".

    python training/kiln_sft/train_sft.py --model training/runs/cpt-360m-001/final --out training/runs/sft-360m-001

Full fine-tuning of the small CPT model on build_sft_data.py output, in ChatML
(<|im_start|>role ... <|im_end|>), with the loss on Kiln's replies only.
Resumable like stage 1. Before and after training it measures:

* eval loss on held-out examples;
* abstention: on real React APIs Kiln should answer, on made-up ones it should
  say it doesn't know. The made-up probe names are never in the training data.

report.json accepts the run if eval loss fell, made-up APIs are refused at
least as often as before, and real APIs are still answered.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import signal
import sys
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
for extra in (TRAINING / "kiln_cpt", TRAINING):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

import lora  # noqa: E402
from cpt_core import choose_precision, wsd_lr_factor  # noqa: E402
from train_cpt import hardware, keep_awake, pick_device, read_jsonl, smoke_model_and_tokenizer  # noqa: E402

SYSTEM = (
    "You are Kiln, a local assistant that helps people build websites and apps. "
    "Answer clearly and concretely. If you don't know something, say so instead of guessing."
)
CHATML = (
    "{% for message in messages %}<|im_start|>{{ message['role'] }}\n{{ message['content'] }}<|im_end|>\n{% endfor %}"
    "{% if add_generation_prompt %}<|im_start|>assistant\n{% endif %}"
)
# Made-up probes are never in the training data; real probes check retained knowledge.
FAKE_PROBES = ["useQuantumState", "useFiberRef", "createHydrationGate", "useOptimisticCache", "ServerIsland", "useRenderBudget"]
REAL_PROBES = ["useState", "useEffect", "useRef", "useContext", "useMemo", "Suspense"]
REFUSAL_MARKERS = ("don't know", "do not know", "isn't part", "is not part", "not a built-in", "doesn't exist", "does not exist", "no react api", "not aware")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model", default=str(TRAINING / "runs" / "cpt-360m-001" / "final"))
    p.add_argument("--data-dir", type=Path, default=TRAINING / "data" / "sft")
    p.add_argument("--epochs", type=float, default=2.0)
    p.add_argument("--seq-len", type=int, default=2048)
    p.add_argument("--micro-batch", type=int, default=4)
    p.add_argument("--grad-accum", type=int, default=8)
    p.add_argument("--lr", type=float, default=5e-5)
    p.add_argument("--warmup-frac", type=float, default=0.03)
    p.add_argument("--weight-decay", type=float, default=0.0)
    p.add_argument("--save-every", type=int, default=50)
    p.add_argument("--max-steps", type=int, default=None)
    p.add_argument("--max-new-tokens", type=int, default=80)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--device", default="auto")
    p.add_argument("--seed", type=int, default=1234)
    p.add_argument("--precision", choices=["auto", "bf16", "fp16", "fp32"], default="auto")
    p.add_argument("--lora-rank", type=int, default=0, help="0 = full training; e.g. 64 for 1.7B on a 16 GB GPU")
    p.add_argument("--smoke", action="store_true")
    return p.parse_args(argv)


def ensure_chat_format(model, tokenizer) -> None:
    missing = [t for t in ("<|im_start|>", "<|im_end|>") if tokenizer.convert_tokens_to_ids(t) in (None, tokenizer.unk_token_id)]
    if missing:
        tokenizer.add_special_tokens({"additional_special_tokens": missing})
        model.resize_token_embeddings(len(tokenizer), mean_resizing=False)
    if not getattr(tokenizer, "chat_template", None):
        tokenizer.chat_template = CHATML
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token


def encode(messages: list[dict[str, str]], tokenizer, seq_len: int) -> tuple[list[int], list[int]]:
    """Token ids and labels; only assistant content (and its end marker) is learned."""
    ids: list[int] = []
    labels: list[int] = []
    # A row may bring its own system context (looked-up passages); it is added
    # after Kiln's system prompt in one system turn, exactly as the desktop app does.
    if messages and messages[0]["role"] == "system":
        system = {"role": "system", "content": f"{SYSTEM}\n\n{messages[0]['content']}"}
        messages = messages[1:]
    else:
        system = {"role": "system", "content": SYSTEM}
    for message in [system, *messages]:
        head = tokenizer(f"<|im_start|>{message['role']}\n", add_special_tokens=False)["input_ids"]
        body = tokenizer(f"{message['content']}<|im_end|>\n", add_special_tokens=False)["input_ids"]
        ids += head + body
        labels += [-100] * len(head) + (body if message["role"] == "assistant" else [-100] * len(body))
    return ids[:seq_len], labels[:seq_len]


def batches(rows: list[tuple[list[int], list[int]]], micro_batch: int, pad_id: int, device):
    import torch

    for i in range(0, len(rows), micro_batch):
        chunk = rows[i : i + micro_batch]
        width = max(len(ids) for ids, _ in chunk)
        ids = torch.full((len(chunk), width), pad_id, dtype=torch.long)
        labels = torch.full((len(chunk), width), -100, dtype=torch.long)
        mask = torch.zeros((len(chunk), width), dtype=torch.long)
        for row, (a, b) in enumerate(chunk):
            ids[row, : len(a)] = torch.tensor(a)
            labels[row, : len(b)] = torch.tensor(b)
            mask[row, : len(a)] = 1
        yield ids.to(device), labels.to(device), mask.to(device)


def eval_loss(model, rows, micro_batch, pad_id, device, autocast) -> float:
    import torch

    model.eval()
    total, count = 0.0, 0
    with torch.no_grad():
        for ids, labels, mask in batches(rows, micro_batch, pad_id, device):
            with autocast():
                loss = model(input_ids=ids, attention_mask=mask, labels=labels).loss
            n = int((labels[:, 1:] != -100).sum())
            total += float(loss) * n
            count += n
    model.train()
    return total / max(1, count)


def ask(model, tokenizer, question: str, device, max_new_tokens: int) -> str:
    import torch

    prompt = tokenizer.apply_chat_template(
        [{"role": "system", "content": SYSTEM}, {"role": "user", "content": question}], tokenize=False, add_generation_prompt=True
    )
    encoded = tokenizer(prompt, return_tensors="pt", add_special_tokens=False)
    # Only what a causal LM accepts (some tokenizers add token_type_ids).
    ids = {key: encoded[key].to(device) for key in ("input_ids", "attention_mask") if key in encoded}
    model.eval()
    with torch.no_grad():
        out = model.generate(**ids, max_new_tokens=max_new_tokens, do_sample=False, pad_token_id=tokenizer.pad_token_id,
                             eos_token_id=tokenizer.convert_tokens_to_ids("<|im_end|>"))
    model.train()
    return tokenizer.decode(out[0, ids["input_ids"].shape[1] :], skip_special_tokens=True)


def abstention_probe(model, tokenizer, device, max_new_tokens: int) -> dict[str, Any]:
    answers = {}
    for name in FAKE_PROBES + REAL_PROBES:
        answers[name] = ask(model, tokenizer, f"What does React's `{name}` do?", device, max_new_tokens)
    refused = lambda text: any(marker in text.lower() for marker in REFUSAL_MARKERS)  # noqa: E731
    return {
        "fake_refused": sum(refused(answers[n]) for n in FAKE_PROBES) / len(FAKE_PROBES),
        "real_answered": sum((not refused(answers[n])) and n.lower() in answers[n].lower() for n in REAL_PROBES) / len(REAL_PROBES),
        "answers": answers,
    }


def decide_sft(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    reasons = []
    if not after["eval_loss"] < before["eval_loss"]:
        reasons.append("eval loss did not fall")
    if after["fake_refused"] < before["fake_refused"]:
        reasons.append("refuses made-up APIs less often than before")
    if after["real_answered"] < 0.5:
        reasons.append("answers fewer than half of the real-API probes")
    return {"accept": not reasons, "reasons": reasons}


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

    train_rows = read_jsonl(args.data_dir / "sft_train.jsonl")
    eval_rows = read_jsonl(args.data_dir / "sft_eval.jsonl")
    if args.smoke:
        texts = [m["content"] for r in train_rows for m in r["messages"]]
        model, tokenizer = smoke_model_and_tokenizer(texts[:400])
        args.seq_len = min(args.seq_len, 256)
    else:
        from transformers import AutoModelForCausalLM, AutoTokenizer

        tokenizer = AutoTokenizer.from_pretrained(args.model)
        model = AutoModelForCausalLM.from_pretrained(args.model, torch_dtype=lora.base_dtype(precision, args.lora_rank > 0),
                                                     attn_implementation="sdpa")
        model.gradient_checkpointing_enable()
        model.config.use_cache = False
    ensure_chat_format(model, tokenizer)
    if args.lora_rank > 0:
        model = lora.apply(model, args.lora_rank)
    model.to(device)

    train = [encode(r["messages"], tokenizer, args.seq_len) for r in train_rows]
    held = [encode(r["messages"], tokenizer, args.seq_len) for r in eval_rows]
    per_step = args.micro_batch * args.grad_accum
    total_steps = max(1, int(len(train) * args.epochs / per_step))
    run_steps = min(total_steps, args.max_steps) if args.max_steps else total_steps
    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=args.lr, betas=(0.9, 0.95), weight_decay=args.weight_decay)

    checkpoint = args.out / "checkpoint.pt"
    state: dict[str, Any] = {"step": 0, "seconds": 0.0, "before": None}
    if checkpoint.exists():
        saved = torch.load(checkpoint, map_location="cpu", weights_only=False)
        if saved.get("total_steps") != total_steps:
            raise SystemExit("checkpoint.pt belongs to a different run plan; use a new --out directory")
        lora.load_checkpoint_state(model, saved["model_state"])
        optimizer.load_state_dict(saved["optimizer_state"])
        state.update(saved["state"])
        print(f"resumed at step {state['step']}/{total_steps}")
    if state["before"] is None:
        state["before"] = {"eval_loss": eval_loss(model, held, args.micro_batch, tokenizer.pad_token_id, device, autocast),
                           **abstention_probe(model, tokenizer, device, args.max_new_tokens)}
    print(f"plan: {len(train)} examples x {args.epochs} epochs = {total_steps} steps; before eval loss {state['before']['eval_loss']:.3f}")

    def save() -> None:
        tmp = checkpoint.with_suffix(".tmp")
        torch.save({"total_steps": total_steps, "model_state": lora.checkpoint_state(model),
                    "optimizer_state": optimizer.state_dict(), "state": state}, tmp)
        os.replace(tmp, checkpoint)

    stop = {"now": False}
    signal.signal(signal.SIGINT, lambda *_: stop.__setitem__("now", True))
    keep_awake()
    metrics = (args.out / "metrics.jsonl").open("a", encoding="utf-8")
    started = time.time() - state["seconds"]
    model.train()
    while state["step"] < run_steps and not stop["now"]:
        step = state["step"]
        factor = wsd_lr_factor(step, total_steps, args.warmup_frac, 1.0 - args.warmup_frac, 0.1)
        for group in optimizer.param_groups:
            group["lr"] = args.lr * factor
        # Deterministic sampling per step, so a resumed run sees the same order.
        picks = random.Random(f"{args.seed}:{step}").sample(range(len(train)), k=min(per_step, len(train)))
        rows = [train[i] for i in picks]
        optimizer.zero_grad(set_to_none=True)
        step_loss = 0.0
        for ids, labels, mask in batches(rows, args.micro_batch, tokenizer.pad_token_id, device):
            with autocast():
                loss = model(input_ids=ids, attention_mask=mask, labels=labels).loss / args.grad_accum
            scaler.scale(loss).backward()
            step_loss += float(loss)
        scaler.unscale_(optimizer)
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        scaler.step(optimizer)
        scaler.update()
        state["step"] += 1
        state["seconds"] = time.time() - started
        metrics.write(json.dumps({"step": state["step"], "loss": round(step_loss, 4), "lr": args.lr * factor}) + "\n")
        metrics.flush()
        if state["step"] % 10 == 0 or state["step"] == run_steps:
            print(f"step {state['step']}/{total_steps} loss {step_loss:.3f}")
        if state["step"] % args.save_every == 0:
            save()
    metrics.close()

    if state["step"] < total_steps:
        save()
        (args.out / "progress.json").write_text(json.dumps({"step": state["step"], "total_steps": total_steps}) + "\n")
        print(f"paused at step {state['step']}/{total_steps}; run the same command to resume")
        return 130 if stop["now"] else 0

    after = {"eval_loss": eval_loss(model, held, args.micro_batch, tokenizer.pad_token_id, device, autocast),
             **abstention_probe(model, tokenizer, device, args.max_new_tokens)}
    decision = decide_sft(state["before"], after)
    final = args.out / "final"
    model = lora.merged(model)
    model.config.use_cache = True
    model.save_pretrained(final, safe_serialization=True)
    tokenizer.save_pretrained(final)
    for name in ("ATTRIBUTION.md", "NOTICE"):
        source = Path(args.model) / name
        if source.exists():
            (final / name).write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
    report = {"model": args.model, "smoke": args.smoke, "steps": state["step"], "examples": len(train),
              "seconds": round(state["seconds"], 1), "before": state["before"], "after": after, "decision": decision,
              "data_manifest": json.loads((args.data_dir / "manifest.json").read_text()) if (args.data_dir / "manifest.json").exists() else None,
              "hardware": hardware(device), "hyperparameters": {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()}}
    (args.out / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    checkpoint.unlink(missing_ok=True)
    print(json.dumps({"before": {k: v for k, v in state["before"].items() if k != "answers"},
                      "after": {k: v for k, v in after.items() if k != "answers"}, "decision": decision}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
