"""Convert a merged Kiln checkpoint to GGUF and quantise it with llama.cpp.

Dry-run validates the export plan against model/manifest.json. Real export
requires llama.cpp on PATH or KILN_LLAMA_CPP_DIR pointing at a llama.cpp checkout
with convert_hf_to_gguf.py, llama-quantize and enough disk space (~45 GB peak).

Usage:
  python -m training.adapt.export_gguf --merged runs/kiln-merged --output runs/kiln-gguf --dry-run
  python -m training.adapt.export_gguf --merged runs/kiln-merged --output runs/kiln-gguf --quants Q4_K_M,Q5_K_M
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG = ROOT / "training" / "adapt" / "configs" / "qwen3-14b-lora.json"
QUANTS = ("Q4_K_M", "Q5_K_M", "Q6_K")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _merged_present(merged_dir: Path) -> bool:
    return bool(merged_dir) and (merged_dir / "config.json").is_file() and any(
        (merged_dir / name).is_file() for name in ("model.safetensors", "model.safetensors.index.json")
    )


def _tool(name: str, env_dir: str | None = None) -> str | None:
    if env_dir:
        candidate = Path(env_dir) / name
        if candidate.is_file():
            return str(candidate)
    return shutil.which(name)


def load_export_plan(
    config_path: Path,
    merged_dir: Path,
    output_dir: Path,
    quants: list[str] | tuple[str, ...] | None = None,
) -> dict[str, Any]:
    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
    base = manifest["base"]
    if config["base"]["id"] != base["id"] or config["base"]["revision"] != base["revision"]:
        raise SystemExit("training config base does not match the pinned model/manifest.json checkpoint")
    selected = [str(q).upper() for q in (quants or QUANTS)]
    unknown = [q for q in selected if q not in QUANTS]
    if unknown:
        raise SystemExit(f"unsupported quantisation: {', '.join(unknown)} (supported: {', '.join(QUANTS)})")
    if len(set(selected)) != len(selected):
        raise SystemExit("duplicate quantisation requested")
    merged_dir = Path(merged_dir)
    output_dir = Path(output_dir)
    kiln_model = config.get("kilnModel", manifest.get("kilnModel", "kiln-v0.0.2"))
    llama_dir = os.environ.get("KILN_LLAMA_CPP_DIR", "").strip() or None
    convert = _tool("convert_hf_to_gguf.py", llama_dir)
    quantize = _tool("llama-quantize", llama_dir)
    present = _merged_present(merged_dir)
    f16_name = f"{kiln_model}-F16.gguf"
    return {
        "schema": "kiln.adapt.export-plan.v1",
        "kilnModel": kiln_model,
        "base": base["id"],
        "revision": base["revision"],
        "baseLicence": base["license"],
        "mergedDir": str(merged_dir),
        "mergedPresent": present,
        "outputDir": str(output_dir),
        "f16": str(output_dir / f16_name),
        "quants": [
            {
                "quantization": quant,
                "file": f"{kiln_model}-{quant}.gguf",
                "output": str(output_dir / f"{kiln_model}-{quant}.gguf"),
            }
            for quant in selected
        ],
        "tools": {"convert": convert, "quantize": quantize},
        "commands": {
            "convert": ["python", "convert_hf_to_gguf.py", str(merged_dir), "--outtype", "f16", "--outfile", str(output_dir / f16_name)],
            "quantize": [
                ["llama-quantize", str(output_dir / f16_name), str(output_dir / f"{kiln_model}-{quant}.gguf"), quant]
                for quant in selected
            ],
        },
        "ready": bool(present and convert and quantize),
        "blockers": [
            item
            for item in [
                None if present else f"merged checkpoint not found in {merged_dir}",
                None if convert else "llama.cpp convert_hf_to_gguf.py not found (install llama.cpp or set KILN_LLAMA_CPP_DIR)",
                None if quantize else "llama-quantize not found (install llama.cpp or set KILN_LLAMA_CPP_DIR)",
            ]
            if item
        ],
        "notes": [
            "Weights stay outside Git. Store GGUF outputs under the Kiln model directory, not in the repository.",
            "Run eval/run-baseline.mjs against the merged checkpoint and every quantised variant before registering a Kiln release.",
        ],
    }


def run(plan: dict[str, Any]) -> dict[str, Any]:
    if not plan["ready"]:
        raise SystemExit("export is not ready: " + "; ".join(plan["blockers"] or ["missing inputs"]))
    output_dir = Path(plan["outputDir"])
    output_dir.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    llama_dir = env.get("KILN_LLAMA_CPP_DIR", "").strip()
    convert_script = (
        str(Path(llama_dir) / "convert_hf_to_gguf.py")
        if llama_dir and (Path(llama_dir) / "convert_hf_to_gguf.py").is_file()
        else plan["tools"]["convert"]
    )
    subprocess.run(
        ["python", convert_script, plan["mergedDir"], "--outtype", "f16", "--outfile", plan["f16"]],
        check=True,
    )
    artifacts = []
    for entry in plan["quants"]:
        subprocess.run(
            [plan["tools"]["quantize"], plan["f16"], entry["output"], entry["quantization"]],
            check=True,
        )
        artifacts.append(
            {
                "quantization": entry["quantization"],
                "file": Path(entry["output"]).name,
                "size": Path(entry["output"]).stat().st_size,
                "sha256": _sha256(Path(entry["output"])),
            }
        )
    record = {
        "schema": "kiln.gguf-export-provenance.v1",
        "kilnModel": plan["kilnModel"],
        "base": plan["base"],
        "baseRevision": plan["revision"],
        "f16": plan["f16"],
        "artifacts": artifacts,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "evaluated": False,
        "note": "Generated by training/adapt/export_gguf.py. Not a release until evaluated and approved.",
    }
    (output_dir / "export-provenance.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(record, indent=2))
    return record


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export and quantise a merged Kiln checkpoint to GGUF")
    parser.add_argument("--config", default=str(DEFAULT_CONFIG))
    parser.add_argument("--merged", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--quants", default=",".join(QUANTS))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    quants = [part.strip() for part in args.quants.split(",") if part.strip()]
    plan = load_export_plan(Path(args.config), Path(args.merged), Path(args.output), quants)
    if args.dry_run:
        print(json.dumps(plan, indent=2))
        return 0
    run(plan)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
