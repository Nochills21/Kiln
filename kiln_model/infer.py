"""KV-cached generation from a Kiln checkpoint (CPU, offline).

CLI:
  python -m kiln_model.infer --checkpoint kiln_model/artifacts/checkpoint.pt \
      --prompt "Explain how a heat pump works." --max-new-tokens 32
"""
from __future__ import annotations

import argparse
import json

import torch

from .tokenizer import KilnTokenizer
from .train import load_checkpoint


@torch.no_grad()
def generate_text(model, tokenizer, prompt, max_new_tokens=32,
                  temperature=0.8, top_k=40, seed=None, use_adaptive=None):
    ids = tokenizer.encode(prompt) or [tokenizer.eos_id]
    x = torch.tensor([ids], dtype=torch.long)
    gen = torch.Generator().manual_seed(seed) if seed is not None else None
    out, stats = model.generate(
        x, max_new_tokens=max_new_tokens, temperature=temperature,
        top_k=top_k, use_adaptive=use_adaptive, generator=gen,
        return_stats=True,
    )
    return tokenizer.decode(out[0].tolist()), stats


def main(argv=None):
    ap = argparse.ArgumentParser(description="Generate text with a Kiln checkpoint")
    ap.add_argument("--checkpoint", default="kiln_model/artifacts/checkpoint.pt")
    ap.add_argument("--tokenizer", default="kiln_model/artifacts/tokenizer.json")
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--max-new-tokens", type=int, default=32)
    ap.add_argument("--temperature", type=float, default=0.8)
    ap.add_argument("--top-k", type=int, default=40)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--no-adaptive", action="store_true")
    args = ap.parse_args(argv)

    model, cfg, meta = load_checkpoint(args.checkpoint)
    tokenizer = KilnTokenizer.load(args.tokenizer)
    text, stats = generate_text(
        model, tokenizer, args.prompt,
        max_new_tokens=args.max_new_tokens, temperature=args.temperature,
        top_k=args.top_k, seed=args.seed,
        use_adaptive=False if args.no_adaptive else None,
    )
    print(text)
    print(json.dumps(stats))


if __name__ == "__main__":
    main()
