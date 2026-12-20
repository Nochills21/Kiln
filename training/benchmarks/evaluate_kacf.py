"""Evaluate a frozen KACF checkpoint on an explicit held-out token JSONL set.

Each row: {"sample_id":"case-1","input_ids":[...],"target_ids":[...]}
Targets align with model output positions; use -100 to mask positions.
This evaluator never trains, changes weights, or creates a train/validation split.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
from collections import Counter
from pathlib import Path
from typing import Any

import torch
from torch.nn import functional as F

from training.kacf import KACFConfig, KACFModel
from training.kacf.controller import sha256_file


def load_evaluation_records(path: Path, *, vocab_size: int, max_seq_len: int) -> list[dict[str, Any]]:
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
            inputs, targets = item.get("input_ids"), item.get("target_ids")
            if not isinstance(sample_id, str) or not sample_id.strip():
                raise ValueError(f"line {line_number} requires sample_id")
            if sample_id in seen:
                raise ValueError(f"duplicate sample_id on line {line_number}: {sample_id}")
            if not isinstance(inputs, list) or not isinstance(targets, list):
                raise ValueError(f"line {line_number} requires input_ids and target_ids arrays")
            if not inputs or len(inputs) != len(targets) or len(inputs) > max_seq_len:
                raise ValueError(f"line {line_number} arrays must be equal, non-empty and within max_seq_len")
            if any(type(value) is not int or not 0 <= value < vocab_size for value in inputs):
                raise ValueError(f"line {line_number} contains invalid input token IDs")
            if any(type(value) is not int or (value != -100 and not 0 <= value < vocab_size) for value in targets):
                raise ValueError(f"line {line_number} contains invalid target token IDs")
            if not any(value != -100 for value in targets):
                raise ValueError(f"line {line_number} has no scored target tokens")
            seen.add(sample_id)
            records.append({"sample_id": sample_id, "input_ids": inputs, "target_ids": targets})
    if not records:
        raise ValueError("evaluation dataset contains no records")
    return records


def evaluate_checkpoint(checkpoint: Path, dataset: Path, *, device: torch.device) -> dict[str, Any]:
    payload = torch.load(checkpoint, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("format") != "kiln-kacf-state-dict-v1":
        raise ValueError("unsupported KACF checkpoint format")
    manifest = payload.get("config")
    values = manifest.get("config") if isinstance(manifest, dict) else None
    if not isinstance(values, dict) or not isinstance(payload.get("model"), dict):
        raise ValueError("checkpoint is missing model config or state_dict")
    config = KACFConfig(**values)
    model = KACFModel(config)
    model.load_state_dict(payload["model"], strict=True)
    model.to(device).eval()
    records = load_evaluation_records(dataset, vocab_size=config.vocab_size, max_seq_len=config.max_seq_len)

    total_nll = 0.0
    total_correct = 0
    total_tokens = 0
    per_sample_nll: list[float] = []
    expert_totals = [torch.zeros(config.experts, dtype=torch.long) for _ in range(config.layers)]
    sample_losses: list[dict[str, Any]] = []
    with torch.inference_mode():
        for record in records:
            inputs = torch.tensor([record["input_ids"]], dtype=torch.long, device=device)
            targets = torch.tensor(record["target_ids"], dtype=torch.long, device=device)
            output = model(inputs)
            logits = output["logits"][0].float()
            scored = targets != -100
            selected_logits, selected_targets = logits[scored], targets[scored]
            losses = F.cross_entropy(selected_logits, selected_targets, reduction="none")
            predictions = selected_logits.argmax(dim=-1)
            count = int(selected_targets.numel())
            nll = float(losses.sum().item())
            correct = int((predictions == selected_targets).sum().item())
            total_nll += nll
            total_correct += correct
            total_tokens += count
            per_sample_nll.append(nll / count)
            sample_losses.append({"sample_id": record["sample_id"], "tokens": count, "mean_nll": nll / count})
            for index, counts in enumerate(output["expert_counts"]):
                expert_totals[index] += counts.detach().to(device="cpu", dtype=torch.long)

    mean_nll = total_nll / total_tokens
    expert_report = []
    for index, counts in enumerate(expert_totals, start=1):
        assignments = int(counts.sum().item())
        probs = counts.double() / assignments if assignments else counts.double()
        positive = probs[probs > 0]
        entropy = float((-(positive * positive.log()).sum() / math.log(config.experts)).item()) if assignments and config.experts > 1 else (1.0 if assignments else 0.0)
        mean = assignments / config.experts
        expert_report.append({
            "layer": index,
            "assignments": assignments,
            "counts": counts.tolist(),
            "dead_experts": int((counts == 0).sum().item()),
            "normalized_entropy": entropy,
            "max_to_mean_load": float(counts.max().item() / mean) if mean else 0.0,
        })

    return {
        "format": "kiln-kacf-evaluation-v1",
        "checkpoint_sha256": sha256_file(checkpoint),
        "dataset_sha256": sha256_file(dataset),
        "device": str(device),
        "architecture": model.architecture_manifest(),
        "samples": len(records),
        "scored_tokens": total_tokens,
        "mean_nll": mean_nll,
        "perplexity": math.exp(mean_nll) if mean_nll < 80 else None,
        "token_accuracy": total_correct / total_tokens,
        "correct_tokens": total_correct,
        "sample_mean_nll_median": statistics.median(per_sample_nll),
        "router_utilization": expert_report,
        "sample_metrics": sample_losses,
        "interpretation": "Intrinsic next-token language-model metrics only; not coding-agent, reasoning, safety or task-quality evidence.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--dataset", type=Path, required=True, help="independent held-out JSONL token dataset")
    parser.add_argument("--report", type=Path, default=Path("artifacts/kacf-evaluation.json"))
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    args = parser.parse_args()
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA requested but unavailable")
    device = torch.device("cuda" if args.device == "auto" and torch.cuda.is_available() else
                          "cpu" if args.device == "auto" else args.device)
    report = evaluate_checkpoint(args.checkpoint, args.dataset, device=device)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: report[key] for key in (
        "checkpoint_sha256", "dataset_sha256", "samples", "scored_tokens",
        "mean_nll", "perplexity", "token_accuracy", "router_utilization",
    )}, indent=2))
    print(f"report_saved={args.report}")


if __name__ == "__main__":
    main()
