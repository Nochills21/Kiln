#!/usr/bin/env python3
"""Measure real training speed on this machine before committing to a budget.

Runs the exact training setup used by train_cpt.py (fp32 master weights, bf16
autocast, gradient checkpointing, AdamW) on random tokens for a few steps,
then reports tokens per second, peak GPU memory, tokens per day, and how long
the planned CPT run would take.

    python training/kiln_cpt/benchmark.py                 # SmolLM2-360M, ~10 min
    python training/kiln_cpt/benchmark.py --steps 5 --smoke
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from cpt_core import plan_tokens  # noqa: E402

DEFAULT_DOMAIN_MANIFEST = HERE.parent / "data" / "domain" / "manifest.json"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model", default="HuggingFaceTB/SmolLM2-360M")
    p.add_argument("--seq-len", type=int, default=2048)
    p.add_argument("--micro-batch", type=int, default=2)
    p.add_argument("--steps", type=int, default=20)
    p.add_argument("--warmup", type=int, default=3)
    p.add_argument("--no-grad-checkpointing", action="store_true")
    p.add_argument("--domain-manifest", type=Path, default=DEFAULT_DOMAIN_MANIFEST)
    p.add_argument("--domain-epochs", type=float, default=3.0)
    p.add_argument("--replay-ratio", type=float, default=0.4)
    p.add_argument("--out", type=Path, default=HERE.parent / "runs" / "benchmark.json")
    p.add_argument("--smoke", action="store_true", help="tiny random model, for testing this script")
    args = p.parse_args(argv)

    import torch
    from transformers import AutoModelForCausalLM, LlamaConfig, LlamaForCausalLM

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if args.smoke:
        args.seq_len = min(args.seq_len, 128)
        model = LlamaForCausalLM(LlamaConfig(vocab_size=512, hidden_size=64, intermediate_size=128, num_hidden_layers=2,
                                             num_attention_heads=4, num_key_value_heads=2, max_position_embeddings=256))
    else:
        model = AutoModelForCausalLM.from_pretrained(args.model, torch_dtype=torch.float32, attn_implementation="sdpa")
        if not args.no_grad_checkpointing:
            model.gradient_checkpointing_enable()
            model.config.use_cache = False
    model.to(device).train()
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-5, betas=(0.9, 0.95))
    use_bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()
    vocab = model.config.vocab_size

    def step() -> None:
        batch = torch.randint(0, vocab, (args.micro_batch, args.seq_len), device=device)
        with torch.autocast(device_type=device.type, dtype=torch.bfloat16, enabled=use_bf16):
            loss = model(input_ids=batch, labels=batch).loss
        loss.backward()
        optimizer.step()
        optimizer.zero_grad(set_to_none=True)

    def sync() -> None:
        if device.type == "cuda":
            torch.cuda.synchronize()

    for _ in range(args.warmup):
        step()
    sync()
    if device.type == "cuda":
        torch.cuda.reset_peak_memory_stats(device)
    started = time.time()
    for _ in range(args.steps):
        step()
    sync()
    seconds = time.time() - started
    tokens_per_s = args.steps * args.micro_batch * args.seq_len / seconds

    result = {
        "model": "smoke" if args.smoke else args.model,
        "device": torch.cuda.get_device_name(device) if device.type == "cuda" else "cpu",
        "torch": torch.__version__, "hip": getattr(torch.version, "hip", None),
        "seq_len": args.seq_len, "micro_batch": args.micro_batch, "steps": args.steps,
        "bf16": use_bf16, "grad_checkpointing": not args.no_grad_checkpointing and not args.smoke,
        "tokens_per_s": round(tokens_per_s, 1),
        "tokens_per_day": int(tokens_per_s * 86_400),
        "peak_memory_gb": round(torch.cuda.max_memory_allocated(device) / 1e9, 2) if device.type == "cuda" else None,
    }
    if args.domain_manifest.exists():
        domain_tokens = json.loads(args.domain_manifest.read_text(encoding="utf-8"))["totals"]["est_tokens"]
        planned = plan_tokens(domain_tokens, args.domain_epochs, args.replay_ratio)
        result["planned_cpt_tokens"] = planned
        result["planned_cpt_hours"] = round(planned / tokens_per_s / 3600, 1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
