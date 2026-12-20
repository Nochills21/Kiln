#!/usr/bin/env python3
"""Train Kiln's randomly initialized decoder-only language model.

The trainer loads only Kiln Foundry's JSON architecture config and local uint32
token streams. It never loads a pretrained checkpoint, model hub ID, adapter,
or external inference service.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import time
from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .config import load_config
from .model import KilnLanguageModel


def choose_device(requested: str) -> torch.device:
    if requested != "auto":
        device = torch.device(requested)
        if device.type == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("CUDA was requested but is not available")
        if device.type == "mps" and not (
            hasattr(torch.backends, "mps") and torch.backends.mps.is_available()
        ):
            raise RuntimeError("MPS was requested but is not available")
        return device
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def choose_autocast(device: torch.device) -> tuple[torch.dtype | None, bool]:
    if device.type == "cuda":
        if torch.cuda.is_bf16_supported():
            return torch.bfloat16, False
        return torch.float16, True
    if device.type == "mps":
        return torch.float16, False
    return None, False


def make_autocast(device: torch.device, dtype: torch.dtype | None):
    if dtype is None:
        return nullcontext()
    return torch.autocast(device_type=device.type, dtype=dtype)


def load_tokens(path: Path, block_size: int) -> np.memmap:
    if not path.is_file():
        raise FileNotFoundError(path)
    if path.stat().st_size % np.dtype(np.uint32).itemsize:
        raise ValueError(f"{path} is not aligned to uint32 tokens")
    data = np.memmap(path, dtype=np.uint32, mode="r")
    if data.size < block_size + 2:
        raise ValueError(
            f"{path} has {data.size} tokens; at least {block_size + 2} are required"
        )
    return data


def get_batch(
    data: np.memmap,
    *,
    batch_size: int,
    block_size: int,
    device: torch.device,
) -> tuple[torch.Tensor, torch.Tensor]:
    maximum_start = len(data) - block_size - 1
    starts = np.random.randint(0, maximum_start + 1, size=batch_size)
    rows = np.stack(
        [data[int(start) : int(start) + block_size + 1] for start in starts],
        axis=0,
    ).astype(np.int64, copy=False)
    input_ids = torch.as_tensor(rows[:, :-1], dtype=torch.long, device=device)
    # The model shifts logits and labels internally; pass the same token window
    # as labels so position t is trained to predict token t+1.
    targets = input_ids
    return input_ids, targets


def learning_rate_at(
    step: int,
    *,
    max_steps: int,
    warmup_steps: int,
    peak_lr: float,
    min_lr: float,
) -> float:
    if warmup_steps > 0 and step < warmup_steps:
        return peak_lr * (step + 1) / warmup_steps
    decay_span = max(1, max_steps - warmup_steps)
    progress = min(1.0, max(0.0, (step - warmup_steps) / decay_span))
    cosine = 0.5 * (1.0 + math.cos(math.pi * progress))
    return min_lr + (peak_lr - min_lr) * cosine


def atomic_torch_save(payload: dict[str, Any], target: Path) -> None:
    temporary = target.with_name(target.name + ".tmp")
    torch.save(payload, temporary)
    os.replace(temporary, target)


def sha256_file(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def append_jsonl(path: Path, payload: dict[str, Any]) -> None:
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(payload, sort_keys=True) + "\n")


def evaluate(
    model: torch.nn.Module,
    train_data: np.memmap,
    validation_data: np.memmap,
    *,
    eval_batches: int,
    batch_size: int,
    block_size: int,
    device: torch.device,
    amp_dtype: torch.dtype | None,
) -> dict[str, float]:
    model.eval()
    results: dict[str, float] = {}
    with torch.no_grad():
        for name, data in (("train", train_data), ("validation", validation_data)):
            losses: list[float] = []
            for _ in range(eval_batches):
                input_ids, targets = get_batch(
                    data,
                    batch_size=batch_size,
                    block_size=block_size,
                    device=device,
                )
                with make_autocast(device, amp_dtype):
                    _, loss = model(input_ids, targets)
                if loss is None or not torch.isfinite(loss):
                    raise FloatingPointError(f"non-finite {name} evaluation loss")
                losses.append(float(loss.item()))
            results[name] = sum(losses) / len(losses)
    model.train()
    return results


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--train-bin", type=Path, required=True)
    parser.add_argument("--val-bin", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("outputs/foundry/run-001"))
    parser.add_argument("--device", default="auto")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=16)
    parser.add_argument("--max-steps", type=int, default=10_000)
    parser.add_argument("--eval-interval", type=int, default=250)
    parser.add_argument("--eval-batches", type=int, default=20)
    parser.add_argument("--save-interval", type=int, default=500)
    parser.add_argument("--warmup-steps", type=int, default=200)
    parser.add_argument("--learning-rate", type=float, default=3e-4)
    parser.add_argument("--min-learning-rate", type=float, default=3e-5)
    parser.add_argument("--weight-decay", type=float, default=0.1)
    parser.add_argument("--grad-clip", type=float, default=1.0)
    parser.add_argument("--seed", type=int, default=1337)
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
    train_data = load_tokens(args.train_bin, config.block_size)
    validation_data = load_tokens(args.val_bin, config.block_size)
    amp_dtype, use_grad_scaler = choose_autocast(device)

    model = KilnLanguageModel(config).to(device)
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
        "schema": "kiln.foundry.run.v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "trained_from_scratch": True,
        "pretrained_weights_used": False,
        "external_teacher_used": False,
        "model_config": config.to_dict(),
        "model_parameters": model.parameter_count(),
        "device": str(device),
        "precision": str(amp_dtype or torch.float32),
        "batch_size": args.batch_size,
        "gradient_accumulation": args.grad_accum,
        "effective_batch_tokens": args.batch_size * args.grad_accum * config.block_size,
        "max_steps": args.max_steps,
        "learning_rate": args.learning_rate,
        "min_learning_rate": args.min_learning_rate,
        "seed": args.seed,
        "torch_version": torch.__version__,
        "compile": args.compile,
        "gradient_checkpointing": args.gradient_checkpointing,
        "train_bin": str(args.train_bin),
        "train_bin_sha256": sha256_file(args.train_bin),
        "validation_bin": str(args.val_bin),
        "validation_bin_sha256": sha256_file(args.val_bin),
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
            args.resume,
            map_location="cpu",
            weights_only=False,
        )
        if checkpoint_data.get("model_config") != config.to_dict():
            raise ValueError("checkpoint architecture does not match --config")
        model.load_state_dict(checkpoint_data["model"])
        optimizer.load_state_dict(checkpoint_data["optimizer"])
        step = int(checkpoint_data["step"])
        best_validation_loss = float(checkpoint_data.get("best_validation_loss", float("inf")))
        if "scaler" in checkpoint_data:
            scaler.load_state_dict(checkpoint_data["scaler"])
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
            "format": "kiln.foundry.checkpoint.v1",
            "trained_from_scratch": True,
            "pretrained_weights_used": False,
            "external_teacher_used": False,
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
        f"Kiln Foundry: {model.parameter_count():,} parameters | "
        f"device={device} | precision={amp_dtype or torch.float32} | "
        f"context={config.block_size} | batch={args.batch_size} x {args.grad_accum}"
    )

    last_loss = float("nan")
    while step < args.max_steps:
        if step % args.eval_interval == 0:
            metrics = evaluate(
                train_model,
                train_data,
                validation_data,
                eval_batches=args.eval_batches,
                batch_size=args.batch_size,
                block_size=config.block_size,
                device=device,
                amp_dtype=amp_dtype,
            )
            validation_loss = metrics["validation"]
            improved = validation_loss < best_validation_loss
            if improved:
                best_validation_loss = validation_loss
                save_checkpoint("best.pt")
            event = {
                "at": datetime.now(timezone.utc).isoformat(),
                "step": step,
                "event": "evaluation",
                "train_loss": metrics["train"],
                "validation_loss": validation_loss,
                "best_validation_loss": best_validation_loss,
                "learning_rate": optimizer.param_groups[0]["lr"],
                "improved": improved,
            }
            append_jsonl(log_path, event)
            print(
                f"step {step:>7} | train {metrics['train']:.4f} | "
                f"val {validation_loss:.4f} | best {best_validation_loss:.4f}"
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
            input_ids, targets = get_batch(
                train_data,
                batch_size=args.batch_size,
                block_size=config.block_size,
                device=device,
            )
            with make_autocast(device, amp_dtype):
                _, loss = train_model(input_ids, targets)
            if loss is None or not torch.isfinite(loss):
                raise FloatingPointError(f"non-finite training loss at step {step}")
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
            tokens_per_second = (
                args.batch_size * args.grad_accum * config.block_size / elapsed
            )
            append_jsonl(
                log_path,
                {
                    "at": datetime.now(timezone.utc).isoformat(),
                    "step": step,
                    "event": "train",
                    "loss": step_loss,
                    "gradient_norm": float(gradient_norm.detach().item()),
                    "learning_rate": step_lr,
                    "tokens_per_second": tokens_per_second,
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
        f"Training finished at step {step}; best validation loss "
        f"{best_validation_loss:.4f}. Checkpoints are in {args.output_dir}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
