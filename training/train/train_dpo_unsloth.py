#!/usr/bin/env python3
"""Stage 2 DPO/ORPO alignment for Kiln, starting from the SFT adapter.

Only same-prompt preference pairs exported by 02 (or explicit pairs) should be
used. A verifier failure is a rejection; a syntactically valid patch alone is
not a preference signal.

Example:
  python train/train_dpo_unsloth.py \
    --base-model Qwen/Qwen2.5-Coder-7B-Instruct \
    --sft-adapter outputs/kiln-sft-7b \
    --train-file data/processed/dpo_train.jsonl \
    --eval-file data/processed/dpo_val.jsonl
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from schemas.trajectory import DPORecord  # noqa: E402


def load_pairs(path: Path, limit: int | None = None) -> list[DPORecord]:
    pairs: list[DPORecord] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                pairs.append(DPORecord.model_validate(json.loads(line)))
            except Exception as error:
                raise SystemExit(f"invalid DPO record in {path}: {error}") from error
            if limit and len(pairs) >= limit:
                break
    if not pairs:
        raise SystemExit(f"no DPO pairs in {path}")
    return pairs


def prompt_text(tokenizer, record: DPORecord) -> str:
    messages = [{"role": message.role, "content": message.content} for message in record.prompt]
    apply = getattr(tokenizer, "apply_chat_template", None)
    if callable(apply):
        return apply(messages, tokenize=False, add_generation_prompt=True)
    return "".join(f"<|im_start|>{message['role']}\n{message['content']}<|im_end|>\n" for message in messages) + (
        "<|im_start|>assistant\n"
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-model", default="Qwen/Qwen2.5-Coder-7B-Instruct")
    parser.add_argument("--sft-adapter", type=Path, default=ROOT / "outputs/kiln-sft-7b")
    parser.add_argument("--train-file", type=Path, default=ROOT / "data/processed/dpo_train.jsonl")
    parser.add_argument("--eval-file", type=Path, default=ROOT / "data/processed/dpo_val.jsonl")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "outputs/kiln-dpo-7b")
    parser.add_argument("--objective", choices=["dpo", "orpo"], default="dpo")
    parser.add_argument("--beta", type=float, default=0.1)
    parser.add_argument("--max-seq-len", type=int, default=8192)
    parser.add_argument("--max-prompt-len", type=int, default=6144)
    parser.add_argument("--epochs", type=float, default=1.0)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=16)
    parser.add_argument("--learning-rate", type=float, default=5e-6)
    parser.add_argument("--lora-r", type=int, default=64)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--max-samples", type=int, default=None)
    parser.add_argument("--no-4bit", action="store_true")
    parser.add_argument("--report", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        import torch
        from datasets import Dataset
        from peft import PeftModel
        from transformers import TrainingArguments
        from trl import DPOConfig, DPOTrainer, ORPOConfig, ORPOTrainer
        from unsloth import FastLanguageModel
    except ImportError as error:
        raise SystemExit(
            f"GPU alignment dependencies are missing ({error}). "
            "Install requirements-gpu.txt on a CUDA machine."
        ) from error

    if not args.sft_adapter.exists():
        raise SystemExit(f"SFT adapter not found: {args.sft_adapter}")
    train_pairs = load_pairs(args.train_file, args.max_samples)
    eval_pairs = load_pairs(args.eval_file, args.max_samples) if args.eval_file.is_file() else []

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base_model,
        max_seq_length=args.max_seq_len,
        dtype=None,
        load_in_4bit=not args.no_4bit,
        trust_remote_code=True,
    )
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = PeftModel.from_pretrained(model, str(args.sft_adapter), is_trainable=True)

    def rows(pairs: list[DPORecord]) -> list[dict[str, str]]:
        return [
            {
                "prompt": prompt_text(tokenizer, pair),
                "chosen": pair.chosen.content,
                "rejected": pair.rejected.content,
            }
            for pair in pairs
        ]

    train_dataset = Dataset.from_list(rows(train_pairs))
    eval_dataset = Dataset.from_list(rows(eval_pairs)) if eval_pairs else None
    bf16 = bool(torch.cuda.is_available() and torch.cuda.is_bf16_supported())

    common: dict[str, Any] = dict(
        output_dir=str(args.output_dir),
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=args.grad_accum,
        learning_rate=args.learning_rate,
        num_train_epochs=args.epochs,
        lr_scheduler_type="cosine",
        warmup_ratio=0.03,
        logging_steps=10,
        save_steps=250,
        save_total_limit=2,
        eval_strategy="steps" if eval_dataset else "no",
        eval_steps=100,
        bf16=bf16,
        fp16=not bf16,
        optim="adamw_8bit",
        gradient_checkpointing=True,
        report_to=[],
        remove_unused_columns=False,
        seed=args.seed,
        max_length=args.max_seq_len,
        max_prompt_length=args.max_prompt_len,
    )
    if args.objective == "orpo":
        config = ORPOConfig(**common)
        trainer = ORPOTrainer(
            model=model,
            args=config,
            train_dataset=train_dataset,
            eval_dataset=eval_dataset,
            tokenizer=tokenizer,
        )
    else:
        config = DPOConfig(beta=args.beta, loss_type="sigmoid", **common)
        trainer = DPOTrainer(
            model=model,
            ref_model=None,
            args=config,
            train_dataset=train_dataset,
            eval_dataset=eval_dataset,
            tokenizer=tokenizer,
        )

    train_result = trainer.train()
    trainer.save_model(str(args.output_dir))
    tokenizer.save_pretrained(str(args.output_dir))
    metrics = dict(train_result.metrics)
    if eval_dataset:
        metrics.update({f"eval_{key}": value for key, value in trainer.evaluate().items()})
    report = {
        "base_model": args.base_model,
        "sft_adapter": str(args.sft_adapter),
        "objective": args.objective,
        "train_pairs": len(train_pairs),
        "eval_pairs": len(eval_pairs),
        "beta": args.beta if args.objective == "dpo" else None,
        "output_dir": str(args.output_dir),
        "metrics": metrics,
    }
    report_path = args.report or (args.output_dir / "training_report.json")
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps({"train_pairs": len(train_pairs), "output": str(args.output_dir)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
