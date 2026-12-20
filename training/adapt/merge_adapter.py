"""Merge a trained Kiln LoRA adapter into the pinned base checkpoint.

Dry-run (recommended without a GPU stack) validates the plan against
model/manifest.json and never downloads or writes weights. Real merging
requires torch, transformers, peft and safetensors.

Usage:
  python -m training.adapt.merge_adapter --adapter runs/kiln-sft --output runs/kiln-merged --dry-run
  python -m training.adapt.merge_adapter --adapter runs/kiln-sft --output runs/kiln-merged
"""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG = ROOT / "training" / "adapt" / "configs" / "qwen3-14b-lora.json"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _adapter_present(adapter_dir: Path) -> bool:
    return bool(adapter_dir) and (adapter_dir / "adapter_config.json").is_file()


def load_merge_plan(config_path: Path, adapter_dir: Path, output_dir: Path) -> dict[str, Any]:
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
    base = manifest["base"]
    if config["base"]["id"] != base["id"] or config["base"]["revision"] != base["revision"]:
        raise SystemExit("training config base does not match the pinned model/manifest.json checkpoint")
    adapter_dir = Path(adapter_dir)
    output_dir = Path(output_dir)
    present = _adapter_present(adapter_dir)
    return {
        "schema": "kiln.adapt.merge-plan.v1",
        "kilnModel": config.get("kilnModel", manifest.get("kilnModel")),
        "base": base["id"],
        "revision": base["revision"],
        "baseLicence": base["license"],
        "method": "peft_merge_and_unload",
        "dtype": "bfloat16",
        "safeSerialization": True,
        "trustRemoteCode": False,
        "adapterDir": str(adapter_dir),
        "adapterPresent": present,
        "outputDir": str(output_dir),
        "ready": present,
        "outputs": [
            "config.json",
            "model.safetensors",
            "tokenizer.json",
            "tokenizer_config.json",
            "provenance.json",
        ],
        "notes": [
            "The merged checkpoint is derived from the Apache-2.0 Qwen3-14B-Base weights plus Kiln adapters.",
            "Keep model/LICENSE and model/NOTICE with any redistributed checkpoint.",
        ],
    }


def write_provenance(plan: dict[str, Any], adapters: list[Path]) -> dict[str, Any]:
    output_dir = Path(plan["outputDir"])
    files = []
    for name in plan["outputs"]:
        path = output_dir / name
        if path.is_file() and name != "provenance.json":
            files.append({"name": name, "size": path.stat().st_size, "sha256": _sha256(path)})
    record = {
        "schema": "kiln.checkpoint-provenance.v1",
        "kilnModel": plan["kilnModel"],
        "stage": "merged-sft-adapter",
        "base": plan["base"],
        "baseRevision": plan["revision"],
        "baseLicence": plan["baseLicence"],
        "method": plan["method"],
        "dtype": plan["dtype"],
        "adapters": [{"path": str(path), "sha256": _sha256(path)} for path in adapters if path.is_file()],
        "files": files,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "trainingStatus": "requires_local_training_and_evaluation",
        "note": "Produced by training/adapt/merge_adapter.py. A merged checkpoint is a candidate until eval/run-baseline.mjs passes and the registry approves it.",
    }
    (output_dir / "provenance.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return record


def run(plan: dict[str, Any]) -> dict[str, Any]:
    if not plan["adapterPresent"]:
        raise SystemExit(
            f"adapter not found in {plan['adapterDir']} (expected adapter_config.json). Train SFT first with training/adapt/train_sft.py."
        )
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    output_dir = Path(plan["outputDir"])
    output_dir.mkdir(parents=True, exist_ok=True)
    tokenizer = AutoTokenizer.from_pretrained(plan["base"], revision=plan["revision"], use_fast=True)
    base = AutoModelForCausalLM.from_pretrained(
        plan["base"],
        revision=plan["revision"],
        torch_dtype=torch.bfloat16,
        device_map="cpu",
        low_cpu_mem_usage=True,
        use_safetensors=True,
        trust_remote_code=False,
    )
    model = PeftModel.from_pretrained(base, plan["adapterDir"])
    merged = model.merge_and_unload()
    merged.save_pretrained(output_dir, safe_serialization=True)
    tokenizer.save_pretrained(output_dir)
    adapters = sorted(Path(plan["adapterDir"]).glob("adapter_*"))
    record = write_provenance(plan, adapters)
    print(json.dumps({"merged": str(output_dir), "files": len(record["files"])}, indent=2))
    return record


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Merge Kiln LoRA adapter into the pinned base checkpoint")
    parser.add_argument("--config", default=str(DEFAULT_CONFIG))
    parser.add_argument("--adapter", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    plan = load_merge_plan(Path(args.config), Path(args.adapter), Path(args.output))
    if args.dry_run:
        print(json.dumps(plan, indent=2))
        return 0
    run(plan)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
