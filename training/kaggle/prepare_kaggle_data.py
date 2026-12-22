#!/usr/bin/env python3
"""Build the Kaggle dataset folder for v0.0.4 training.

The folder contains only text files, JSON/JSONL data, the training scripts and
the evaluation suites. No weights, adapters or GGUFs are copied.

Usage:
  python training/kaggle/prepare_kaggle_data.py --kaggle-user <username>
  kaggle datasets create -p training/kaggle/dist/kiln-v004-data
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from training.kaggle.kiln_kaggle_common import ROOT, sha256_file, write_data_index

DEFAULT_OUT = ROOT / "training" / "kaggle" / "dist" / "kiln-v004-data"

COPY_DIRECTORIES = {
    "training/adapt/data/identity",
    "training/adapt/outputs/identity",
}
COPY_FILES = [
    "training/adapt/__init__.py",
    "training/adapt/gates.py",
    "training/adapt/prepare_sft.py",
    "training/adapt/prepare_dpo.py",
    "training/adapt/train_sft.py",
    "training/adapt/train_dpo.py",
    "training/adapt/merge_adapter.py",
    "training/adapt/export_gguf.py",
    "training/adapt/checkpoints.py",
    "training/adapt/configs/qwen3-14b-lora.json",
    "training/adapt/manifests/datasets.json",
    "training/kaggle/__init__.py",
    "training/kaggle/kiln_kaggle_common.py",
    "training/kaggle/tiers.json",
    "training/kaggle/kiln_sft_dpo.ipynb",
    "training/kaggle/README.md",
    "training/kaggle/KAGGLE_SETUP.md",
    "training/kaggle/merge_and_export_local.py",
    "model/manifest.json",
    "model/LICENSE",
    "model/NOTICE",
    "model/QWEN_MODEL_CARD.md",
    "eval/baseline-suite.json",
    "eval/identity-suite.json",
    "eval/baseline-results/base-qwen3-14b.json",
    "eval/identity-results/base-qwen3-14b.json",
    "docs/BASELINE_FINDINGS.md",
]
FORBIDDEN_SUFFIXES = {".gguf", ".safetensors", ".bin", ".pt", ".pth", ".pkl", ".pickle", ".ckpt"}


def build_dataset(repo_root: Path | str = ROOT, out_dir: Path | str = DEFAULT_OUT, kaggle_user: str = "YOUR_KAGGLE_USERNAME") -> dict:
    root = Path(repo_root)
    out = Path(out_dir)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)
    copied: list[str] = []
    for rel in COPY_FILES:
        src = root / rel
        if not src.is_file():
            raise SystemExit(f"required file missing: {rel}")
        dest = out / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dest)
        copied.append(rel)
    for rel in sorted(COPY_DIRECTORIES):
        src_dir = root / rel
        if not src_dir.is_dir():
            raise SystemExit(f"required directory missing: {rel}")
        for src in sorted(p for p in src_dir.iterdir() if p.is_file()):
            dest = out / rel / src.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            copied.append((Path(rel) / src.name).as_posix())
    bad = [rel for rel in copied if Path(rel).suffix.lower() in FORBIDDEN_SUFFIXES]
    if bad:
        raise SystemExit(f"refusing to package weight-like files: {', '.join(bad)}")
    metadata = {
        "title": "Kiln v0.0.4 training data",
        "id": f"{kaggle_user}/kiln-v004-data",
        "licenses": [{"name": "other"}],
        "description": "Kiln v0.0.4 training inputs: gated identity SFT/DPO data, pinned base manifest, eval suites and Kaggle helpers. No model weights.",
    }
    (out / "dataset-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    index = write_data_index(out)
    total = sum(entry["size"] for entry in index["files"])
    zip_path = out.with_suffix(".zip")
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(p for p in out.rglob("*") if p.is_file()):
            archive.write(file, file.relative_to(out).as_posix())
    return {
        "out": str(out),
        "files": len(copied),
        "indexed": len(index["files"]),
        "bytes": total,
        "zip": str(zip_path),
        "zipBytes": zip_path.stat().st_size,
        "zipSha256": sha256_file(zip_path),
        "metadata": metadata,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Build the Kaggle dataset folder for Kiln v0.0.4")
    parser.add_argument("--repo-root", default=str(ROOT))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--kaggle-user", default="YOUR_KAGGLE_USERNAME")
    args = parser.parse_args()
    summary = build_dataset(args.repo_root, args.out, args.kaggle_user)
    print(json.dumps({k: v for k, v in summary.items() if k not in ("metadata", "zipSha256")}, indent=2))
    print(f"dataset metadata id: {summary['metadata']['id']}")
    print(f"upload this single zip file: {summary['zip']}")
    print(f"  sha256 {summary['zipSha256']}")
    print("next steps for the owner: training/kaggle/KAGGLE_SETUP.md")
    print("or with the Kaggle CLI, after --kaggle-user is set: ")
    print(f"  kaggle datasets create -p {summary['out']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
