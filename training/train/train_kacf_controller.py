"""Train only the KACF continuation heads from explicitly labelled depth data."""

from __future__ import annotations

import argparse
import json
import random
from collections import Counter, defaultdict
from pathlib import Path

import torch

from training.kacf import KACFConfig, KACFModel
from training.kacf.controller import load_controller_records, sha256_file


def load_checkpoint(path: Path, device: torch.device) -> tuple[dict, KACFModel]:
    payload = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("format") != "kiln-kacf-state-dict-v1":
        raise ValueError("unsupported KACF checkpoint format")
    manifest = payload.get("config")
    config_values = manifest.get("config") if isinstance(manifest, dict) else None
    if not isinstance(config_values, dict) or not isinstance(payload.get("model"), dict):
        raise ValueError("checkpoint is missing model config or state_dict")
    model = KACFModel(KACFConfig(**config_values))
    model.load_state_dict(payload["model"], strict=True)
    return payload, model.to(device)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--train-data", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("artifacts/kacf-controller.pt"))
    parser.add_argument("--steps", type=int, default=500)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--learning-rate", type=float, default=1e-3)
    parser.add_argument("--seed", type=int, default=23)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    args = parser.parse_args()

    if args.steps < 1 or args.batch_size < 1 or args.learning_rate <= 0:
        parser.error("--steps, --batch-size and --learning-rate must be positive")
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA requested but unavailable")
    device = (
        torch.device("cuda" if torch.cuda.is_available() else "cpu")
        if args.device == "auto" else torch.device(args.device)
    )
    random.seed(args.seed)
    torch.manual_seed(args.seed)

    payload, model = load_checkpoint(args.checkpoint, device)
    records = load_controller_records(
        args.train_data,
        vocab_size=model.config.vocab_size,
        max_seq_len=model.config.max_seq_len,
        max_depth=model.config.layers,
    )
    by_length: dict[int, list[dict]] = defaultdict(list)
    for record in records:
        by_length[len(record["input_ids"])].append(record)
    buckets = list(by_length.values())
    if not model.halting_heads:
        parser.error("a one-layer model has no continuation heads to train")

    # Freeze the language model. Only the tiny controller heads are updated.
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    trainable = []
    for head in model.halting_heads:
        for parameter in head.parameters():
            parameter.requires_grad_(True)
            trainable.append(parameter)
    optimizer = torch.optim.AdamW(trainable, lr=args.learning_rate)
    model.eval()

    losses: list[float] = []
    source_counts = Counter(record["label_source"] for record in records)
    for step in range(args.steps):
        bucket = random.choice(buckets)
        selected = random.choices(bucket, k=args.batch_size)
        input_ids = torch.tensor(
            [record["input_ids"] for record in selected], dtype=torch.long, device=device
        )
        depth_targets = torch.tensor(
            [record["depth_targets"] for record in selected],
            dtype=torch.long, device=device,
        )
        result = model(input_ids, depth_targets=depth_targets)
        loss = result["halting_loss"]
        if loss is None or not torch.isfinite(loss):
            raise RuntimeError(f"non-finite controller loss at step {step + 1}")
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(trainable, 1.0)
        optimizer.step()
        losses.append(float(loss.detach().cpu()))
        if (step + 1) % 50 == 0 or step == 0:
            print(f"step={step + 1} halting_loss={losses[-1]:.5f} device={device}")

    payload["model"] = model.cpu().state_dict()
    payload["controller_training"] = {
        "format": "kiln-kacf-controller-training-v1",
        "steps": args.steps,
        "seed": args.seed,
        "device": str(device),
        "final_loss": losses[-1],
        "records": len(records),
        "training_sample_ids": sorted(record["sample_id"] for record in records),
        "training_data_sha256": sha256_file(args.train_data),
        "label_sources": dict(source_counts),
        "trainable_parameter_count": sum(parameter.numel() for parameter in trainable),
        "base_model_frozen": True,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    torch.save(payload, args.output)
    print(json.dumps({
        "saved": str(args.output),
        "steps": args.steps,
        "final_loss": losses[-1],
        "records": len(records),
        "trainable_parameters": payload["controller_training"]["trainable_parameter_count"],
    }, sort_keys=True))


if __name__ == "__main__":
    main()
