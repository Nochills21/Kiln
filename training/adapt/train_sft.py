"""Supervised fine-tuning of the pinned Kiln base checkpoint (QLoRA via TRL).

Dry-run (default when the GPU stack is missing) prints the resolved plan and
never downloads weights. Real training requires torch, transformers, peft,
trl and bitsandbytes.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]


def load_plan(config_path: Path, data_path: Path, output_dir: Path) -> dict[str, Any]:
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
    base = manifest["base"]
    if config["base"]["id"] != base["id"] or config["base"]["revision"] != base["revision"]:
        raise SystemExit("training config base does not match the pinned model/manifest.json checkpoint")
    if not Path(data_path).exists():
        raise SystemExit(f"SFT data not found: {data_path}")
    return {
        "schema": "kiln.adapt.sft-plan.v1",
        "base": base["id"],
        "revision": base["revision"],
        "licence": base["license"],
        "method": config.get("method", "qlora"),
        "lora": config["lora"],
        "training": config["training"],
        "data": str(data_path),
        "output_dir": str(output_dir),
        "assistant_only_loss": True,
        "resume_from_checkpoint": config["training"].get("resume_from_checkpoint"),
        "safe_loading": {"use_safetensors": True, "trust_remote_code": False},
    }


def run(plan: dict[str, Any]) -> None:
    import torch
    from datasets import load_dataset
    from peft import LoraConfig
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    from trl import SFTConfig, SFTTrainer

    tok = AutoTokenizer.from_pretrained(plan["base"], revision=plan["revision"], use_fast=True)
    quant = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16,
        bnb_4bit_use_double_quant=True,
    )
    model = AutoModelForCausalLM.from_pretrained(
        plan["base"],
        revision=plan["revision"],
        quantization_config=quant,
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
    dataset = load_dataset("json", data_files=plan["data"], split="train")
    training = plan["training"]
    args = SFTConfig(
        output_dir=plan["output_dir"],
        num_train_epochs=training["epochs"],
        per_device_train_batch_size=training["per_device_train_batch_size"],
        gradient_accumulation_steps=training["gradient_accumulation_steps"],
        learning_rate=training["learning_rate"],
        lr_scheduler_type=training.get("scheduler", "cosine"),
        warmup_ratio=training.get("warmup_ratio", 0.03),
        max_length=training["max_seq_length"],
        assistant_only_loss=True,
        save_strategy="steps",
        save_steps=training.get("save_steps", 100),
        save_total_limit=3,
        logging_steps=10,
        seed=training.get("seed", 42),
        bf16=True,
        report_to=[],
    )
    trainer = SFTTrainer(model=model, args=args, train_dataset=dataset, peft_config=lora, processing_class=tok)
    trainer.train(resume_from_checkpoint=plan.get("resume_from_checkpoint") or None)
    trainer.save_model(plan["output_dir"])
    tok.save_pretrained(plan["output_dir"])


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiln SFT (QLoRA)")
    parser.add_argument("--config", default=str(ROOT / "training/adapt/configs/qwen3-14b-lora.json"))
    parser.add_argument("--data", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    plan = load_plan(Path(args.config), Path(args.data), Path(args.output))
    if args.dry_run:
        print(json.dumps(plan, indent=2))
        return 0
    run(plan)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
