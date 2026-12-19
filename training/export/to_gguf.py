#!/usr/bin/env python3
"""Convert a trained Kiln model (Hugging Face folder) to one GGUF file.

    python training/export/to_gguf.py runs/sft-360m-001/final --out kiln-360m-q8_0.gguf

Uses llama.cpp's own converter (MIT) at a pinned commit, fetched sparsely, so
the file loads in the llama.cpp runtime the desktop app ships. q8_0 keeps
quality close to the original at about half the size of fp16 (a 360M model is
~0.4 GB). The tokenizer's chat template travels inside the GGUF.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
sys.path.insert(0, str(TRAINING / "kiln_cpt"))

from build_domain_corpus import fetch  # noqa: E402

LLAMA_CPP = "https://github.com/ggml-org/llama.cpp"
LLAMA_CPP_COMMIT = "0c93da0d76cbbb62489684e048407cfeff73bd31"
CONVERTER_FILES = ["/convert_hf_to_gguf.py", "/gguf-py/", "/conversion/", "/LICENSE"]  # ~4.5 MB of the repo


def converter_command(llama_root: Path, model_dir: Path, out: Path, outtype: str) -> list[str]:
    return [sys.executable, str(llama_root / "convert_hf_to_gguf.py"), str(model_dir), "--outtype", outtype, "--outfile", str(out)]


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("model_dir", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--outtype", default="q8_0", choices=["q8_0", "f16", "bf16", "f32"])
    p.add_argument("--cache", type=Path, default=TRAINING / "data" / "sources")
    args = p.parse_args(argv)
    if not (args.model_dir / "config.json").exists():
        print(f"error: {args.model_dir} is not a Hugging Face model folder", file=sys.stderr)
        return 1
    root = fetch(LLAMA_CPP, LLAMA_CPP_COMMIT, CONVERTER_FILES, args.cache, offline=False)
    if not (root / "LICENSE").read_text(encoding="utf-8").startswith("MIT License"):
        print("error: llama.cpp's licence changed; review before using its converter", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, [str(root / "gguf-py"), os.environ.get("PYTHONPATH")]))}
    done = subprocess.run(converter_command(root, args.model_dir, args.out, args.outtype), env=env)
    if done.returncode != 0:
        return done.returncode
    for name in ("ATTRIBUTION.md", "NOTICE"):
        src = args.model_dir / name
        if src.exists():
            (args.out.parent / f"{args.out.stem}.{name}").write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
    print(f"wrote {args.out} ({args.out.stat().st_size / 1e6:.0f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
