"""Evaluation-set runner for Kiln checkpoints.

Runs the committed held-out evaluation set (`kiln_model/eval_set.json`) against
a checkpoint with adaptive depth off and on, checks the agreed quality bar, and
writes a JSON report kept in the repository.

CLI:
  python -m kiln_model.eval --checkpoint kiln_model/artifacts/checkpoint.pt \
      --out kiln_model/artifacts/eval_report.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .tokenizer import KilnTokenizer
from .train import build_sequences, evaluate, load_checkpoint

DEFAULT_EVAL_SET = "kiln_model/eval_set.json"

BAR = {
    "max_loss": 3.0,
    "min_token_accuracy": 0.30,
    "max_adaptive_loss_delta": 0.10,
    "min_tokens": 1000,
}


def load_eval_set(path=DEFAULT_EVAL_SET):
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if payload.get("format") != "kiln-eval-set-v1":
        raise ValueError("not a kiln-eval-set-v1 file")
    items = payload.get("items", [])
    if not items:
        raise ValueError("evaluation set has no items")
    return items


def run_eval(checkpoint, tokenizer_path, eval_set_path=DEFAULT_EVAL_SET,
             out_path=None, bar=None):
    bar = dict(BAR if bar is None else bar)
    model, cfg, meta = load_checkpoint(checkpoint)
    tokenizer = KilnTokenizer.load(tokenizer_path)
    items = load_eval_set(eval_set_path)
    seq_len = int(meta.get("seq_len", 64))
    x, y = build_sequences(items, tokenizer, seq_len)

    off = evaluate(model, x, y, use_adaptive=False)
    on = evaluate(model, x, y, use_adaptive=True)

    checks = {
        "loss_under_bar": bool(on["loss"] <= bar["max_loss"]),
        "accuracy_above_bar": bool(on["token_accuracy"] >= bar["min_token_accuracy"]),
        "adaptive_not_worse": bool(
            on["loss"] <= off["loss"] + bar["max_adaptive_loss_delta"]
        ),
        "enough_tokens": bool(on["tokens"] >= bar["min_tokens"]),
    }
    report = {
        "format": "kiln-eval-report-v1",
        "checkpoint": str(checkpoint),
        "step": int(meta.get("step", 0)),
        "eval_set": str(eval_set_path),
        "items": len(items),
        "windows": int(x.shape[0]),
        "seq_len": seq_len,
        "bar": bar,
        "adaptive_off": {
            "loss": round(off["loss"], 4),
            "perplexity": round(off["perplexity"], 2),
            "token_accuracy": round(off["token_accuracy"], 4),
            "tokens": off["tokens"],
            "mean_layers_used": round(off["mean_layers_used"], 3),
        },
        "adaptive_on": {
            "loss": round(on["loss"], 4),
            "perplexity": round(on["perplexity"], 2),
            "token_accuracy": round(on["token_accuracy"], 4),
            "tokens": on["tokens"],
            "mean_layers_used": round(on["mean_layers_used"], 3),
        },
        "checks": checks,
        "passed": all(checks.values()),
    }
    if out_path:
        out = Path(out_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def main(argv=None):
    ap = argparse.ArgumentParser(description="Run the Kiln evaluation set")
    ap.add_argument("--checkpoint", default="kiln_model/artifacts/checkpoint.pt")
    ap.add_argument("--tokenizer", default="kiln_model/artifacts/tokenizer.json")
    ap.add_argument("--eval-set", default=DEFAULT_EVAL_SET)
    ap.add_argument("--out", default="kiln_model/artifacts/eval_report.json")
    args = ap.parse_args(argv)
    try:
        report = run_eval(
            args.checkpoint, args.tokenizer, args.eval_set, args.out
        )
    except (FileNotFoundError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({
        "passed": report["passed"],
        "checks": report["checks"],
        "adaptive_off": report["adaptive_off"],
        "adaptive_on": report["adaptive_on"],
    }, indent=2))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
