"""Fit held-out temperature scaling and a false-stop-constrained threshold."""

from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path

import torch

from training.kacf import KACFConfig, KACFModel
from training.kacf.controller import (
    continuation_targets,
    fit_controller_calibration,
    load_controller_records,
    save_calibration,
    sha256_file,
)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--calibration-data", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("artifacts/kacf-controller-calibration.json"))
    parser.add_argument("--min-samples", type=int, default=100)
    parser.add_argument("--max-false-stop-rate", type=float, default=0.01)
    parser.add_argument("--high-risk-threshold", type=float, default=0.30)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    args = parser.parse_args()

    if args.min_samples < 1:
        parser.error("--min-samples must be positive")
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA requested but unavailable")
    device = (
        torch.device("cuda" if torch.cuda.is_available() else "cpu")
        if args.device == "auto" else torch.device(args.device)
    )

    payload = torch.load(args.checkpoint, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("format") != "kiln-kacf-state-dict-v1":
        parser.error("unsupported KACF checkpoint format")
    training = payload.get("controller_training")
    if (
        not isinstance(training, dict)
        or training.get("format") != "kiln-kacf-controller-training-v1"
        or int(training.get("steps", 0)) < 1
    ):
        parser.error("checkpoint has no completed controller-only training run")

    calibration_data_sha = sha256_file(args.calibration_data)
    training_data_sha = training.get("training_data_sha256")
    if training_data_sha and calibration_data_sha == training_data_sha:
        parser.error("calibration data must be separate from controller training data")

    manifest = payload.get("config")
    config_values = manifest.get("config") if isinstance(manifest, dict) else None
    if not isinstance(config_values, dict) or not isinstance(payload.get("model"), dict):
        parser.error("checkpoint is missing model config or state_dict")
    config = KACFConfig(**config_values)
    if config.layers < 2:
        parser.error("a one-layer model has no continuation controller to calibrate")
    model = KACFModel(config)
    model.load_state_dict(payload["model"], strict=True)
    model.to(device).eval()

    records = load_controller_records(
        args.calibration_data,
        vocab_size=config.vocab_size,
        max_seq_len=config.max_seq_len,
        max_depth=config.layers,
    )
    training_ids = set(training.get("training_sample_ids", []))
    overlap = training_ids.intersection(record["sample_id"] for record in records)
    if overlap:
        parser.error(
            f"calibration data overlaps controller training IDs ({len(overlap)} shared samples)"
        )
    all_logits: list[torch.Tensor] = []
    all_targets: list[torch.Tensor] = []
    label_sources = Counter(record["label_source"] for record in records)
    with torch.no_grad():
        for record in records:
            input_ids = torch.tensor(
                [record["input_ids"]], dtype=torch.long, device=device
            )
            depth_targets = torch.tensor(
                [record["depth_targets"]], dtype=torch.long, device=device
            )
            output = model(input_ids)
            targets = continuation_targets(depth_targets, config.layers)
            all_logits.append(output["halting_logits"].reshape(-1, config.layers - 1).cpu())
            all_targets.append(targets.reshape(-1, config.layers - 1).cpu())

    logits = torch.cat(all_logits, dim=0)
    targets = torch.cat(all_targets, dim=0)
    artifact = fit_controller_calibration(
        logits,
        targets,
        max_false_stop_rate=args.max_false_stop_rate,
        min_samples=args.min_samples,
        high_risk_threshold=args.high_risk_threshold,
    )
    artifact.update({
        "checkpoint_sha256": sha256_file(args.checkpoint),
        "calibration_data_sha256": calibration_data_sha,
        "training_data_sha256": training_data_sha,
        "label_sources": dict(label_sources),
    })
    save_calibration(args.output, artifact)
    print(json.dumps({
        "saved": str(args.output),
        "ready_for_inference": artifact["ready_for_inference"],
        "sample_count": artifact["sample_count"],
        "continue_threshold": artifact["continue_threshold"],
        "observed_false_stop_rate": artifact["observed_false_stop_rate"],
        "observed_stop_rate": artifact["observed_stop_rate"],
        "metrics_before": artifact["metrics_before"],
        "metrics_after": artifact["metrics_after"],
    }, sort_keys=True))
    if not artifact["ready_for_inference"]:
        raise SystemExit("calibration artifact saved for inspection but is not ready for inference")


if __name__ == "__main__":
    main()
