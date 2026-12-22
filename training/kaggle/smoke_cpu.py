#!/usr/bin/env python3
"""CPU smoke test for the Kiln Kaggle training path with a tiny stand-in model.

This runs the same data formatting, LoRA, Trainer/DPOTrainer, checkpoint and
resume path as ``kiln_sft_dpo.ipynb`` on CPU with ``Qwen/Qwen3-0.6B-Base``
(pinned revision) and a short sequence length (default 128).

It is a proof that the code path runs. It does not train a usable Kiln model
and its loss values are not quality evidence.

Differences from the Kaggle run on a T4:
- device is CPU (no CUDA), so the optimizer is ``adamw_torch`` instead of
  ``paged_adamw_8bit`` and compute is float32 (or 4-bit if bitsandbytes works
  on CPU; the report records which ran);
- the model is Qwen3-0.6B-Base instead of Qwen3-14B-Base;
- sequence length is 128 instead of 1024 and only a few optimizer steps run.

Usage (inside the user-folder virtualenv):
  ~/.kiln/venvs/kiln-train/Scripts/python.exe training/kaggle/smoke_cpu.py \
      --model-dir ~/.kiln/work/kiln-v004-smoke/base-0.6b
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from training.kaggle.kiln_kaggle_common import (  # noqa: E402
    adapter_files_ok,
    build_dpo_rows,
    build_sft_dataset,
    find_latest_checkpoint,
    get_tier,
    load_jsonl,
    make_sft_collator,
    split_examples,
)


def pick_data(prepared: Path, raw: Path) -> Path:
    return prepared if prepared.is_file() else raw


def loss_points(rows: list[dict]) -> list[dict]:
    points = []
    for row in rows:
        if isinstance(row.get("loss"), (int, float)) and "step" in row:
            points.append({"step": row["step"], "loss": round(float(row["loss"]), 6), "epoch": row.get("epoch")})
    return points


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the Kiln training loop smoke test on CPU with Qwen3-0.6B-Base")
    parser.add_argument("--tier", default="minimal-0.6b")
    parser.add_argument("--model-dir", help="local snapshot of Qwen/Qwen3-0.6B-Base (recommended)")
    parser.add_argument("--work-dir", default=str(Path.home() / ".kiln" / "work" / "kiln-v004-smoke"))
    parser.add_argument("--seq-len", type=int, default=128)
    parser.add_argument("--resume-at", type=int, default=2)
    parser.add_argument("--sft-steps", type=int, default=4)
    parser.add_argument("--dpo-steps", type=int, default=4)
    parser.add_argument("--report", default=None)
    args = parser.parse_args()

    import psutil
    import torch
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, Trainer, TrainingArguments
    from trl import DPOConfig, DPOTrainer

    tier = get_tier(args.tier)
    base = tier["base"]
    lora = tier["lora"]
    work = Path(args.work_dir)
    work.mkdir(parents=True, exist_ok=True)
    sft_dir = work / "sft"
    dpo_dir = work / "dpo"
    adapter_dir = work / "adapter"
    for path in (sft_dir, dpo_dir, adapter_dir):
        if path.exists():
            shutil.rmtree(path)

    model_source = str(Path(args.model_dir)) if args.model_dir else base["id"]
    snapshot = Path(args.model_dir) if args.model_dir else None
    tokenizer = AutoTokenizer.from_pretrained(model_source, use_fast=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    process = psutil.Process()
    def peak_gb() -> float | None:
        info = process.memory_info()
        peak = getattr(info, "peak_wset", None) or getattr(info, "rss", None)
        return round(peak / 1e9, 2) if peak else None

    report: dict = {
        "schema": "kiln.smoke-cpu.v1",
        "status": "started",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "tier": args.tier,
        "base": {"id": base["id"], "revision": base["revision"], "license": base["license"]},
        "modelSource": model_source,
        "sequenceLength": args.seq_len,
        "steps": {"sft": args.sft_steps, "dpo": args.dpo_steps, "resumeAt": args.resume_at},
        "lora": lora,
        "software": {
            "python": sys.version.split()[0],
            "torch": torch.__version__,
            "transformers": __import__("transformers").__version__,
            "peft": __import__("peft").__version__,
            "trl": __import__("trl").__version__,
            "bitsandbytes": getattr(__import__("bitsandbytes"), "__version__", None),
        },
        "cudaAvailable": bool(torch.cuda.is_available()),
        "quantizationProbe": {},
        "resume": {},
        "checkpoints": {},
        "losses": {},
    }

    # 1. Probe whether 4-bit bitsandbytes training works on CPU at all.
    probe: dict = {"attempted": True, "worked": False, "stage": "import"}
    probe_model = None
    try:
        quant = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.float32,
            bnb_4bit_use_double_quant=True,
        )
        probe["stage"] = "load"
        probe_model = AutoModelForCausalLM.from_pretrained(
            model_source,
            quantization_config=quant,
            torch_dtype=torch.float32,
            device_map={"": "cpu"},
            use_safetensors=True,
            trust_remote_code=False,
        )
        probe_model.config.use_cache = False
        probe["stage"] = "prepare"
        probe_model = prepare_model_for_kbit_training(probe_model, use_gradient_checkpointing=False)
        probe_model = get_peft_model(
            probe_model,
            LoraConfig(r=lora["r"], lora_alpha=lora["alpha"], lora_dropout=lora["dropout"], target_modules=lora["target_modules"], task_type="CAUSAL_LM", bias="none"),
        )
        probe["stage"] = "train_step"
        probe_batch = {
            "input_ids": torch.tensor([[151644, 872, 198, 3838, 151645], [151644, 77091, 198, 6889, 151645]], dtype=torch.long),
            "labels": torch.tensor([[-100, -100, -100, -100, -100], [-100, -100, -100, 6889, 151645]], dtype=torch.long),
            "attention_mask": torch.ones((2, 5), dtype=torch.long),
        }
        probe_loss = probe_model(**probe_batch).loss
        probe_loss.backward()
        probe["loss"] = round(float(probe_loss.detach()), 6)
        probe["worked"] = True
    except Exception as error:  # noqa: BLE001 - report the real failure
        probe["error"] = f"{type(error).__name__}: {error}"[:800]
    finally:
        if probe_model is not None:
            del probe_model
        gc.collect()
    report["quantizationProbe"] = probe
    print("4-bit CPU probe:", json.dumps(probe), flush=True)

    # 2. Load the stand-in base. Use 4-bit only if the probe passed.
    use_4bit = bool(probe["worked"])
    torch.manual_seed(42)
    t0 = time.time()
    if use_4bit:
        quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float32, bnb_4bit_use_double_quant=True)
        model = AutoModelForCausalLM.from_pretrained(model_source, quantization_config=quant, torch_dtype=torch.float32, device_map={"": "cpu"}, use_safetensors=True, trust_remote_code=False)
        model.config.use_cache = False
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    else:
        model = AutoModelForCausalLM.from_pretrained(model_source, torch_dtype=torch.float32, device_map={"": "cpu"}, use_safetensors=True, trust_remote_code=False)
        model.config.use_cache = False
        for parameter in model.parameters():
            parameter.requires_grad = False
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
        model.enable_input_require_grads()
    model = get_peft_model(
        model,
        LoraConfig(r=lora["r"], lora_alpha=lora["alpha"], lora_dropout=lora["dropout"], target_modules=lora["target_modules"], task_type="CAUSAL_LM", bias="none"),
    )
    # Keep the adapter metadata pointing at the pinned base id, not the local snapshot path.
    model.peft_config["default"].base_model_name_or_path = base["id"]
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()
    report["quantization"] = "4bit-nf4-cpu" if use_4bit else "float32-cpu (no 4-bit fallback)"
    report["optimizer"] = "adamw_torch"
    report["loadSeconds"] = round(time.time() - t0, 1)
    report["trainableParameters"] = sum(p.numel() for p in model.parameters() if p.requires_grad)
    report["totalParameters"] = sum(p.numel() for p in model.parameters())
    print(f"loaded {report['quantization']} trainable={report['trainableParameters']:,}/{report['totalParameters']:,} in {report['loadSeconds']} s", flush=True)

    optimizer_name = "adamw_torch"

    # 3. SFT: two runs, second resumes from the first run's checkpoint.
    sft_records = load_jsonl(pick_data(ROOT / "training/adapt/outputs/identity/sft.jsonl", ROOT / "training/adapt/data/identity/kiln_identity_sft.jsonl"))
    examples, skipped = build_sft_dataset(sft_records, tokenizer, args.seq_len)
    train_examples, val_examples = split_examples(examples)
    report["data"] = {"sftRecords": len(sft_records), "sftExamples": len(examples), "train": len(train_examples), "val": len(val_examples), "skipped": skipped}
    assert train_examples, "no SFT examples after tokenization"
    collator = make_sft_collator(tokenizer.pad_token_id)

    def sft_args(max_steps: int, save_steps: int) -> TrainingArguments:
        return TrainingArguments(
            output_dir=str(sft_dir),
            per_device_train_batch_size=1,
            gradient_accumulation_steps=2,
            max_steps=max_steps,
            learning_rate=tier["sft"]["learningRate"],
            lr_scheduler_type="cosine",
            warmup_ratio=0.03,
            optim=optimizer_name,
            max_grad_norm=1.0,
            weight_decay=0.0,
            fp16=False,
            bf16=False,
            gradient_checkpointing=True,
            gradient_checkpointing_kwargs={"use_reentrant": False},
            logging_steps=1,
            logging_first_step=True,
            save_strategy="steps",
            save_steps=save_steps,
            save_total_limit=3,
            report_to="none",
            seed=42,
            data_seed=42,
            remove_unused_columns=False,
            dataloader_pin_memory=False,
            use_cpu=True,
        )

    print("SFT phase 1...", flush=True)
    started = time.time()
    trainer = Trainer(model=model, args=sft_args(args.resume_at, 1), train_dataset=train_examples, data_collator=collator)
    trainer.train()
    sft_phase1_seconds = round(time.time() - started, 1)
    sft_phase1_losses = loss_points(trainer.state.log_history)
    sft_phase1_step = trainer.state.global_step
    ckpt_after_phase1 = find_latest_checkpoint(sft_dir)
    report["checkpoints"]["sftPhase1"] = ckpt_after_phase1
    print(f"SFT phase 1 done: step={sft_phase1_step} seconds={sft_phase1_seconds} losses={sft_phase1_losses} ckpt={ckpt_after_phase1}", flush=True)

    print("SFT phase 2 (resume)...", flush=True)
    started = time.time()
    trainer2 = Trainer(model=model, args=sft_args(args.sft_steps, 1), train_dataset=train_examples, data_collator=collator)
    resumed_from = find_latest_checkpoint(sft_dir)
    trainer2.train(resume_from_checkpoint=resumed_from)
    sft_phase2_seconds = round(time.time() - started, 1)
    sft_phase2_losses = loss_points(trainer2.state.log_history)
    sft_final_step = trainer2.state.global_step
    sft_adapter = sft_dir / "adapter-final"
    model.save_pretrained(str(sft_adapter), safe_serialization=True)
    tokenizer.save_pretrained(str(sft_adapter))
    report["resume"]["sft"] = {
        "resumedFrom": resumed_from,
        "stepBeforeResume": sft_phase1_step,
        "stepAfterResume": sft_final_step,
        "continued": sft_final_step > sft_phase1_step,
        "lossesPhase1": sft_phase1_losses,
        "lossesPhase2": sft_phase2_losses,
        "secondsPhase1": sft_phase1_seconds,
        "secondsPhase2": sft_phase2_seconds,
    }
    report["checkpoints"]["sft"] = [p.name for p in sorted(sft_dir.glob("checkpoint-*"))]
    print(f"SFT resumed: {resumed_from} step {sft_phase1_step}->{sft_final_step} losses={sft_phase2_losses}", flush=True)
    assert sft_final_step > sft_phase1_step, "SFT resume did not continue training"
    adapter_problems = adapter_files_ok(sft_adapter)
    assert not adapter_problems, adapter_problems

    # Validation loss (same idea as the notebook, small batch).
    model.eval()
    val_losses = []
    with torch.no_grad():
        for example in val_examples:
            batch = collator([example])
            val_losses.append(float(model(**batch).loss))
    report["sftValLoss"] = round(sum(val_losses) / len(val_losses), 6) if val_losses else None
    model.train()

    del trainer, trainer2
    gc.collect()

    # 4. DPO on top of the SFT adapter, with a checkpoint and resume.
    dpo_records = load_jsonl(pick_data(ROOT / "training/adapt/outputs/identity/dpo.jsonl", ROOT / "training/adapt/data/identity/kiln_identity_dpo.jsonl"))
    dpo_rows = build_dpo_rows(dpo_records)
    dpo_ds = Dataset.from_list([{key: row[key] for key in ("prompt", "chosen", "rejected")} for row in dpo_rows])
    report["data"]["dpoPairs"] = len(dpo_ds)

    def dpo_args(max_steps: int, save_steps: int) -> DPOConfig:
        return DPOConfig(
            output_dir=str(dpo_dir),
            beta=tier["dpo"]["beta"],
            per_device_train_batch_size=1,
            gradient_accumulation_steps=2,
            max_steps=max_steps,
            learning_rate=tier["dpo"]["learningRate"],
            lr_scheduler_type="cosine",
            warmup_ratio=0.03,
            optim=optimizer_name,
            max_grad_norm=1.0,
            max_length=args.seq_len,
            max_prompt_length=max(32, args.seq_len // 2),
            fp16=False,
            bf16=False,
            gradient_checkpointing=True,
            gradient_checkpointing_kwargs={"use_reentrant": False},
            logging_steps=1,
            logging_first_step=True,
            save_strategy="steps",
            save_steps=save_steps,
            save_total_limit=3,
            report_to="none",
            seed=42,
            data_seed=42,
            remove_unused_columns=False,
            use_cpu=True,
        )

    print("DPO phase 1...", flush=True)
    started = time.time()
    dpo_trainer = DPOTrainer(model=model, ref_model=None, args=dpo_args(args.resume_at, 1), train_dataset=dpo_ds, processing_class=tokenizer)
    dpo_trainer.train()
    dpo_phase1_seconds = round(time.time() - started, 1)
    dpo_phase1_losses = loss_points(dpo_trainer.state.log_history)
    dpo_phase1_step = dpo_trainer.state.global_step
    report["checkpoints"]["dpoPhase1"] = find_latest_checkpoint(dpo_dir)
    print(f"DPO phase 1 done: step={dpo_phase1_step} seconds={dpo_phase1_seconds} losses={dpo_phase1_losses} ckpt={report['checkpoints']['dpoPhase1']}", flush=True)

    print("DPO phase 2 (resume)...", flush=True)
    started = time.time()
    dpo_trainer2 = DPOTrainer(model=model, ref_model=None, args=dpo_args(args.dpo_steps, 1), train_dataset=dpo_ds, processing_class=tokenizer)
    dpo_resumed_from = find_latest_checkpoint(dpo_dir)
    dpo_trainer2.train(resume_from_checkpoint=dpo_resumed_from)
    dpo_phase2_seconds = round(time.time() - started, 1)
    dpo_phase2_losses = loss_points(dpo_trainer2.state.log_history)
    dpo_final_step = dpo_trainer2.state.global_step
    dpo_adapter = dpo_dir / "adapter-final"
    model.save_pretrained(str(dpo_adapter), safe_serialization=True)
    tokenizer.save_pretrained(str(dpo_adapter))
    report["resume"]["dpo"] = {
        "resumedFrom": dpo_resumed_from,
        "stepBeforeResume": dpo_phase1_step,
        "stepAfterResume": dpo_final_step,
        "continued": dpo_final_step > dpo_phase1_step,
        "lossesPhase1": dpo_phase1_losses,
        "lossesPhase2": dpo_phase2_losses,
        "secondsPhase1": dpo_phase1_seconds,
        "secondsPhase2": dpo_phase2_seconds,
    }
    report["checkpoints"]["dpo"] = [p.name for p in sorted(dpo_dir.glob("checkpoint-*"))]
    print(f"DPO resumed: {dpo_resumed_from} step {dpo_phase1_step}->{dpo_final_step} losses={dpo_phase2_losses}", flush=True)
    assert dpo_final_step > dpo_phase1_step, "DPO resume did not continue training"
    dpo_problems = adapter_files_ok(dpo_adapter)
    assert not dpo_problems, dpo_problems

    # 5. Copy the final adapter for local export and record evidence.
    shutil.copytree(dpo_adapter, adapter_dir)
    adapter_problems = adapter_files_ok(adapter_dir)
    report["adapter"] = {
        "dir": str(adapter_dir),
        "files": sorted(p.name for p in adapter_dir.iterdir() if p.is_file()),
        "problems": adapter_problems,
        "dpoAdapterConfig": json.loads((dpo_adapter / "adapter_config.json").read_text(encoding="utf-8")).get("base_model_name_or_path"),
    }
    report["remainingSftAdapter"] = {"dir": str(sft_adapter), "problems": adapter_files_ok(sft_adapter)}
    report["elapsedSeconds"] = round(sft_phase1_seconds + sft_phase2_seconds + dpo_phase1_seconds + dpo_phase2_seconds, 1)
    report["peakRssGb"] = peak_gb()
    report["status"] = "passed"
    print("SMOKE OK", flush=True)

    report_path = Path(args.report) if args.report else work / "smoke-cpu.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("report:", report_path, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
