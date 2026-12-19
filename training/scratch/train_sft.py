#!/usr/bin/env python3
"""Supervised fine-tune a Kiln Foundry checkpoint on assistant-only chat targets.

This stage starts from a Kiln checkpoint trained from random initialization.
It never downloads a base model, loads an adapter, or calls a teacher model.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .config import load_config
from .model import KilnLanguageModel
from .train import (
    append_jsonl,
    atomic_torch_save,
    choose_autocast,
    choose_device,
    learning_rate_at,
    make_autocast,
    sha256_file,
)


def load_sft_split(
    ids_path: Path,
    labels_path: Path,
    *,
    block_size: int,
) -> tuple[np.memmap, np.memmap, np.ndarray]:
    """Load fixed-width uint32 inputs/int32 labels and retain trainable rows."""
    for path in (ids_path, labels_path):
        if not path.is_file():
            raise FileNotFoundError(path)
        if path.stat().st_size == 0 or path.stat().st_size % 4:
            raise ValueError(f"{path} must contain a non-empty stream of 32-bit values")

    ids = np.memmap(ids_path, dtype=np.uint32, mode="r")
    labels = np.memmap(labels_path, dtype=np.int32, mode="r")
    if ids.size != labels.size or ids.size % block_size:
        raise ValueError("SFT input and label files must have matching fixed-width rows")

    row_count = ids.size // block_size
    label_rows = labels.reshape(row_count, block_size)
    valid_rows = np.flatnonzero(
        np.any(label_rows[:, 1:] != -100, axis=1)
    ).astype(np.int64)
    if valid_rows.size == 0:
        raise ValueError(f"{labels_path} contains no supervised assistant targets")
    return ids.reshape(row_count, block_size), label_rows, valid_rows


def get_sft_batch(
    ids: np.memmap,
    labels: np.memmap,
    valid_rows: np.ndarray,
    *,
    batch_size: int,
    device: torch.device,
) -> tuple[torch.Tensor, torch.Tensor]:
    selected = np.random.choice(valid_rows, size=batch_size, replace=True)
    input_array = np.asarray(ids[selected], dtype=np.int64)
    label_array = np.asarray(labels[selected], dtype=np.int64)
    input_ids = torch.as_tensor(input_array, dtype=torch.long, device=device)
    targets = torch.as_tensor(label_array, dtype=torch.long, device=device)
    return input_ids, targets


@torch.no_grad()
def evaluate(
    model: torch.nn.Module,
    split: tuple[np.memmap, np.memmap, np.ndarray],
    *,
    eval_batches: int,
    batch_size: int,
    device: torch.device,
    amp_dtype: torch.dtype | None,
) -> float:
    ids, labels, valid_rows = split
    model.eval()
    losses: list[float] = []
    for _ in range(eval_batches):
        input_ids, targets = get_sft_batch(
            ids, labels, valid_rows, batch_size=batch_size, device=device
        )
        with make_autocast(device, amp_dtype):
            _, loss = model(input_ids, targets)
        if loss is None or not torch.isfinite(loss):
            raise FloatingPointError("non-finite SFT validation loss")
        losses.append(float(loss.item()))
    model.train()
    return sum(losses) / len(losses)


def load_base_weights(
    checkpoint_path: Path,
    model: KilnLanguageModel,
    config: Any,
) -> str:
    """Load only a verified Kiln scratch checkpoint and return its content hash."""
    if not checkpoint_path.is_file():
        raise FileNotFoundError(checkpoint_path)
    payload = torch.load(checkpoint_path, map_location="cpu", weights_only=False)
    if not isinstance(payload, dict) or payload.get("trained_from_scratch") is not True:
        raise ValueError("base checkpoint must explicitly identify as trained_from_scratch")
    if payload.get("pretrained_weights_used") is True:
        raise ValueError("base checkpoint declares pretrained weights; refusing SFT")
    if payload.get("external_teacher_used") is True:
        raise ValueError("base checkpoint declares teacher-generated training; refusing SFT")
    if payload.get("model_config") != config.to_dict():
        raise ValueError("base checkpoint architecture does not match --config")
    state = payload.get("model")
    if not isinstance(state, dict):
        raise ValueError("base checkpoint is missing its model state")
    model.load_state_dict(state, strict=True)
    return sha256_file(checkpoint_path)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--base-checkpoint", type=Path, required=True)
    parser.add_argument("--train-ids", type=Path, required=True)
    parser.add_argument("--train-labels", type=Path, required=True)
    parser.add_argument("--val-ids", type=Path, required=True)
    parser.add_argument("--val-labels", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("outputs/foundry/sft-run-001"))
    parser.add_argument("--device", default="auto")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=16)
    parser.add_argument("--max-steps", type=int, default=2_000)
    parser.add_argument("--eval-interval", type=int, default=100)
    parser.add_argument("--eval-batches", type=int, default=20)
    parser.add_argument("--save-interval", type=int, default=250)
    parser.add_argument("--warmup-steps", type=int, default=50)
    parser.add_argument("--learning-rate", type=float, default=5e-5)
    parser.add_argument("--min-learning-rate", type=float, default=5e-6)
    parser.add_argument("--weight-decay", type=float, default=0.05)
    parser.add_argument("--grad-clip", type=float, default=1.0)
    parser.add_argument("--seed", type=int, default=2027)
    parser.add_argument("--compile", action="store_true")
    parser.add_argument("--gradient-checkpointing", action="store_true")
    parser.add_argument("--resume", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.batch_size < 1 or args.grad_accum < 1:
        raise ValueError("batch-size and grad-accum must be positive")
    if args.max_steps < 1 or args.eval_interval < 1 or args.eval_batches < 1:
        raise ValueError("max-steps, eval-interval and eval-batches must be positive")
    if args.save_interval < 1:
        raise ValueError("save-interval must be positive")
    if args.learning_rate <= 0 or args.min_learning_rate < 0:
        raise ValueError("learning rates must be non-negative and peak learning rate positive")
    if args.min_learning_rate > args.learning_rate:
        raise ValueError("min-learning-rate cannot exceed learning-rate")
    if args.warmup_steps < 0 or args.warmup_steps >= args.max_steps:
        raise ValueError("warmup-steps must be in [0, max-steps)")

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(args.seed)
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.set_float32_matmul_precision("high")

    config = load_config(args.config)
    device = choose_device(args.device)
    train_split = load_sft_split(
        args.train_ids, args.train_labels, block_size=config.block_size
    )
    validation_split = load_sft_split(
        args.val_ids, args.val_labels, block_size=config.block_size
    )
    amp_dtype, use_grad_scaler = choose_autocast(device)

    model = KilnLanguageModel(config)
    base_checkpoint_sha256 = load_base_weights(args.base_checkpoint, model, config)
    model.to(device)
    if args.gradient_checkpointing:
        model.enable_gradient_checkpointing(True)

    optimizer_kwargs: dict[str, Any] = {
        "lr": args.learning_rate,
        "weight_decay": args.weight_decay,
        "betas": (0.9, 0.95),
    }
    if device.type == "cuda":
        optimizer_kwargs["fused"] = True
    try:
        optimizer = torch.optim.AdamW(model.parameters(), **optimizer_kwargs)
    except (TypeError, RuntimeError):
        optimizer_kwargs.pop("fused", None)
        optimizer = torch.optim.AdamW(model.parameters(), **optimizer_kwargs)

    scaler = torch.amp.GradScaler("cuda", enabled=use_grad_scaler)
    train_model: torch.nn.Module = model
    if args.compile:
        if not hasattr(torch, "compile"):
            raise RuntimeError("this PyTorch build does not provide torch.compile")
        train_model = torch.compile(model)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    run_config = {
        "schema": "kiln.foundry.sft-run.v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "objective": "assistant_tokens_only",
        "trained_from_scratch_base": True,
        "pretrained_weights_used": False,
        "external_teacher_used": False,
        "base_checkpoint": str(args.base_checkpoint),
        "base_checkpoint_sha256": base_checkpoint_sha256,
        "model_config": config.to_dict(),
        "model_parameters": model.parameter_count(),
        "device": str(device),
        "precision": str(amp_dtype or torch.float32),
        "batch_size": args.batch_size,
        "gradient_accumulation": args.grad_accum,
        "effective_batch_sequences": args.batch_size * args.grad_accum,
        "max_steps": args.max_steps,
        "learning_rate": args.learning_rate,
        "min_learning_rate": args.min_learning_rate,
        "seed": args.seed,
        "torch_version": torch.__version__,
        "compile": args.compile,
        "gradient_checkpointing": args.gradient_checkpointing,
        "train_ids_sha256": sha256_file(args.train_ids),
        "train_labels_sha256": sha256_file(args.train_labels),
        "val_ids_sha256": sha256_file(args.val_ids),
        "val_labels_sha256": sha256_file(args.val_labels),
    }
    (args.output_dir / "run_config.json").write_text(
        json.dumps(run_config, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    log_path = args.output_dir / "training_log.jsonl"
    step = 0
    best_validation_loss = float("inf")

    if args.resume:
        if not args.resume.is_file():
            raise FileNotFoundError(args.resume)
        checkpoint_data = torch.load(
            args.resume, map_location="cpu", weights_only=False
        )
        if checkpoint_data.get("format") != "kiln.foundry.sft-checkpoint.v1":
            raise ValueError("resume file is not a Kiln Foundry SFT checkpoint")
        if checkpoint_data.get("model_config") != config.to_dict():
            raise ValueError("resume checkpoint architecture does not match --config")
        if checkpoint_data.get("base_checkpoint_sha256") != base_checkpoint_sha256:
            raise ValueError("resume checkpoint was created from a different base checkpoint")
        model.load_state_dict(checkpoint_data["model"], strict=True)
        optimizer.load_state_dict(checkpoint_data["optimizer"])
        scaler.load_state_dict(checkpoint_data.get("scaler", {}))
        step = int(checkpoint_data["step"])
        best_validation_loss = float(
            checkpoint_data.get("best_validation_loss", float("inf"))
        )
        if "python_rng" in checkpoint_data:
            random.setstate(checkpoint_data["python_rng"])
        if "numpy_rng" in checkpoint_data:
            np.random.set_state(checkpoint_data["numpy_rng"])
        if "torch_rng" in checkpoint_data:
            torch.set_rng_state(checkpoint_data["torch_rng"])
        if device.type == "cuda" and checkpoint_data.get("cuda_rng"):
            torch.cuda.set_rng_state_all(checkpoint_data["cuda_rng"])

    def save_checkpoint(filename: str) -> None:
        payload = {
            "format": "kiln.foundry.sft-checkpoint.v1",
            "trained_from_scratch": True,
            "pretrained_weights_used": False,
            "external_teacher_used": False,
            "objective": "assistant_tokens_only",
            "base_checkpoint_sha256": base_checkpoint_sha256,
            "model_config": config.to_dict(),
            "model_parameters": model.parameter_count(),
            "step": step,
            "best_validation_loss": best_validation_loss,
            "model": model.state_dict(),
            "optimizer": optimizer.state_dict(),
            "scaler": scaler.state_dict(),
            "python_rng": random.getstate(),
            "numpy_rng": np.random.get_state(),
            "torch_rng": torch.get_rng_state(),
            "cuda_rng": torch.cuda.get_rng_state_all() if device.type == "cuda" else None,
        }
        atomic_torch_save(payload, args.output_dir / filename)

    print(
        f"Kiln SFT: {model.parameter_count():,} parameters | device={device} | "
        f"precision={amp_dtype or torch.float32} | "
        f"supervision=assistant-only | batch={args.batch_size} x {args.grad_accum}"
    )

    last_loss = float("nan")
    while step < args.max_steps:
        if step % args.eval_interval == 0:
            validation_loss = evaluate(
                train_model,
                validation_split,
                eval_batches=args.eval_batches,
                batch_size=args.batch_size,
                device=device,
                amp_dtype=amp_dtype,
            )
            improved = validation_loss < best_validation_loss
            if improved:
                best_validation_loss = validation_loss
                save_checkpoint("best.pt")
            append_jsonl(
                log_path,
                {
                    "at": datetime.now(timezone.utc).isoformat(),
                    "step": step,
                    "event": "evaluation",
                    "validation_loss": validation_loss,
                    "best_validation_loss": best_validation_loss,
                    "learning_rate": optimizer.param_groups[0]["lr"],
                    "improved": improved,
                },
            )
            print(
                f"step {step:>6} | val {validation_loss:.4f} | "
                f"best {best_validation_loss:.4f}"
            )

        step_lr = learning_rate_at(
            step,
            max_steps=args.max_steps,
            warmup_steps=args.warmup_steps,
            peak_lr=args.learning_rate,
            min_lr=args.min_learning_rate,
        )
        for group in optimizer.param_groups:
            group["lr"] = step_lr

        optimizer.zero_grad(set_to_none=True)
        step_loss = 0.0
        started = time.perf_counter()
        for _ in range(args.grad_accum):
            input_ids, targets = get_sft_batch(
                *train_split,
                batch_size=args.batch_size,
                device=device,
            )
            with make_autocast(device, amp_dtype):
                _, loss = train_model(input_ids, targets)
            if loss is None or not torch.isfinite(loss):
                raise FloatingPointError(f"non-finite SFT loss at step {step}")
            step_loss += float(loss.detach().item()) / args.grad_accum
            scaler.scale(loss / args.grad_accum).backward()

        scaler.unscale_(optimizer)
        gradient_norm = torch.nn.utils.clip_grad_norm_(model.parameters(), args.grad_clip)
        scaler.step(optimizer)
        scaler.update()
        last_loss = step_loss
        elapsed = max(1e-9, time.perf_counter() - started)
        step += 1

        if step % 10 == 0:
            append_jsonl(
                log_path,
                {
                    "at": datetime.now(timezone.utc).isoformat(),
                    "step": step,
                    "event": "train",
                    "loss": step_loss,
                    "gradient_norm": float(gradient_norm.detach().item()),
                    "learning_rate": step_lr,
                    "sequences_per_second": (
                        args.batch_size * args.grad_accum / elapsed
                    ),
                },
            )

        if step % args.save_interval == 0:
            save_checkpoint("last.pt")

    save_checkpoint("last.pt")
    append_jsonl(
        log_path,
        {
            "at": datetime.now(timezone.utc).isoformat(),
            "step": step,
            "event": "finished",
            "last_train_loss": last_loss,
            "best_validation_loss": best_validation_loss,
        },
    )
    print(
        f"SFT finished at step {step}; best validation loss "
        f"{best_validation_loss:.4f}. Checkpoints are in {args.output_dir}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
