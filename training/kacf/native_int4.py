"""Lazy loader for Kiln's optional native CPU INT4 extension.

The extension is compiled locally on first use and cached by PyTorch outside
the repository. It is opt-in; the portable PyTorch implementation remains the
default and requires no compiler toolchain.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import shutil

from torch.utils.cpp_extension import load, is_ninja_available


@lru_cache(maxsize=1)
def load_native_int4():
    """Compile and load the first-party CPU kernel with runtime AVX-512F/AVX2 dispatch once per process."""
    if not is_ninja_available():
        raise RuntimeError(
            "native INT4 requires Ninja; install it with 'python -m pip install ninja'"
        )
    compiler = shutil.which("c++") or shutil.which("g++") or shutil.which("clang++")
    if compiler is None:
        raise RuntimeError(
            "native INT4 requires a C++20 compiler (g++, clang++ or c++)"
        )
    source = Path(__file__).resolve().parent / "native" / "int4_cpu.cpp"
    if not source.is_file():
        raise FileNotFoundError(f"native INT4 source is missing: {source}")
    return load(
        name="kiln_kacf_int4_cpu",
        sources=[str(source)],
        extra_cflags=["-O3", "-std=c++20"],
        with_cuda=False,
        verbose=False,
    )
