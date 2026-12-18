"""Kiln's first-party local model stack.

Modules:
- tokenizer: Kiln byte-level BPE tokenizer (own vocabulary).
- model: Kiln decoder-only transformer with adaptive depth and specialist routing.
- quant: weight-only int8 / int4 quantisation.
- residency: memory-aware on-disk weight residency.
- train: local CPU training loop.
- infer: KV-cached generation runtime.
- bench: RAM / latency / throughput / quality benchmarks.
"""

from .tokenizer import KilnTokenizer  # noqa: F401
from .model import KilnConfig, KilnModel, estimate_parameters  # noqa: F401
