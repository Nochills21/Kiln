"""Benchmarks for Kiln models: RAM, latency, throughput and quality.

Measures:
- weight memory (fp32 vs int8 vs int4)
- validation cross-entropy / perplexity / token accuracy (adaptive on/off)
- generation latency (p50/p95), tokens/s and mean layers used
- memory-aware residency: peak resident bytes under a fixed RAM budget

CLI:
  python -m kiln_model.bench --checkpoint kiln_model/artifacts/checkpoint.pt \
      --out kiln_model/artifacts/bench.json
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import shutil
import statistics
import tempfile
import time
from pathlib import Path

import torch

from .model import estimate_active_parameters, estimate_parameters
from .quant import model_weight_bytes, model_weight_mb, quantize_model
from .residency import ResidentWeightStore
from .tokenizer import KilnTokenizer
from .train import evaluate, load_checkpoint, prepare_data


def rss_mb() -> float:
    """Current process resident set size in MB."""
    try:
        import psutil  # type: ignore

        return psutil.Process().memory_info().rss / 1e6
    except Exception:
        pass
    if os.name == "nt":
        try:
            import ctypes
            from ctypes import wintypes

            class PMC(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD),
                    ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            pmc = PMC()
            pmc.cb = ctypes.sizeof(PMC)
            kernel32 = ctypes.windll.kernel32
            psapi = ctypes.windll.psapi
            kernel32.GetCurrentProcess.restype = wintypes.HANDLE
            psapi.GetProcessMemoryInfo.argtypes = [
                wintypes.HANDLE, ctypes.POINTER(PMC), wintypes.DWORD
            ]
            psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
            handle = kernel32.GetCurrentProcess()
            ok = psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb)
            if ok:
                return pmc.WorkingSetSize / 1e6
        except Exception:
            pass
    try:
        import resource  # type: ignore

        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0
    except Exception:
        return float("nan")


def _clean_quality(ev: dict) -> dict:
    return {
        "loss": round(ev["loss"], 4),
        "perplexity": round(ev["perplexity"], 2),
        "token_accuracy": round(ev["token_accuracy"], 4),
        "tokens": ev["tokens"],
        "mean_layers_used": round(ev["mean_layers_used"], 3),
    }


def timed_generate(model, input_ids, max_new_tokens, use_adaptive, repeats=3,
                   seed=1234, top_k=40, temperature=0.8):
    times = []
    stats = None
    for r in range(repeats):
        gen = torch.Generator().manual_seed(seed + r)
        t0 = time.perf_counter()
        _, stats = model.generate(
            input_ids, max_new_tokens=max_new_tokens, temperature=temperature,
            top_k=top_k, use_adaptive=use_adaptive, generator=gen,
            return_stats=True,
        )
        times.append((time.perf_counter() - t0) * 1000.0)
    ordered = sorted(times)
    p50 = statistics.median(ordered)
    p95 = ordered[min(len(ordered) - 1, math.ceil(0.95 * len(ordered)) - 1)]
    return {
        "runs_ms": [round(t, 2) for t in times],
        "p50_ms": round(p50, 2),
        "p95_ms": round(p95, 2),
        "tokens_per_s": round(max_new_tokens / max(p50 / 1000.0, 1e-9), 1),
        "max_new_tokens": max_new_tokens,
        "mean_layers_used": round(stats["mean_layers_used"], 3),
        "depth_fraction": round(stats["depth_fraction"], 3),
    }


def run_benchmarks(checkpoint, tokenizer_path, out_path, repeats=3,
                   max_new_tokens=24, corpus_path="model/corpus.json",
                   prompt="Explain how a heat pump heats a house, in plain English."):
    torch.manual_seed(0)
    model, cfg, meta = load_checkpoint(checkpoint)
    tokenizer = KilnTokenizer.load(tokenizer_path)
    model.eval()

    seq_len = int(meta.get("seq_len", 64))
    max_items = int(meta.get("max_items", 1200))
    seed = int(meta.get("seed", 7))
    data = prepare_data(corpus_path, tokenizer, seq_len=seq_len,
                        max_items=max_items, seed=seed)
    val_x, val_y = data["val_x"], data["val_y"]

    ids = tokenizer.encode(prompt)
    max_new = max(1, min(max_new_tokens, cfg.max_seq_len - len(ids) - 1))
    input_ids = torch.tensor([ids], dtype=torch.long)

    result = {
        "checkpoint": str(checkpoint),
        "step": int(meta.get("step", 0)),
        "config": cfg.to_dict(),
        "parameters": model.num_parameters(),
        "estimated_parameters": estimate_parameters(cfg),
        "active_parameters_per_token": estimate_active_parameters(cfg),
        "weight_mb_fp32": round(model_weight_mb(model), 3),
        "rss_mb_after_load": round(rss_mb(), 1),
        "val_windows": int(val_x.shape[0]),
        "val_tokens": int(val_x.numel()),
    }

    q_off = evaluate(model, val_x, val_y, use_adaptive=False)
    q_on = evaluate(model, val_x, val_y, use_adaptive=True)
    result["quality"] = {
        "fp32_adaptive_off": _clean_quality(q_off),
        "fp32_adaptive_on": _clean_quality(q_on),
    }
    with torch.no_grad():
        model.generate(
            torch.tensor([ids[:4]], dtype=torch.long), max_new_tokens=2,
            temperature=1.0, generator=torch.Generator().manual_seed(0),
            use_adaptive=False,
        )
    # Adaptive-depth threshold sweep (the gate is trained; the threshold is a
    # runtime knob).
    sweep = []
    original_threshold = cfg.exit_threshold
    for threshold in (0.85, 0.5, 0.25):
        model.cfg.exit_threshold = threshold
        ev = evaluate(model, val_x, val_y, use_adaptive=True)
        sweep.append({
            "threshold": threshold,
            "loss": round(ev["loss"], 4),
            "perplexity": round(ev["perplexity"], 2),
            "token_accuracy": round(ev["token_accuracy"], 4),
            "mean_layers_used": round(ev["mean_layers_used"], 3),
            "depth_fraction": round(ev["mean_layers_used"] / cfg.n_layers, 3),
        })
    model.cfg.exit_threshold = original_threshold
    result["adaptive_threshold_sweep"] = sweep

    with torch.no_grad():
        model.generate(
            torch.tensor([ids[:4]], dtype=torch.long), max_new_tokens=2,
            temperature=1.0, generator=torch.Generator().manual_seed(0),
            use_adaptive=False,
        )
    result["generation_fp32"] = {
        "adaptive_off": timed_generate(model, input_ids, max_new, False, repeats),
        "adaptive_on": timed_generate(model, input_ids, max_new, True, repeats),
    }
    # Record the post-run process RSS after the first decode work.

    with torch.no_grad():
        base_logits, _, _ = model(val_x[:2], use_adaptive=False)

    for mode in ("int8", "int4"):
        qmodel = copy.deepcopy(model)
        replaced = quantize_model(qmodel, mode=mode, group_size=32)
        qmodel.eval()
        with torch.no_grad():
            qlogits, _, _ = qmodel(val_x[:2], use_adaptive=False)
        diff = (qlogits - base_logits).abs()
        qev = evaluate(qmodel, val_x, val_y, use_adaptive=False)
        result[f"quant_{mode}"] = {
            "replaced_linears": replaced,
            "weight_mb": round(model_weight_mb(qmodel), 3),
            "compression_vs_fp32": round(
                model_weight_bytes(model) / max(1, model_weight_bytes(qmodel)), 2
            ),
            "logit_max_abs_diff": round(float(diff.max().item()), 5),
            "logit_mean_abs_diff": round(float(diff.mean().item()), 6),
            "quality": _clean_quality(qev),
            "generation": timed_generate(qmodel, input_ids, max_new, False,
                                         repeats=max(2, repeats - 1)),
        }

    # ---- memory-aware residency -------------------------------------------
    # Use a private temporary directory: never delete anything next to a
    # caller-supplied --out path.
    res_root = tempfile.mkdtemp(prefix="kiln_residency_")
    res_dir = Path(res_root) / "store"
    state = model.state_dict()
    names = list(state.keys())
    total_bytes = model_weight_bytes(model)
    largest = max(t.numel() * t.element_size() for t in state.values())
    budget = max(largest, total_bytes // 5)
    store = ResidentWeightStore(res_dir, budget_bytes=budget)
    store.save_state_dict(state)
    peak = 0
    for _pass in range(2):
        for name in names:
            _ = store.get(name)
            peak = max(peak, store.resident_bytes)
    snap = store.stats_snapshot()
    shutil.rmtree(res_root, ignore_errors=True)
    snap["budget_mb"] = round(store.budget / 1e6, 3)
    snap["peak_resident_mb"] = round(snap["peak_resident_bytes"] / 1e6, 3)
    snap["resident_mb_end"] = round(snap["resident_bytes"] / 1e6, 3)
    snap["total_weight_mb"] = round(snap["total_weight_bytes"] / 1e6, 3)
    snap["budget_respected"] = bool(peak <= store.budget)
    snap["largest_tensor_bytes"] = int(largest)
    result["residency"] = snap
    result["rss_mb_end"] = round(rss_mb(), 1)

    fp32_gen = result["generation_fp32"]
    q8 = result["quant_int8"]
    q4 = result["quant_int4"]
    result["summary"] = {
        "fp32_weight_mb": result["weight_mb_fp32"],
        "int8_weight_mb": q8["weight_mb"],
        "int4_weight_mb": q4["weight_mb"],
        "int8_compression": q8["compression_vs_fp32"],
        "int4_compression": q4["compression_vs_fp32"],
        "fp32_adaptive_off_p50_ms": fp32_gen["adaptive_off"]["p50_ms"],
        "fp32_adaptive_on_p50_ms": fp32_gen["adaptive_on"]["p50_ms"],
        "adaptive_depth_fraction": fp32_gen["adaptive_on"]["depth_fraction"],
        "residency_budget_respected": snap["budget_respected"],
        "residency_peak_mb": snap["peak_resident_mb"],
    }

    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def main(argv=None):
    ap = argparse.ArgumentParser(description="Kiln model benchmarks")
    ap.add_argument("--checkpoint", default="kiln_model/artifacts/checkpoint.pt")
    ap.add_argument("--tokenizer", default="kiln_model/artifacts/tokenizer.json")
    ap.add_argument("--out", default="kiln_model/artifacts/bench.json")
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--max-new-tokens", type=int, default=24)
    ap.add_argument("--corpus", default="model/corpus.json")
    args = ap.parse_args(argv)
    result = run_benchmarks(
        args.checkpoint, args.tokenizer, args.out,
        repeats=args.repeats, max_new_tokens=args.max_new_tokens,
        corpus_path=args.corpus,
    )
    print(json.dumps(result["summary"], indent=2))


if __name__ == "__main__":
    main()
