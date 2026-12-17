"""Compare FP32, dynamic-INT8 and reference group-wise INT4 KACF on held-out text.

Dataset format: JSONL, one object with a non-empty "text" field per line.
Each mode is loaded from the same checkpoint and evaluated on identical samples.
Reports token NLL/accuracy and generation latency; never treats random-init
weights or token metrics as coding-agent quality evidence.
"""

from __future__ import annotations

import argparse
import gc
import json
import statistics
import time
from pathlib import Path
from typing import Any

import torch

from training.kacf.runtime import generate, load_runtime


def read_dataset(path: Path, limit: int) -> list[str]:
    texts: list[str] = []
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"invalid JSONL at line {line_number}: {error}") from error
            text = item.get("text") if isinstance(item, dict) else item
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"line {line_number} must contain non-empty text")
            texts.append(text)
            if len(texts) >= limit:
                break
    if not texts:
        raise ValueError("dataset contains no usable text samples")
    return texts


@torch.inference_mode()
def evaluate_lm(model: Any, tokenizer: Any, device: torch.device, texts: list[str], context: int) -> dict[str, Any]:
    loss_sum = 0.0
    correct = 0
    token_count = 0
    samples = 0
    for text in texts:
        token_ids = tokenizer.encode(text)
        if len(token_ids) < 2:
            continue
        token_ids = token_ids[:context]
        if len(token_ids) < 2:
            continue
        inputs = torch.tensor([token_ids[:-1]], dtype=torch.long, device=device)
        targets = torch.tensor(token_ids[1:], dtype=torch.long, device=device)
        logits = model(inputs)["logits"][0].float()
        losses = torch.nn.functional.cross_entropy(
            logits, targets, reduction="none"
        )
        loss_sum += float(losses.sum().item())
        correct += int((logits.argmax(dim=-1) == targets).sum().item())
        token_count += int(targets.numel())
        samples += 1
    if token_count == 0:
        raise ValueError("dataset produced no next-token prediction targets")
    return {
        "samples": samples,
        "prediction_tokens": token_count,
        "mean_token_nll": loss_sum / token_count,
        "next_token_accuracy": correct / token_count,
    }


def measure_generation(
    model: Any,
    tokenizer: Any,
    device: torch.device,
    prompts: list[str],
    *,
    max_new_tokens: int,
    warmup: int,
    iterations: int,
) -> dict[str, Any]:
    for prompt in prompts[:warmup]:
        generate(model, tokenizer, device, prompt=prompt, max_new_tokens=max_new_tokens)
    latencies: list[float] = []
    generated_tokens = 0
    kv_cache_bytes_samples: list[int] = []
    kv_cache_capacity_samples: list[int] = []
    for index in range(iterations):
        prompt = prompts[index % len(prompts)]
        start = time.perf_counter()
        result = generate(
            model, tokenizer, device,
            prompt=prompt,
            max_new_tokens=max_new_tokens,
            temperature=0,
        )
        latencies.append((time.perf_counter() - start) * 1000)
        generated_tokens += result["usage"]["completion_tokens"]
        kv_cache_bytes_samples.append(result["usage"]["kv_cache_bytes"])
        kv_cache_capacity_samples.append(result["usage"]["kv_cache_capacity"])
    median_ms = statistics.median(latencies)
    return {
        "iterations": iterations,
        "requested_new_tokens": max_new_tokens,
        "generated_tokens_total": generated_tokens,
        "median_kv_cache_bytes": statistics.median(kv_cache_bytes_samples),
        "median_kv_cache_capacity_tokens": statistics.median(kv_cache_capacity_samples),
        "median_generation_latency_ms": median_ms,
        "p90_generation_latency_ms": sorted(latencies)[min(
            len(latencies) - 1, int((len(latencies) - 1) * 0.9 + 0.5)
        )],
        "generated_tokens_per_second": (
            generated_tokens * 1000 / sum(latencies) if sum(latencies) else 0.0
        ),
    }


def compare_modes(
    checkpoint: Path,
    texts: list[str],
    *,
    threads: int,
    max_new_tokens: int,
    warmup: int,
    iterations: int,
    int4_tile_groups: int = 4,
    int4_backend: str = "pytorch",
) -> dict[str, Any]:
    if type(int4_tile_groups) is not int or not 1 <= int4_tile_groups <= 256:
        raise ValueError("int4_tile_groups must be an integer from 1 to 256")
    if int4_backend not in {"pytorch", "native"}:
        raise ValueError("int4_backend must be pytorch or native")
    reports = []
    checkpoint_hash: str | None = None
    prompts = texts[: min(4, len(texts))]
    for mode in ("none", "int8-dynamic", "int4-groupwise"):
        model, tokenizer, device, identity = load_runtime(
            checkpoint, device_name="cpu", threads=threads, quantization=mode,
            int4_tile_groups=int4_tile_groups,
            int4_backend=int4_backend if mode == "int4-groupwise" else "pytorch",
        )
        if checkpoint_hash is None:
            checkpoint_hash = identity["checkpoint_sha256"]
        elif checkpoint_hash != identity["checkpoint_sha256"]:
            raise RuntimeError("comparison modes did not load the same checkpoint")
        quality = evaluate_lm(
            model, tokenizer, device, texts,
            context=identity["max_seq_len"],
        )
        generation = measure_generation(
            model, tokenizer, device, prompts,
            max_new_tokens=max_new_tokens,
            warmup=warmup,
            iterations=iterations,
        )
        reports.append({
            "mode": mode,
            "model_weight_bytes": identity["model_weight_bytes"],
            "fp32_parameter_bytes_estimate": identity["fp32_parameter_bytes_estimate"],
            "quantized_linear_count": identity["quantized_linear_count"],
            "int4_max_temp_tile_weight_bytes": identity["int4_max_temp_tile_weight_bytes"],
            "int4_backend": identity["int4_backend"],
            "int4_kernel": identity["int4_kernel"],
            "quality": quality,
            "generation": generation,
        })
        del model, tokenizer
        gc.collect()
    fp32, int8, int4 = reports
    fp32_bytes = fp32["model_weight_bytes"]
    int8_bytes = int8["model_weight_bytes"]
    int4_bytes = int4["model_weight_bytes"]
    return {
        "benchmark": "KACF FP32 vs dynamic INT8 vs reference group-wise INT4 CPU comparison",
        "warning": "Token-level LM metrics are not coding-agent quality evidence.",
        "checkpoint_sha256": checkpoint_hash,
        "hardware": __import__("platform").platform(),
        "torch_version": torch.__version__,
        "threads": threads,
        "int4_tile_groups": int4_tile_groups,
        "int4_backend": int4_backend,
        "dataset_samples": len(texts),
        "modes": reports,
        "comparison": {
            "model_tensor_bytes_saved": fp32_bytes - int8_bytes,
            "model_tensor_bytes_reduction_fraction": (
                (fp32_bytes - int8_bytes) / fp32_bytes if fp32_bytes else 0.0
            ),
            "int4_model_tensor_bytes_saved": fp32_bytes - int4_bytes,
            "int4_model_tensor_bytes_reduction_fraction": ((fp32_bytes - int4_bytes) / fp32_bytes if fp32_bytes else 0.0),
            "mean_token_nll_delta_int4_minus_fp32": (int4["quality"]["mean_token_nll"] - fp32["quality"]["mean_token_nll"]),
            "next_token_accuracy_delta_int4_minus_fp32": (int4["quality"]["next_token_accuracy"] - fp32["quality"]["next_token_accuracy"]),
            "generation_tokens_per_second_ratio_int4_over_fp32": (int4["generation"]["generated_tokens_per_second"] / fp32["generation"]["generated_tokens_per_second"] if fp32["generation"]["generated_tokens_per_second"] else None),
            "mean_token_nll_delta_int8_minus_fp32": (
                int8["quality"]["mean_token_nll"] - fp32["quality"]["mean_token_nll"]
            ),
            "next_token_accuracy_delta_int8_minus_fp32": (
                int8["quality"]["next_token_accuracy"] - fp32["quality"]["next_token_accuracy"]
            ),
            "generation_tokens_per_second_ratio_int8_over_fp32": (
                int8["generation"]["generated_tokens_per_second"]
                / fp32["generation"]["generated_tokens_per_second"]
                if fp32["generation"]["generated_tokens_per_second"] else None
            ),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--max-samples", type=int, default=128)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--generation-tokens", type=int, default=16)
    parser.add_argument("--warmup", type=int, default=1)
    parser.add_argument("--iterations", type=int, default=5)
    parser.add_argument("--int4-tile-groups", type=int, default=4)
    parser.add_argument("--int4-backend", choices=("pytorch", "native"), default="pytorch")
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()
    if min(args.max_samples, args.threads, args.generation_tokens, args.iterations) < 1:
        parser.error("sample, thread, token and iteration counts must be positive")
    if not 1 <= args.int4_tile_groups <= 256:
        parser.error("--int4-tile-groups must be between 1 and 256")
    if args.warmup < 0:
        parser.error("--warmup must be non-negative")
    texts = read_dataset(args.dataset, args.max_samples)
    report = compare_modes(
        args.checkpoint,
        texts,
        threads=args.threads,
        max_new_tokens=args.generation_tokens,
        warmup=args.warmup,
        iterations=args.iterations,
        int4_tile_groups=args.int4_tile_groups,
        int4_backend=args.int4_backend,
    )
    rendered = json.dumps(report, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
