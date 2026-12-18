"""Train a small KACF model from random initialization on JSONL text.

Input format: one JSON object per line with a non-empty "text" string.
This script never downloads a model, tokenizer, or dataset. It is a CPU-capable
smoke trainer; serious runs need curated data, validation splits and profiling.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
from pathlib import Path

import torch

from training.kacf import KACFConfig, KACFModel
from training.kacf.tokenizer import ByteTokenizer
from training.kacf.bpe_tokenizer import BytePairTokenizer


def load_text(path: Path) -> list[str]:
    rows: list[str] = []
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"invalid JSON on line {line_number}: {error}") from error
            text = record.get("text") if isinstance(record, dict) else None
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"line {line_number} must contain non-empty text")
            rows.append(text.strip())
    if not rows:
        raise ValueError("training file contains no text records")
    return rows


def summarize_router_load(expert_counts: list[torch.Tensor]) -> list[dict[str, float | int]]:
    """Summarize expert utilization without retaining autograd graphs."""
    summaries: list[dict[str, float | int]] = []
    for layer_index, counts in enumerate(expert_counts, start=1):
        if counts.ndim != 1 or counts.numel() < 1:
            raise ValueError("each expert-count tensor must be a non-empty vector")
        if torch.any(counts < 0):
            raise ValueError("expert counts cannot be negative")
        values = counts.detach().to(device="cpu", dtype=torch.float64)
        total = float(values.sum().item())
        experts = int(values.numel())
        if total == 0:
            entropy, max_to_mean, coefficient_of_variation = 0.0, 0.0, 0.0
        else:
            probabilities = values / total
            nonzero = probabilities[probabilities > 0]
            entropy = float((-(nonzero * nonzero.log()).sum() / math.log(experts)).item()) if experts > 1 else 1.0
            mean = float(values.mean().item())
            max_to_mean = float(values.max().item() / mean) if mean > 0 else 0.0
            coefficient_of_variation = float((values.std(unbiased=False) / mean).item()) if mean > 0 else 0.0
        summaries.append({
            "layer": layer_index,
            "assignments": int(total),
            "dead_experts": int((values == 0).sum().item()),
            "normalized_entropy": entropy,
            "max_to_mean_load": max_to_mean,
            "load_coefficient_of_variation": coefficient_of_variation,
        })
    return summaries


def make_windows(texts: list[str], tokenizer: ByteTokenizer | BytePairTokenizer, sequence_length: int) -> torch.Tensor:
    token_stream: list[int] = []
    for text in texts:
        token_stream.extend(tokenizer.encode(text, add_eos=True))
    if len(token_stream) < sequence_length + 1:
        raise ValueError(
            f"need at least {sequence_length + 1} byte tokens; found {len(token_stream)}"
        )
    usable = (len(token_stream) // sequence_length) * sequence_length
    windows = [
        token_stream[start : start + sequence_length]
        for start in range(0, usable - sequence_length + 1, sequence_length)
    ]
    return torch.tensor(windows, dtype=torch.long)


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def save_training_checkpoint(
    output: Path,
    model: KACFModel,
    optimizer: torch.optim.Optimizer,
    tokenizer: ByteTokenizer | BytePairTokenizer,
    *,
    step: int,
    losses: list[float],
    run_config: dict[str, object],
    last_batch_router_load: list[dict[str, float | int]],
) -> None:
    """Atomically persist model, optimizer and RNG state for exact continuation."""
    output.parent.mkdir(parents=True, exist_ok=True)
    checkpoint = {
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "optimizer": optimizer.state_dict(),
        "config": model.architecture_manifest(),
        "tokenizer": tokenizer.manifest(),
        "tokenizer_artifact": (
            tokenizer.to_dict() if isinstance(tokenizer, BytePairTokenizer) else None
        ),
        "training": {
            "step": step,
            "steps": step,
            "losses": losses,
            "run_config": run_config,
            "last_batch_router_load": last_batch_router_load,
        },
        "rng_state": {
            "python": random.getstate(),
            "torch": torch.get_rng_state(),
            "cuda": torch.cuda.get_rng_state_all() if torch.cuda.is_available() else None,
        },
    }
    temporary = output.with_name(output.name + ".tmp")
    try:
        torch.save(checkpoint, temporary)
        os.replace(temporary, output)
    finally:
        if temporary.exists():
            temporary.unlink()


def load_training_checkpoint(
    path: Path,
    model: KACFModel,
    optimizer: torch.optim.Optimizer,
    tokenizer: ByteTokenizer | BytePairTokenizer,
    *,
    expected_run_config: dict[str, object],
    device: torch.device,
) -> tuple[int, list[float], list[dict[str, float | int]]]:
    """Restore a compatible training run and its random-number streams."""
    checkpoint = torch.load(path, map_location=device, weights_only=False)
    if checkpoint.get("format") != "kiln-kacf-state-dict-v1":
        raise ValueError("resume checkpoint has an unsupported format")
    training = checkpoint.get("training")
    if not isinstance(training, dict) or "optimizer" not in checkpoint:
        raise ValueError("checkpoint has no optimizer state; it cannot resume training")
    if checkpoint.get("config") != model.architecture_manifest():
        raise ValueError("resume checkpoint architecture does not match this run")
    if checkpoint.get("tokenizer") != tokenizer.manifest():
        raise ValueError("resume checkpoint tokenizer does not match this run")
    if training.get("run_config") != expected_run_config:
        raise ValueError("resume settings or training data differ from the saved run")
    step = training.get("step")
    losses = training.get("losses")
    if not isinstance(step, int) or step < 0 or not isinstance(losses, list):
        raise ValueError("resume checkpoint has invalid step/loss history")
    model.load_state_dict(checkpoint["model"], strict=True)
    optimizer.load_state_dict(checkpoint["optimizer"])
    rng_state = checkpoint.get("rng_state")
    if not isinstance(rng_state, dict) or "torch" not in rng_state or "python" not in rng_state:
        raise ValueError("resume checkpoint is missing random-number-generator state")
    random.setstate(rng_state["python"])
    torch.set_rng_state(rng_state["torch"].cpu())
    cuda_state = rng_state.get("cuda")
    if cuda_state is not None and torch.cuda.is_available():
        torch.cuda.set_rng_state_all(cuda_state)
    router_load = training.get("last_batch_router_load", [])
    if not isinstance(router_load, list):
        raise ValueError("resume checkpoint has invalid router telemetry")
    return step, [float(value) for value in losses], router_load


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True, help="JSONL file with text fields")
    parser.add_argument("--output", type=Path, default=Path("artifacts/kacf-small.pt"))
    parser.add_argument("--tokenizer", type=Path, help="optional locally trained Kiln BPE tokenizer JSON")
    parser.add_argument("--steps", type=int, default=100, help="total target steps, including steps already completed")
    parser.add_argument("--resume-from", type=Path, help="resume from a compatible training checkpoint")
    parser.add_argument("--save-every", type=int, default=0, help="atomically checkpoint every N steps; 0 saves only at completion")
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--sequence-length", type=int, default=128)
    parser.add_argument("--width", type=int, default=128)
    parser.add_argument("--layers", type=int, default=4)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--experts", type=int, default=4)
    parser.add_argument("--learning-rate", type=float, default=3e-4)
    parser.add_argument("--router-aux-coefficient", type=float, default=0.01,
                        help="weight for the expert load-balancing auxiliary loss")
    parser.add_argument("--router-z-loss-coefficient", type=float, default=0.001,
                        help="weight for the router log-partition stabilization loss")
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    args = parser.parse_args()

    if args.steps < 1 or args.batch_size < 1:
        parser.error("--steps and --batch-size must be positive")
    if args.save_every < 0:
        parser.error("--save-every must be non-negative")
    if args.sequence_length < 2:
        parser.error("--sequence-length must be at least 2")
    if args.learning_rate <= 0:
        parser.error("--learning-rate must be positive")
    if args.router_aux_coefficient < 0:
        parser.error("--router-aux-coefficient must be non-negative")
    if args.router_z_loss_coefficient < 0:
        parser.error("--router-z-loss-coefficient must be non-negative")

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA requested but unavailable")
    device = (
        torch.device("cuda" if torch.cuda.is_available() else "cpu")
        if args.device == "auto" else torch.device(args.device)
    )

    tokenizer = BytePairTokenizer.load(args.tokenizer) if args.tokenizer else ByteTokenizer()
    texts = load_text(args.data)
    windows = make_windows(texts, tokenizer, args.sequence_length)
    if len(windows) == 0:
        parser.error("dataset did not produce any complete training windows")

    config = KACFConfig(
        vocab_size=tokenizer.vocab_size,
        max_seq_len=args.sequence_length,
        width=args.width,
        layers=args.layers,
        heads=args.heads,
        experts=args.experts,
    )
    model = KACFModel(config).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate)
    run_config: dict[str, object] = {
        "data_sha256": file_sha256(args.data),
        "tokenizer": tokenizer.manifest(),
        "architecture": model.architecture_manifest(),
        "batch_size": args.batch_size,
        "sequence_length": args.sequence_length,
        "learning_rate": args.learning_rate,
        "router_aux_coefficient": args.router_aux_coefficient,
        "router_z_loss_coefficient": args.router_z_loss_coefficient,
        "seed": args.seed,
        "device": str(device),
    }
    start_step = 0
    losses: list[float] = []
    last_router_load: list[dict[str, float | int]] = []
    if args.resume_from:
        start_step, losses, last_router_load = load_training_checkpoint(
            args.resume_from, model, optimizer, tokenizer,
            expected_run_config=run_config, device=device,
        )
        if start_step >= args.steps:
            parser.error(f"checkpoint already reached step {start_step}; --steps must be greater")
        if len(losses) != start_step:
            parser.error("checkpoint loss history does not match its completed step count")
        print(f"resumed={args.resume_from} completed_steps={start_step}")

    model.train()
    for step in range(start_step, args.steps):
        indices = torch.randint(0, len(windows), (args.batch_size,))
        batch = windows.index_select(0, indices).to(device)
        result = model(batch, labels=batch)
        if result["loss"] is None or not torch.isfinite(result["loss"]):
            raise RuntimeError(f"non-finite training loss at step {step + 1}")
        total_loss = (
            result["loss"]
            + args.router_aux_coefficient * result["router_aux_loss"]
            + args.router_z_loss_coefficient * result["router_z_loss"]
        )
        if not torch.isfinite(total_loss):
            raise RuntimeError(f"non-finite combined loss at step {step + 1}")
        optimizer.zero_grad(set_to_none=True)
        total_loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        losses.append(float(result["loss"].detach().cpu()))
        if (step + 1) % 10 == 0 or step == 0:
            balance = float(result["router_aux_loss"].detach().cpu())
            z_loss = float(result["router_z_loss"].detach().cpu())
            routing = summarize_router_load(result["expert_counts"])
            last_router_load = routing
            dead = sum(int(layer["dead_experts"]) for layer in routing)
            mean_entropy = sum(float(layer["normalized_entropy"]) for layer in routing) / len(routing)
            worst_imbalance = max(float(layer["max_to_mean_load"]) for layer in routing)
            print(
                f"step={step + 1} lm_loss={losses[-1]:.4f} "
                f"router_balance={balance:.4f} router_z={z_loss:.4f} "
                f"dead_experts={dead} router_entropy={mean_entropy:.3f} "
                f"worst_load_ratio={worst_imbalance:.2f} device={device}"
            )
        if args.save_every and (step + 1) % args.save_every == 0:
            save_training_checkpoint(
                args.output, model, optimizer, tokenizer, step=step + 1,
                losses=losses, run_config=run_config,
                last_batch_router_load=last_router_load,
            )
            print(f"checkpoint_saved={args.output} step={step + 1}")

    save_training_checkpoint(
        args.output, model, optimizer, tokenizer, step=args.steps,
        losses=losses, run_config=run_config,
        last_batch_router_load=last_router_load,
    )
    print(f"saved={args.output} parameters={model.parameter_count} final_loss={losses[-1]:.4f}")


if __name__ == "__main__":
    main()
        "format": "kiln-kacf-state-dict-v1",
        "model": model.state_dict(),
        "config": model.architecture_manifest(),
        "tokenizer": tokenizer.manifest(),
        "tokenizer_artifact": (
            tokenizer.to_dict() if isinstance(tokenizer, BytePairTokenizer) else None
        ),
        "training": {
            "steps": args.steps,
            "last_batch_router_load": summarize_router_load(result["expert_counts"]),
            "seed": args.seed,
            "device": str(device),
            "final_loss": losses[-1],
            "router_aux_coefficient": args.router_aux_coefficient,
            "router_z_loss_coefficient": args.router_z_loss_coefficient,
            "data_records": len(texts),
            "training_windows": len(windows),
        },
    }
    torch.save(checkpoint, args.output)
    print(f"saved={args.output} parameters={model.parameter_count} final_loss={losses[-1]:.4f}")


if __name__ == "__main__":
    main()
