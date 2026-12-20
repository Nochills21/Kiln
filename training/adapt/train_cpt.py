"""Continued pretraining of the pinned Kiln base on curated domain text.

The held-out validation split is always evaluated before a checkpoint is kept.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]


def load_plan(config_path: Path, train_path: Path, val_path: Path, output_dir: Path) -> dict[str, Any]:
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
    base = manifest["base"]
    if config["base"]["id"] != base["id"] or config["base"]["revision"] != base["revision"]:
        raise SystemExit("training config base does not match the pinned model/manifest.json checkpoint")
    for path in (train_path, val_path):
        if not Path(path).exists():
            raise SystemExit(f"CPT data not found: {path}")
    return {
        "schema": "kiln.adapt.cpt-plan.v1",
        "base": base["id"],
        "revision": base["revision"],
        "licence": base["license"],
        "method": config.get("cpt", {}).get("method", "lora"),
        "lora": config["lora"],
        "training": config["training"],
        "train": str(train_path),
        "val": str(val_path),
        "output_dir": str(output_dir),
        "safe_loading": {"use_safetensors": True, "trust_remote_code": False},
    }


def run(plan: dict[str, Any]) -> None:
    import torch
    from datasets import load_dataset
    from peft import LoraConfig
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        Trainer,
        TrainingArguments,
    )

    tok = AutoTokenizer.from_pretrained(plan["base"], revision=plan["revision"], use_fast=True)
    model = AutoModelForCausalLM.from_pretrained(
        plan["base"],
        revision=plan["revision"],
        device_map="auto",
        use_safetensors=True,
        trust_remote_code=False,
    )
    lora = LoraConfig(
        r=plan["lora"]["r"],
        lora_alpha=plan["lora"]["alpha"],
        lora_dropout=plan["lora"]["dropout"],
        target_modules=plan["lora"]["target_modules"],
        task_type="CAUSAL_LM",
    )
    model.add_adapter(lora)

    def tokenize(batch):
        return tok(batch["text"], truncation=True, max_length=plan["training"]["max_seq_length"])

    train = load_dataset("json", data_files=plan["train"], split="train").map(tokenize, batched=True)
    val = load_dataset("json", data_files=plan["val"], split="train").map(tokenize, batched=True)
    training = plan["training"]
    args = TrainingArguments(
        output_dir=plan["output_dir"],
        num_train_epochs=training["epochs"],
        per_device_train_batch_size=training["per_device_train_batch_size"],
        gradient_accumulation_steps=training["gradient_accumulation_steps"],
        learning_rate=training["learning_rate"],
        eval_strategy="steps",
        eval_steps=training.get("save_steps", 100),
        save_strategy="steps",
        save_steps=training.get("save_steps", 100),
        save_total_limit=3,
        logging_steps=10,
        seed=training.get("seed", 42),
        bf16=torch.cuda.is_available(),
        report_to=[],
    )
    trainer = Trainer(model=model, args=args, train_dataset=train, eval_dataset=val)
    trainer.train()
    trainer.save_model(plan["output_dir"])
    tok.save_pretrained(plan["output_dir"])


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiln continued pretraining")
    parser.add_argument("--config", default=str(ROOT / "training/adapt/configs/qwen3-14b-lora.json"))
    parser.add_argument("--train", required=True)
    parser.add_argument("--val", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    plan = load_plan(Path(args.config), Path(args.train), Path(args.val), Path(args.output))
    if args.dry_run:
        print(json.dumps(plan, indent=2))
        return 0
    run(plan)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
