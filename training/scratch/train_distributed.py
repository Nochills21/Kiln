#!/usr/bin/env python3
"""Experimental multi-GPU FSDP2 pretraining for Kiln Foundry.

Launch with torchrun on a shared filesystem. Every rank reads the same local
uint32 token streams, samples independently, and participates in FSDP2 and
Distributed Checkpoint collectives.

This is a distributed training path, not a claim that a 6B run has completed.
A real GPU smoke run is required before production-scale use.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.distributed as dist
import torch.distributed.checkpoint as dcp
from torch.distributed.checkpoint.state_dict import get_state_dict, set_state_dict
from torch.distributed.checkpoint.stateful import Stateful
from torch.distributed.device_mesh import init_device_mesh
from torch.distributed.fsdp import MixedPrecisionPolicy, fully_shard

from .config import load_config
from .model import KilnLanguageModel
from .train import append_jsonl, get_batch, learning_rate_at, load_tokens, sha256_file


def rank_seed(base_seed: int, rank: int, step: int, stream: int = 0) -> int:
    """Derive a deterministic independent seed for every rank/step/stream."""
    value = (
        int(base_seed)
        + int(rank) * 1_000_003
        + int(step) * 97_409
        + int(stream) * 65_537
    )
    return value % (2**32 - 1)


def effective_batch_tokens(
    *, world_size: int, batch_size: int, grad_accum: int, block_size: int
) -> int:
    values = {
        "world_size": world_size,
        "batch_size": batch_size,
        "grad_accum": grad_accum,
        "block_size": block_size,
    }
    for name, value in values.items():
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise ValueError(f"{name} must be a positive integer")
    return world_size * batch_size * grad_accum * block_size


def seed_process(base_seed: int, rank: int, step: int, stream: int = 0) -> None:
    """Seed all local RNGs at a deterministic step boundary for exact resume."""
    seed = rank_seed(base_seed, rank, step, stream)
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


def initialize_distributed() -> tuple[int, int, int, torch.device]:
    if not torch.cuda.is_available():
        raise RuntimeError("Kiln FSDP2 training requires CUDA GPUs and NCCL")
    required = ("LOCAL_RANK", "RANK", "WORLD_SIZE")
    missing = [key for key in required if key not in os.environ]
    if missing:
        raise RuntimeError(
            "launch this trainer with torchrun; missing environment: "
            + ", ".join(missing)
        )

    local_rank = int(os.environ["LOCAL_RANK"])
    rank = int(os.environ["RANK"])
    world_size = int(os.environ["WORLD_SIZE"])
    if world_size < 2:
        raise ValueError("distributed Foundry training requires at least two ranks")
    if local_rank < 0 or local_rank >= torch.cuda.device_count():
        raise ValueError(
            f"LOCAL_RANK={local_rank} is outside the visible CUDA device range"
        )

    torch.cuda.set_device(local_rank)
    dist.init_process_group(backend="nccl")
    device = torch.device("cuda", local_rank)
    return rank, local_rank, world_size, device


def wrap_model_fsdp2(
    model: KilnLanguageModel,
    *,
    world_size: int,
    precision: str,
) -> tuple[KilnLanguageModel, Any]:
    """Apply FSDP2 bottom-up, grouping each decoder block independently."""
    mesh = init_device_mesh("cuda", (world_size,))
    policy = None
    if precision == "bf16":
        if not torch.cuda.is_bf16_supported():
            raise RuntimeError(
                "BF16 was requested but this GPU does not report BF16 support; "
                "rerun with --precision fp32"
            )
        policy = MixedPrecisionPolicy(
            param_dtype=torch.bfloat16,
            reduce_dtype=torch.float32,
        )
    elif precision != "fp32":
        raise ValueError("precision must be bf16 or fp32")

    for block in model.blocks:
        fully_shard(block, mesh=mesh, mp_policy=policy)
    fully_shard(model, mesh=mesh, mp_policy=policy)
    return model, mesh


class _FSDPTrainingState(Stateful):
    """Distributed-checkpoint adapter for model and optimizer state."""

    def __init__(self, model: torch.nn.Module, optimizer: torch.optim.Optimizer):
        self.model = model
        self.optimizer = optimizer

    def state_dict(self) -> dict[str, Any]:
        model_state, optimizer_state = get_state_dict(self.model, self.optimizer)
        return {"model": model_state, "optimizer": optimizer_state}

    def load_state_dict(self, state_dict: dict[str, Any]) -> None:
        set_state_dict(
            self.model,
            self.optimizer,
            model_state_dict=state_dict["model"],
            optim_state_dict=state_dict["optimizer"],
        )


def broadcast_data_hashes(
    train_path: Path,
    validation_path: Path,
    *,
    rank: int,
) -> tuple[str, str]:
    """Hash large shared datasets once on rank zero and broadcast the result."""
    payload: list[Any] = [None]
    if rank == 0:
        try:
            payload[0] = {
                "ok": True,
                "train_sha256": sha256_file(train_path),
                "validation_sha256": sha256_file(validation_path),
            }
        except Exception as error:
            payload[0] = {"ok": False, "error": f"{type(error).__name__}: {error}"}
    dist.broadcast_object_list(payload, src=0)
    result = payload[0]
    if not isinstance(result, dict) or not result.get("ok"):
        message = result.get("error", "unknown error") if isinstance(result, dict) else "invalid hash result"
        raise RuntimeError(f"could not fingerprint Foundry datasets: {message}")
    return str(result["train_sha256"]), str(result["validation_sha256"])


def distributed_mean(local_total: float, local_count: int, device: torch.device) -> float:
    values = torch.tensor(
        [local_total, float(local_count)],
        dtype=torch.float64,
        device=device,
    )
    dist.all_reduce(values, op=dist.ReduceOp.SUM)
    count = float(values[1].item())
    if count <= 0:
        raise RuntimeError("distributed metric has no observations")
    return float((values[0] / values[1]).item())


@torch.no_grad()
def evaluate(
    model: torch.nn.Module,
    train_data: np.memmap,
    validation_data: np.memmap,
    *,
    eval_batches: int,
    batch_size: int,
    block_size: int,
    device: torch.device,
    base_seed: int,
    rank: int,
    step: int,
) -> dict[str, float]:
    model.eval()
    metrics: dict[str, float] = {}
    for stream, (name, data) in enumerate(
        (("train", train_data), ("validation", validation_data)),
        start=1,
    ):
        seed_process(base_seed, rank, step, stream=stream)
        losses: list[float] = []
        for _ in range(eval_batches):
            input_ids, targets = get_batch(
                data,
                batch_size=batch_size,
                block_size=block_size,
                device=device,
            )
            # Calling the module (not .forward) is required for FSDP2 hooks.
            _, loss = model(input_ids, targets)
            if loss is None or not torch.isfinite(loss):
                raise FloatingPointError(f"non-finite distributed {name} loss")
            losses.append(float(loss.item()))
        metrics[name] = distributed_mean(sum(losses), len(losses), device)

    model.train()
    return metrics


def _atomic_json_write(target: Path, payload: dict[str, Any]) -> None:
    temporary = target.with_name(target.name + ".tmp")
    temporary.write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, target)


def save_distributed_checkpoint(
    model: torch.nn.Module,
    optimizer: torch.optim.Optimizer,
    *,
    output_dir: Path,
    alias: str,
    step: int,
    metadata: dict[str, Any],
    rank: int,
) -> Path:
    """Write per-rank sharded model/optimizer state and publish a rank-zero pointer."""
    if alias not in {"best", "last"}:
        raise ValueError("checkpoint alias must be best or last")

    name = f"{alias}-step-{step:08d}"
    target = output_dir / name
    temporary = output_dir / f".{name}.incomplete"
    pointer_path = output_dir / f"{alias}_checkpoint.json"
    previous_name: str | None = None

    if rank == 0:
        output_dir.mkdir(parents=True, exist_ok=True)
        if pointer_path.is_file():
            try:
                previous_name = json.loads(
                    pointer_path.read_text(encoding="utf-8")
                ).get("checkpoint")
            except (OSError, json.JSONDecodeError):
                previous_name = None
        if temporary.exists():
            shutil.rmtree(temporary)
        temporary.mkdir(parents=True)
    dist.barrier()

    state = _FSDPTrainingState(model, optimizer)
    dcp.save({"training": state}, checkpoint_id=str(temporary))
    dist.barrier()

    if rank == 0:
        state_file = temporary / "trainer_state.json"
        _atomic_json_write(state_file, metadata)
        if target.exists():
            shutil.rmtree(target)
        os.replace(temporary, target)
        _atomic_json_write(
            pointer_path,
            {"checkpoint": name, "step": step},
        )
        # Keep only the active best and last checkpoints. A 6B optimizer
        # checkpoint is large; silently retaining every interval is unsafe.
        if (
            isinstance(previous_name, str)
            and previous_name != name
            and Path(previous_name).name == previous_name
        ):
            previous_path = output_dir / previous_name
            if previous_path.is_dir():
                shutil.rmtree(previous_path)
    dist.barrier()
    return target


def load_distributed_checkpoint(
    checkpoint_dir: Path,
    model: torch.nn.Module,
    optimizer: torch.optim.Optimizer,
    *,
    config: Any,
    train_sha256: str,
    validation_sha256: str,
    rank: int,
) -> dict[str, Any]:
    """Load a DCP checkpoint and validate its training identity."""
    payload: list[Any] = [None]
    if rank == 0:
        try:
            metadata_path = checkpoint_dir / "trainer_state.json"
            if not metadata_path.is_file():
                raise FileNotFoundError(
                    f"{checkpoint_dir} is missing trainer_state.json"
                )
            payload[0] = {
                "ok": True,
                "metadata": json.loads(
                    metadata_path.read_text(encoding="utf-8")
                ),
            }
        except Exception as error:
            payload[0] = {
                "ok": False,
                "error": f"{type(error).__name__}: {error}",
            }

    # Broadcast rank-zero read errors too, so peers raise instead of hanging
    # while waiting for a metadata broadcast that will never happen.
    dist.broadcast_object_list(payload, src=0)
    result = payload[0]
    if not isinstance(result, dict) or not result.get("ok"):
        message = result.get("error", "unknown error") if isinstance(result, dict) else "invalid metadata result"
        raise RuntimeError(f"could not read distributed checkpoint metadata: {message}")
    metadata = result.get("metadata")
    if not isinstance(metadata, dict):
        raise RuntimeError("distributed checkpoint metadata is invalid")
    if metadata.get("schema") != "kiln.foundry.fsdp2-run.v1":
        raise ValueError("checkpoint is not a Kiln Foundry FSDP2 run")
    if metadata.get("trained_from_scratch") is not True:
        raise ValueError("checkpoint is not marked as trained from scratch")
    if metadata.get("pretrained_weights_used") is not False:
        raise ValueError("checkpoint does not explicitly rule out pretrained weights")
    if metadata.get("external_teacher_used") is not False:
        raise ValueError("checkpoint does not explicitly rule out external teachers")
    if metadata.get("model_config") != config.to_dict():
        raise ValueError("distributed checkpoint architecture does not match --config")
    if metadata.get("train_sha256") != train_sha256:
        raise ValueError("distributed checkpoint training data hash does not match")
    if metadata.get("validation_sha256") != validation_sha256:
        raise ValueError("distributed checkpoint validation data hash does not match")

    state = _FSDPTrainingState(model, optimizer)
    dcp.load({"training": state}, checkpoint_id=str(checkpoint_dir))
    dist.barrier()
    return metadata


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--train-bin", type=Path, required=True)
    parser.add_argument("--val-bin", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("outputs/foundry/fsdp2-run-001"))
    parser.add_argument("--resume", type=Path, default=None)
    parser.add_argument("--precision", choices=["bf16", "fp32"], default="bf16")
    parser.add_argument("--batch-size", type=int, default=1, help="per-GPU batch size")
    parser.add_argument("--grad-accum", type=int, default=8)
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
    parser.add_argument("--gradient-checkpointing", action="store_true")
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
        raise ValueError("learning rates must be non-negative and peak positive")
    if args.min_learning_rate > args.learning_rate:
        raise ValueError("min-learning-rate cannot exceed learning-rate")
    if args.warmup_steps < 0 or args.warmup_steps >= args.max_steps:
        raise ValueError("warmup-steps must be in [0, max-steps)")

    rank, local_rank, world_size, device = initialize_distributed()
    try:
        config = load_config(args.config)
        train_data = load_tokens(args.train_bin, config.block_size)
        validation_data = load_tokens(args.val_bin, config.block_size)
        train_sha256, validation_sha256 = broadcast_data_hashes(
            args.train_bin,
            args.val_bin,
            rank=rank,
        )

        # Build an empty meta model on every rank to avoid allocating a full
        # 6B CPU copy in every process before parameters are sharded.
        with torch.device("meta"):
            model = KilnLanguageModel(config)
        if args.gradient_checkpointing:
            model.enable_gradient_checkpointing(True)
        model, mesh = wrap_model_fsdp2(
            model,
            world_size=world_size,
            precision=args.precision,
        )

        # FSDP2 materializes local shards after wrapping. Initialize only those
        # shards, using rank-specific seeds so each shard has independent values.
        seed_process(args.seed, rank, step=0, stream=999)
        model.to_empty(device=device)
        model.reset_parameters()

        # FSDP2 parameters become DTensors; build the optimizer only afterwards.
        optimizer = torch.optim.AdamW(
            model.parameters(),
            lr=args.learning_rate,
            betas=(0.9, 0.95),
            weight_decay=args.weight_decay,
            foreach=False,
            fused=False,
        )

        args.output_dir.mkdir(parents=True, exist_ok=True)
        run_config = {
            "schema": "kiln.foundry.fsdp2-run.v1",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "trained_from_scratch": True,
            "pretrained_weights_used": False,
            "external_teacher_used": False,
            "distributed_strategy": "pytorch-fsdp2-fully-shard",
            "world_size_at_start": world_size,
            "local_rank": local_rank,
            "model_config": config.to_dict(),
            "model_parameters": config.estimated_parameters(),
            "device": str(device),
            "precision": args.precision,
            "batch_size_per_gpu": args.batch_size,
            "gradient_accumulation": args.grad_accum,
            "effective_batch_tokens": effective_batch_tokens(
                world_size=world_size,
                batch_size=args.batch_size,
                grad_accum=args.grad_accum,
                block_size=config.block_size,
            ),
            "max_steps": args.max_steps,
            "learning_rate": args.learning_rate,
            "min_learning_rate": args.min_learning_rate,
            "seed": args.seed,
            "torch_version": torch.__version__,
            "train_bin": str(args.train_bin),
            "train_sha256": train_sha256,
            "validation_bin": str(args.val_bin),
            "validation_sha256": validation_sha256,
            "gradient_checkpointing": args.gradient_checkpointing,
        }

        if rank == 0:
            (args.output_dir / "run_config.json").write_text(
                json.dumps(run_config, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )
        dist.barrier()

        step = 0
        best_validation_loss = float("inf")
        if args.resume:
            metadata = load_distributed_checkpoint(
                args.resume,
                model,
                optimizer,
                config=config,
                train_sha256=train_sha256,
                validation_sha256=validation_sha256,
                rank=rank,
            )
            step = int(metadata["step"])
            best_validation_loss = float(
                metadata.get("best_validation_loss", float("inf"))
            )
            if rank == 0:
                print(
                    f"Resumed FSDP2 checkpoint at step {step} from {args.resume}",
                    flush=True,
                )

        log_path = args.output_dir / "training_log.jsonl"
        if rank == 0:
            print(
                f"Kiln Foundry FSDP2: {config.estimated_parameters():,} parameters | "
                f"ranks={world_size} | precision={args.precision} | "
                f"effective batch={args.batch_size * args.grad_accum * world_size} "
                f"sequences | context={config.block_size}",
                flush=True,
            )

        last_loss = float("nan")
        while step < args.max_steps:
            if step % args.eval_interval == 0:
                metrics = evaluate(
                    model,
                    train_data,
                    validation_data,
                    eval_batches=args.eval_batches,
                    batch_size=args.batch_size,
                    block_size=config.block_size,
                    device=device,
                    base_seed=args.seed,
                    rank=rank,
                    step=step,
                )
                validation_loss = metrics["validation"]
                improved = validation_loss < best_validation_loss
                if improved:
                    best_validation_loss = validation_loss
                    metadata = {
                        **run_config,
                        "step": step,
                        "best_validation_loss": best_validation_loss,
                        "checkpoint_created_at": datetime.now(timezone.utc).isoformat(),
                        "rank_seed_policy": "base_seed_plus_rank_step_stream",
                    }
                    save_distributed_checkpoint(
                        model,
                        optimizer,
                        output_dir=args.output_dir,
                        alias="best",
                        step=step,
                        metadata=metadata,
                        rank=rank,
                    )

                if rank == 0:
                    append_jsonl(
                        log_path,
                        {
                            "at": datetime.now(timezone.utc).isoformat(),
                            "step": step,
                            "event": "evaluation",
                            "train_loss": metrics["train"],
                            "validation_loss": validation_loss,
                            "best_validation_loss": best_validation_loss,
                            "improved": improved,
                        },
                    )
                    print(
                        f"step {step:>7} | train {metrics['train']:.4f} | "
                        f"val {validation_loss:.4f} | best {best_validation_loss:.4f}",
                        flush=True,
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
            seed_process(args.seed, rank, step)
            step_loss = 0.0
            started = time.perf_counter()
            for _ in range(args.grad_accum):
                input_ids, targets = get_batch(
                    train_data,
                    batch_size=args.batch_size,
                    block_size=config.block_size,
                    device=device,
                )
                _, loss = model(input_ids, targets)
                if loss is None or not torch.isfinite(loss):
                    raise FloatingPointError(f"non-finite FSDP2 loss at step {step}")
                step_loss += float(loss.detach().item()) / args.grad_accum
                (loss / args.grad_accum).backward()

            gradient_norm = torch.nn.utils.clip_grad_norm_(
                model.parameters(), args.grad_clip
            )
            optimizer.step()
            torch.cuda.synchronize(device)
            elapsed_tensor = torch.tensor(
                [time.perf_counter() - started],
                dtype=torch.float64,
                device=device,
            )
            dist.all_reduce(elapsed_tensor, op=dist.ReduceOp.MAX)
            elapsed = max(1e-9, float(elapsed_tensor.item()))
            step += 1

            last_loss = distributed_mean(step_loss, 1, device)
            if step % 10 == 0 and rank == 0:
                append_jsonl(
                    log_path,
                    {
                        "at": datetime.now(timezone.utc).isoformat(),
                        "step": step,
                        "event": "train",
                        "loss": last_loss,
                        "gradient_norm_local_shard": float(gradient_norm.detach().item()),
                        "learning_rate": step_lr,
                        "tokens_per_second_global": (
                            args.batch_size
                            * args.grad_accum
                            * config.block_size
                            * world_size
                            / elapsed
                        ),
                    },
                )

            if step % args.save_interval == 0 or step == args.max_steps:
                metadata = {
                    **run_config,
                    "step": step,
                    "best_validation_loss": best_validation_loss,
                    "checkpoint_created_at": datetime.now(timezone.utc).isoformat(),
                    "rank_seed_policy": "base_seed_plus_rank_step_stream",
                }
                save_distributed_checkpoint(
                    model,
                    optimizer,
                    output_dir=args.output_dir,
                    alias="last",
                    step=step,
                    metadata=metadata,
                    rank=rank,
                )

        if rank == 0:
            print(
                f"FSDP2 training finished at step {step}; "
                f"best validation loss {best_validation_loss:.4f}.",
                flush=True,
            )
        return 0
    finally:
        if dist.is_initialized():
            dist.destroy_process_group()


if __name__ == "__main__":
    raise SystemExit(main())
