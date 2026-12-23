#!/usr/bin/env python3
"""Merge a Kaggle-trained Kiln adapter and export quantised GGUF tiers locally.

Plan / dry-run works without torch, peft, transformers or llama.cpp tools:

  python -m training.kaggle.merge_and_export_local --tier main-14b \\
      --adapter training/adapt/outputs/runs/kiln-dpo --dry-run

Real runs (outputs go outside the repository, default
~/.kiln/models/gguf/kiln-v0.0.4/<tier>):

  # Main 14B, low RAM (~12 GB): adapter -> GGUF LoRA -> merge into pinned base GGUFs
  python -m training.kaggle.merge_and_export_local --tier main-14b \\
      --adapter training/adapt/outputs/runs/kiln-dpo --method gguf-lora

  # Main 14B high-RAM path (~60 GB RAM): HF merge + convert + quantise
  python -m training.kaggle.merge_and_export_local --tier main-14b \\
      --adapter training/adapt/outputs/runs/kiln-dpo --method hf-merge

  # Low-RAM tiers: train with the same notebook using TIER=small-1.7b or
  # minimal-0.6b, then merge + export here (fits this laptop's RAM)
  python -m training.kaggle.merge_and_export_local --tier small-1.7b \\
      --adapter training/adapt/outputs/runs/kiln-small-1.7b-dpo
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from training.kaggle.kiln_kaggle_common import (
    DEFAULT_TIERS,
    ROOT,
    adapter_files_ok,
    get_tier,
    sha256_file,
)

QUANTS = ("Q4_K_M", "Q5_K_M", "Q6_K")
METHODS = ("gguf-lora", "hf-merge")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _llama_dirs(llama_dir: str | None) -> list[Path]:
    dirs: list[Path] = []
    if llama_dir:
        dirs.append(Path(llama_dir))
    if os.environ.get("KILN_LLAMA_CPP_DIR"):
        dirs.append(Path(os.environ["KILN_LLAMA_CPP_DIR"]))
    dirs.append(Path.home() / ".kiln" / "tools" / "llama")
    return dirs


def find_binary(name: str, llama_dir: str | None = None) -> str | None:
    names = [name] + ([f"{name}.exe"] if os.name == "nt" else [])
    for directory in _llama_dirs(llama_dir):
        for candidate_name in names:
            candidate = directory / candidate_name
            if candidate.is_file():
                return str(candidate)
    for candidate_name in names:
        found = shutil.which(candidate_name)
        if found:
            return found
    return None


def find_script(name: str, llama_dir: str | None = None) -> str | None:
    for directory in _llama_dirs(llama_dir):
        candidate = directory / name
        if candidate.is_file():
            return str(candidate)
    return None


def missing_python_stack() -> list[str]:
    needed = {"torch": "torch", "peft": "peft", "transformers": "transformers", "safetensors": "safetensors"}
    return [label for label, module in needed.items() if importlib.util.find_spec(module) is None]


def base_gguf_map(tier_key: str, repo_root: Path) -> dict[str, dict[str, Any]]:
    """Return quant -> pinned base GGUF details from model/manifest.json."""
    if tier_key != "main-14b":
        return {}
    manifest = json.loads((repo_root / "model" / "manifest.json").read_text(encoding="utf-8"))
    gguf = manifest["inference"]["gguf"]
    mapping: dict[str, dict[str, Any]] = {
        gguf["quantization"]: {"file": gguf["file"], "sha256": gguf["sha256"], "size": gguf["size"]}
    }
    for variant in manifest["inference"].get("variants", []):
        mapping[variant["quantization"]] = {
            "file": variant["file"],
            "sha256": variant["sha256"],
            "size": variant["size"],
        }
    return mapping


def _method_plan(
    tier_key: str,
    tier: dict[str, Any],
    method: str,
    adapter_dir: Path,
    output_dir: Path,
    quant_list: list[str],
    gguf_dir: Path,
    llama_dir: str | None,
    repo_root: Path,
    model_name: str,
) -> dict[str, Any]:
    base = tier["base"]
    blockers: list[str] = []
    notes: list[str] = []
    adapter_problems = adapter_files_ok(adapter_dir)
    blockers.extend(f"adapter: {problem}" for problem in adapter_problems)
    quants: list[dict[str, Any]] = []
    commands: dict[str, Any] = {}
    tools: dict[str, str | None] = {}
    merged_dir: Path | None = None
    peak_ram = tier.get("localExport", {}).get("peakRamGb", {}).get(method)

    if method == "gguf-lora":
        if tier_key != "main-14b":
            blockers.append("gguf-lora is only defined for the main-14b tier (pinned base GGUF variants)")
        convert_lora = find_script("convert_lora_to_gguf.py", llama_dir)
        export_lora = find_binary("llama-export-lora", llama_dir)
        quantize = find_binary("llama-quantize", llama_dir)
        tools = {"convertLora": convert_lora, "exportLora": export_lora, "quantize": quantize}
        if not convert_lora:
            blockers.append("llama.cpp convert_lora_to_gguf.py not found (set --llama-cpp-dir to a llama.cpp checkout)")
        if not export_lora:
            blockers.append("llama-export-lora binary not found (official release zips omit it; build tools/export-lora from a llama.cpp checkout or set --llama-cpp-dir)")
        if not quantize:
            blockers.append("llama-quantize binary not found (install llama.cpp or set --llama-cpp-dir)")
        lora_gguf = output_dir / f"{model_name}-lora.gguf"
        merged_f16 = output_dir / f"{model_name}-merged-F16.gguf"
        base_map = base_gguf_map(tier_key, repo_root)
        chosen_base: Path | None = None
        for quant in quant_list:
            entry = base_map.get(quant)
            if entry and (gguf_dir / entry["file"]).is_file():
                chosen_base = gguf_dir / entry["file"]
                break
        if chosen_base is None:
            wanted = ", ".join(f"{q} {gguf_dir / base_map[q]['file']}" for q in quant_list if q in base_map)
            blockers.append(f"base GGUF missing: need one pinned base GGUF (prefer Q4_K_M) in {gguf_dir}: {wanted}")
        for quant in quant_list:
            entry = base_map.get(quant)
            if not entry:
                blockers.append(f"no pinned base GGUF for {quant} in model/manifest.json")
            quants.append(
                {
                    "quantization": quant,
                    "baseGguf": str(chosen_base) if chosen_base else None,
                    "output": str(output_dir / f"{model_name}-{quant}.gguf"),
                }
            )
        if convert_lora:
            commands["convertLora"] = [
                sys.executable, convert_lora, str(adapter_dir),
                "--outfile", str(lora_gguf), "--outtype", "f16",
                "--base-model-id", base["id"],
            ]
        commands["exportLora"] = [
            export_lora or "llama-export-lora", "-m", str(chosen_base or (gguf_dir / "BASE.gguf")),
            "-o", str(merged_f16), "--lora", str(lora_gguf),
        ]
        commands["quantize"] = [
            [quantize or "llama-quantize", "--allow-requantize", str(merged_f16), str(output_dir / f"{model_name}-{q}.gguf"), q]
            for q in quant_list
        ]
        notes = [
            "Step 1: convert_lora_to_gguf.py turns the HF adapter into an F16 GGUF LoRA.",
            "Step 2: llama-export-lora merges it into ONE pinned base GGUF (Q4_K_M when present). The tool dequantises the base tensor, adds the LoRA delta and writes an F16 GGUF, so the merged file is larger (~28 GB for 14B). Tensors not touched by the LoRA (token embeddings, output) are copied from the base in their quantised type (q4_K / q6_K), so the merged file is mostly F16, not fully F16.",
            "Step 3: llama-quantize creates Q4_K_M, Q5_K_M and Q6_K from the merged file. --allow-requantize lets Q5_K_M and Q6_K requantise the already-quantised base token embeddings and output tensor; this costs a little extra quality against a true F16 base.",
            "Low RAM (~12 GB for 14B) and about 60 GB free disk for merged-F16 plus the three quantised outputs. Converting the adapter reads the base config/tokenizer from Hugging Face (internet needed).",
            "Merging into the quantised Q4_K_M base and requantising costs a little accuracy against starting from an F16 base; compare with the frozen suites before approval.",
            "Official llama.cpp Windows and Linux release zips omit llama-export-lora; build tools/export-lora from source into a user folder or set --llama-cpp-dir.",
        ]
    else:
        convert_hf = find_script("convert_hf_to_gguf.py", llama_dir)
        quantize = find_binary("llama-quantize", llama_dir)
        tools = {"convertHf": convert_hf, "quantize": quantize}
        stack = missing_python_stack()
        if not convert_hf:
            blockers.append("llama.cpp convert_hf_to_gguf.py not found (set --llama-cpp-dir to a llama.cpp checkout)")
        if not quantize:
            blockers.append("llama-quantize binary not found (install llama.cpp or set --llama-cpp-dir)")
        for module in stack:
            blockers.append(f"python package missing: {module}")
        if tier_key == "main-14b":
            merged_dir = output_dir / "merged"
            gguf_out = output_dir / "gguf"
            f16 = gguf_out / f"{model_name}-F16.gguf"
            commands = {
                "merge": [sys.executable, "-m", "training.adapt.merge_adapter", "--adapter", str(adapter_dir), "--output", str(merged_dir)],
                "export": [sys.executable, "-m", "training.adapt.export_gguf", "--merged", str(merged_dir), "--output", str(gguf_out), "--quants", ",".join(quant_list)],
            }
            notes = [
                "Uses the repository's merge_adapter.py and export_gguf.py with full provenance.",
                "Peak RAM is about 60 GB for a 14B bf16 merge (base ~30 GB + merged copy ~30 GB) plus ~45 GB free disk. This laptop has 29.7 GB RAM, so use a 64 GB machine or the gguf-lora path.",
            ]
        else:
            merged_dir = output_dir / "merged"
            gguf_out = output_dir / "gguf"
            f16 = gguf_out / f"{model_name}-F16.gguf"
            commands = {
                "self": [sys.executable, "-m", "training.kaggle.merge_and_export_local", "--tier", tier_key, "--adapter", str(adapter_dir), "--output-dir", str(output_dir), "--method", "hf-merge", "--quants", ",".join(quant_list)],
                "convert": [sys.executable, convert_hf or "convert_hf_to_gguf.py", str(merged_dir), "--outtype", "f16", "--outfile", str(f16)],
                "quantize": [[quantize or "llama-quantize", str(f16), str(output_dir / "gguf" / f"{model_name}-{q}.gguf"), q] for q in quant_list],
            }
            notes = [
                "A 14B adapter cannot be applied to this tier: the notebook trains a separate adapter on this pinned Qwen3 base with the same data.",
                "Loads the base safetensors in bfloat16 on CPU, merges the PEFT adapter, converts to GGUF F16 and quantises with llama-quantize.",
                f"Estimated peak RAM: {peak_ram} GB.",
            ]
        for quant in quant_list:
            quants.append(
                {
                    "quantization": quant,
                    "baseGguf": None,
                    "output": str((output_dir / "gguf" if tier_key == "main-14b" else output_dir / "gguf") / f"{model_name}-{quant}.gguf"),
                }
            )
        if tier_key != "main-14b":
            quants = [
                {"quantization": q, "baseGguf": None, "output": str(output_dir / "gguf" / f"{model_name}-{q}.gguf")}
                for q in quant_list
            ]
    return {
        "method": method,
        "adapterDir": str(adapter_dir),
        "adapterPresent": not adapter_problems,
        "adapterProblems": adapter_problems,
        "outputDir": str(output_dir),
        "mergedDir": str(merged_dir) if merged_dir else None,
        "quants": quants,
        "tools": tools,
        "pythonStackMissing": missing_python_stack() if method == "hf-merge" else [],
        "commands": commands,
        "blockers": blockers,
        "notes": notes,
        "peakRamGb": peak_ram,
        "ready": not blockers,
    }


def build_plan(
    tier_key: str,
    adapter_dir: Path | str | None = None,
    output_dir: Path | str | None = None,
    quants: list[str] | None = None,
    method: str = "auto",
    tiers_path: Path | str = DEFAULT_TIERS,
    gguf_dir: Path | str | None = None,
    llama_dir: str | None = None,
    repo_root: Path | str = ROOT,
    model_name: str | None = None,
) -> dict[str, Any]:
    root = Path(repo_root)
    tier = get_tier(tier_key, tiers_path)
    base = tier["base"]
    quant_list = [q.upper() for q in (quants or tier.get("quantizations") or QUANTS)]
    unknown = [q for q in quant_list if q not in QUANTS]
    if unknown:
        raise SystemExit(f"unsupported quantisation: {', '.join(unknown)}")
    adapter_path = Path(adapter_dir) if adapter_dir else root / tier["adapterDir"]
    out = Path(output_dir) if output_dir else Path.home() / ".kiln" / "models" / "gguf" / "kiln-v0.0.4" / tier_key
    out = out.resolve()
    if root.resolve() == out or root.resolve() in out.parents:
        raise SystemExit("output directory must stay outside the repository (weights never enter Git)")
    name = model_name or tier.get("modelName") or f"kiln-{tier_key}-v0.0.4"
    gguf_root = Path(gguf_dir) if gguf_dir else Path.home() / ".kiln" / "models" / "gguf"

    preferred = method if method != "auto" else tier.get("localExport", {}).get("preferredMethod", "hf-merge")
    if preferred not in METHODS:
        raise SystemExit(f"unknown method: {preferred} (supported: auto, {', '.join(METHODS)})")
    chosen = _method_plan(tier_key, tier, preferred, adapter_path, out, quant_list, gguf_root, llama_dir, root, name)
    alternatives = {}
    for other in METHODS:
        if other == preferred:
            continue
        if tier_key != "main-14b" and other == "gguf-lora":
            continue
        alt = _method_plan(tier_key, tier, other, adapter_path, out, quant_list, gguf_root, llama_dir, root, name)
        alternatives[other] = {"ready": alt["ready"], "blockers": alt["blockers"], "peakRamGb": alt["peakRamGb"]}

    return {
        "schema": "kiln.kaggle-export-plan.v1",
        "createdAt": _now(),
        "tier": tier_key,
        "label": tier["label"],
        "modelName": name,
        "base": base,
        "baseMatchesManifest": bool(base.get("manifestPinned")),
        "adapterDir": str(adapter_path),
        "outputDir": str(out),
        "quantizations": quant_list,
        "selectedMethod": preferred,
        "plan": chosen,
        "alternativeMethods": alternatives,
        "blockers": chosen["blockers"],
        "ready": chosen["ready"],
        "gitPolicy": "Outputs stay outside Git. Never commit adapters, merged checkpoints or GGUF files.",
        "evaluationPolicy": "Every exported tier is a candidate until both frozen suites pass the measured gate with no regression.",
    }


def _write_provenance(plan: dict[str, Any], artifacts: list[dict[str, Any]], adapter: Path, extra: dict[str, Any] | None = None) -> Path:
    out = Path(plan["outputDir"])
    record = {
        "schema": "kiln.export-provenance.v1",
        "kilnModel": plan["modelName"],
        "tier": plan["tier"],
        "base": plan["base"]["id"],
        "baseRevision": plan["base"]["revision"],
        "baseLicence": plan["base"]["license"],
        "method": plan["selectedMethod"],
        "adapter": {"path": str(adapter), "files": []},
        "artifacts": artifacts,
        "createdAt": _now(),
        "evaluated": False,
        "note": "Generated by training/kaggle/merge_and_export_local.py. Not a release until evaluated and approved.",
    }
    for name in ("adapter_config.json", "adapter_model.safetensors"):
        candidate = adapter / name
        if candidate.is_file():
            record["adapter"]["files"].append({"name": name, "sha256": sha256_file(candidate), "size": candidate.stat().st_size})
    if extra:
        record.update(extra)
    path = out / "provenance.json"
    path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return path


def _run(command: list[str], env: dict[str, str] | None = None) -> None:
    print("+", " ".join(command))
    subprocess.run(command, check=True, env=env)


def run_plan(plan: dict[str, Any], llama_dir: str | None = None) -> int:
    if not plan["ready"]:
        print("export is not ready:", file=sys.stderr)
        for blocker in plan["blockers"]:
            print(f"  - {blocker}", file=sys.stderr)
        return 1
    method = plan["plan"]
    out = Path(plan["outputDir"])
    out.mkdir(parents=True, exist_ok=True)
    adapter = Path(plan["adapterDir"])
    artifacts: list[dict[str, Any]] = []
    if plan["selectedMethod"] == "gguf-lora":
        env = os.environ.copy()
        _run(method["commands"]["convertLora"], env)
        lora_gguf = Path(method["commands"]["convertLora"][method["commands"]["convertLora"].index("--outfile") + 1])
        _run(method["commands"]["exportLora"], env)
        merged_f16 = Path(method["commands"]["exportLora"][method["commands"]["exportLora"].index("-o") + 1])
        for command, quant in zip(method["commands"]["quantize"], method["quants"]):
            _run(command, env)
            output = Path(quant["output"])
            artifacts.append({"quantization": quant["quantization"], "file": output.name, "size": output.stat().st_size, "sha256": sha256_file(output), "baseGguf": quant["baseGguf"]})
        _write_provenance(plan, artifacts, adapter, {
            "loraGguf": {"file": lora_gguf.name, "sha256": sha256_file(lora_gguf), "size": lora_gguf.stat().st_size},
            "mergedF16": {"file": merged_f16.name, "sha256": sha256_file(merged_f16), "size": merged_f16.stat().st_size},
        })
    elif plan["tier"] == "main-14b":
        env = os.environ.copy()
        if llama_dir:
            env["KILN_LLAMA_CPP_DIR"] = llama_dir
        _run(method["commands"]["merge"], env)
        _run(method["commands"]["export"], env)
        export_dir = Path(method["commands"]["export"][method["commands"]["export"].index("--output") + 1])
        export_provenance = export_dir / "export-provenance.json"
        extra = {}
        if export_provenance.is_file():
            data = json.loads(export_provenance.read_text(encoding="utf-8"))
            artifacts = data.get("artifacts", [])
            extra = {"exportProvenance": str(export_provenance)}
        _write_provenance(plan, artifacts, adapter, extra)
    else:
        import torch
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer

        base = plan["base"]
        merged_dir = Path(method["mergedDir"])
        merged_dir.mkdir(parents=True, exist_ok=True)
        gguf_out = Path(method["commands"]["convert"][method["commands"]["convert"].index("--outfile") + 1]).parent
        gguf_out.mkdir(parents=True, exist_ok=True)
        tokenizer = AutoTokenizer.from_pretrained(base["id"], revision=base["revision"], use_fast=True)
        model = AutoModelForCausalLM.from_pretrained(
            base["id"],
            revision=base["revision"],
            torch_dtype=torch.bfloat16,
            device_map="cpu",
            low_cpu_mem_usage=True,
            use_safetensors=True,
            trust_remote_code=False,
        )
        merged = PeftModel.from_pretrained(model, str(adapter)).merge_and_unload()
        merged.save_pretrained(merged_dir, safe_serialization=True)
        tokenizer.save_pretrained(merged_dir)
        del model, merged
        _run(method["commands"]["convert"])
        for command, quant in zip(method["commands"]["quantize"], method["quants"]):
            _run(command)
            output = Path(quant["output"])
            artifacts.append({"quantization": quant["quantization"], "file": output.name, "size": output.stat().st_size, "sha256": sha256_file(output)})
        _write_provenance(plan, artifacts, adapter)
    print(json.dumps({"tier": plan["tier"], "method": plan["selectedMethod"], "outputDir": str(out), "artifacts": len(artifacts)}, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Merge a Kaggle-trained Kiln adapter and export GGUF tiers locally")
    parser.add_argument("--tier", default="main-14b")
    parser.add_argument("--adapter", help="adapter directory (default: the tier's adapterDir)")
    parser.add_argument("--output-dir", help="output directory outside the repo")
    parser.add_argument("--quants", default="Q4_K_M,Q5_K_M,Q6_K")
    parser.add_argument("--method", default="auto", choices=("auto",) + METHODS)
    parser.add_argument("--tiers", default=str(DEFAULT_TIERS))
    parser.add_argument("--gguf-dir", help="directory with pinned base GGUFs (default ~/.kiln/models/gguf)")
    parser.add_argument("--llama-cpp-dir", help="llama.cpp checkout/binary directory")
    parser.add_argument("--model-name", help="output model name prefix")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    quants = [part.strip() for part in args.quants.split(",") if part.strip()]
    plan = build_plan(
        args.tier,
        adapter_dir=args.adapter,
        output_dir=args.output_dir,
        quants=quants,
        method=args.method,
        tiers_path=args.tiers,
        gguf_dir=args.gguf_dir,
        llama_dir=args.llama_cpp_dir,
        model_name=args.model_name,
    )
    if args.dry_run:
        print(json.dumps(plan, indent=2))
        return 0
    return run_plan(plan, llama_dir=args.llama_cpp_dir)


if __name__ == "__main__":
    raise SystemExit(main())
