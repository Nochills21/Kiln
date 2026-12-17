"""Evaluate a fixed KACF checkpoint at every depth and export controller labels.

Input JSONL:
{"sample_id":"case-01","input_ids":[...],"target_ids":[...],"risk":[0.0,...]}

target_ids are the expected next-token IDs aligned with model output positions;
use -100 to mask positions without a target. The script never changes weights.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import time
from collections import Counter
from pathlib import Path
from typing import Any

import torch
from torch.nn import functional as F

from training.kacf import KACFConfig, KACFModel
from training.kacf.controller import sha256_file
from training.kacf.sweep import select_depth_targets, sweep_quality_metrics


def load_sweep_records(path: Path, *, vocab_size: int, max_seq_len: int) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"invalid JSON on line {line_number}: {error}") from error
            if not isinstance(item, dict):
                raise ValueError(f"line {line_number} must be an object")
            sample_id = item.get("sample_id")
            if not isinstance(sample_id, str) or not sample_id.strip():
                raise ValueError(f"line {line_number} requires sample_id")
            if sample_id in seen:
                raise ValueError(f"duplicate sample_id on line {line_number}: {sample_id}")
            seen.add(sample_id)
            input_ids = item.get("input_ids")
            target_ids = item.get("target_ids")
            if not isinstance(input_ids, list) or not isinstance(target_ids, list):
                raise ValueError(f"line {line_number} requires input_ids and target_ids arrays")
            if not input_ids or len(input_ids) != len(target_ids) or len(input_ids) > max_seq_len:
                raise ValueError(f"line {line_number} arrays must have equal length within max_seq_len")
            if any(type(value) is not int or not 0 <= value < vocab_size for value in input_ids):
                raise ValueError(f"line {line_number} contains invalid input token IDs")
            if any(
                type(value) is not int or (value != -100 and not 0 <= value < vocab_size)
                for value in target_ids
            ):
                raise ValueError(f"line {line_number} contains invalid target token IDs")
            risk = item.get("risk")
            if risk is not None and (
                not isinstance(risk, list)
                or len(risk) != len(input_ids)
                or any(
                    isinstance(value, bool)
                    or not isinstance(value, (int, float))
                    or not math.isfinite(float(value))
                    or not 0.0 <= float(value) <= 1.0
                    for value in risk
                )
            ):
                raise ValueError(f"line {line_number} risk must have one [0, 1] value per token")
            if not any(value != -100 for value in target_ids):
                raise ValueError(f"line {line_number} has no scored target tokens")
            records.append({
                "sample_id": sample_id,
                "input_ids": input_ids,
                "target_ids": target_ids,
                "risk": risk,
            })
    if not records:
        raise ValueError("depth sweep dataset contains no records")
    return records


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--report", type=Path, default=Path("artifacts/kacf-depth-sweep.json"))
    parser.add_argument("--labels-out", type=Path, default=Path("artifacts/kacf-controller-labels.jsonl"))
    parser.add_argument("--max-nll-delta", type=float, default=0.05)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    args = parser.parse_args()

    if args.max_nll_delta < 0:
        parser.error("--max-nll-delta must be non-negative")
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA requested but unavailable")
    device = (
        torch.device("cuda" if torch.cuda.is_available() else "cpu")
        if args.device == "auto" else torch.device(args.device)
    )

    payload = torch.load(args.checkpoint, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("format") != "kiln-kacf-state-dict-v1":
        parser.error("unsupported KACF checkpoint format")
    manifest = payload.get("config")
    config_values = manifest.get("config") if isinstance(manifest, dict) else None
    if not isinstance(config_values, dict) or not isinstance(payload.get("model"), dict):
        parser.error("checkpoint is missing model config or state_dict")
    config = KACFConfig(**config_values)
    model = KACFModel(config)
    model.load_state_dict(payload["model"], strict=True)
    model.to(device).eval()

    records = load_sweep_records(
        args.dataset, vocab_size=config.vocab_size, max_seq_len=config.max_seq_len
    )
    checkpoint_hash = sha256_file(args.checkpoint)
    dataset_hash = sha256_file(args.dataset)
    per_depth_losses: list[list[float]] = [[] for _ in range(config.layers)]
    per_depth_correct: list[list[int]] = [[] for _ in range(config.layers)]
    per_depth_latency: list[list[float]] = [[] for _ in range(config.layers)]
    labelled_records: list[dict[str, Any]] = []
    total_scored = 0
    total_label_counts: Counter[int] = Counter()

    with torch.inference_mode():
        for record in records:
            input_ids = torch.tensor([record["input_ids"]], dtype=torch.long, device=device)
            target_ids = torch.tensor(record["target_ids"], dtype=torch.long, device=device)
            losses_by_depth: list[torch.Tensor] = []
            predictions_by_depth: list[torch.Tensor] = []

            for depth in range(1, config.layers + 1):
                if device.type == "cuda":
                    torch.cuda.synchronize(device)
                started = time.perf_counter()
                logits = model(input_ids, depth=depth)["logits"][0].float()
                if device.type == "cuda":
                    torch.cuda.synchronize(device)
                per_depth_latency[depth - 1].append((time.perf_counter() - started) * 1000.0)

                scored = target_ids != -100
                selected_logits = logits[scored]
                selected_targets = target_ids[scored]
                token_losses = F.cross_entropy(
                    selected_logits, selected_targets, reduction="none"
                )
                token_predictions = selected_logits.argmax(dim=-1)
                full_losses = torch.zeros_like(target_ids, dtype=torch.float32)
                full_predictions = torch.full_like(target_ids, -100)
                full_losses[scored] = token_losses
                full_predictions[scored] = token_predictions
                losses_by_depth.append(full_losses.cpu())
                predictions_by_depth.append(full_predictions.cpu())

                per_depth_losses[depth - 1].extend(token_losses.cpu().tolist())
                per_depth_correct[depth - 1].extend(
                    (token_predictions == selected_targets).to(torch.int32).cpu().tolist()
                )

            stacked_losses = torch.stack(losses_by_depth)
            stacked_predictions = torch.stack(predictions_by_depth)
            targets_cpu = target_ids.cpu()
            depth_targets = select_depth_targets(
                stacked_losses,
                stacked_predictions,
                targets_cpu,
                max_nll_delta=args.max_nll_delta,
            )
            metrics = sweep_quality_metrics(stacked_losses, stacked_predictions, targets_cpu)
            total_scored += metrics[-1]["scored_tokens"]
            total_label_counts.update(depth_targets.tolist())

            labelled = {
                "format": "kiln-kacf-controller-data-v1",
                "sample_id": record["sample_id"],
                "input_ids": record["input_ids"],
                "depth_targets": depth_targets.tolist(),
                "label_source": "same_weight_quality_sweep_v1",
                "label_evidence": (
                    f"checkpoint_sha256={checkpoint_hash}; same-checkpoint depth sweep; "
                    f"earliest depth with correct gold-token prediction and NLL <= "
                    f"full-depth NLL + {args.max_nll_delta}"
                ),
            }
            if record["risk"] is not None:
                labelled["risk"] = record["risk"]
            labelled_records.append(labelled)

    depth_summary = []
    for depth in range(config.layers):
        losses = per_depth_losses[depth]
        correct = per_depth_correct[depth]
        latencies = sorted(per_depth_latency[depth])
        p90_index = min(int(0.9 * (len(latencies) - 1)), len(latencies) - 1)
        depth_summary.append({
            "depth": depth + 1,
            "mean_nll": statistics.mean(losses),
            "token_accuracy": sum(correct) / len(correct),
            "median_latency_ms": statistics.median(latencies),
            "p90_latency_ms": latencies[p90_index],
            "scored_tokens": len(losses),
        })

    labels_path = args.labels_out
    labels_path.parent.mkdir(parents=True, exist_ok=True)
    labels_tmp = labels_path.with_suffix(labels_path.suffix + ".tmp")
    with labels_tmp.open("w", encoding="utf-8") as handle:
        for item in labelled_records:
            handle.write(json.dumps(item, sort_keys=True) + "\n")
    labels_tmp.replace(labels_path)

    report = {
        "format": "kiln-kacf-depth-sweep-report-v1",
        "checkpoint_sha256": checkpoint_hash,
        "dataset_sha256": dataset_hash,
        "max_nll_delta": args.max_nll_delta,
        "records": len(records),
        "scored_tokens": total_scored,
        "device": str(device),
        "depth_results": depth_summary,
        "depth_label_counts": {str(depth): count for depth, count in sorted(total_label_counts.items())},
        "labels_out": str(labels_path),
        "labeling_rule": (
            "Choose the shallowest depth with a correct gold-token prediction and "
            "NLL no more than max_nll_delta above the same-checkpoint full-depth model. "
            "Full-depth mistakes and unscored positions receive maximum depth."
        ),
        "warning": (
            "This creates token-level language-model supervision, not proof of end-task "
            "equivalence for code edits, tool use, safety or multi-step reasoning."
        ),
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    report_tmp = args.report.with_suffix(args.report.suffix + ".tmp")
    report_tmp.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    report_tmp.replace(args.report)
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    main()
