"""Deterministic byte-level tokenizer for first-party KACF experiments.

IDs 0-255 are UTF-8 bytes. Special IDs are stable and reserved above that
range. This is intentionally a bootstrap tokenizer, not a claim of optimal
language-model token efficiency.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ByteTokenizer:
    vocab_size: int = 260
    pad_id: int = 256
    bos_id: int = 257
    eos_id: int = 258
    unk_id: int = 259

    def encode(self, text: str, *, add_bos: bool = False, add_eos: bool = False) -> list[int]:
        if not isinstance(text, str):
            raise TypeError("text must be a string")
        ids = list(text.encode("utf-8"))
        if add_bos:
            ids.insert(0, self.bos_id)
        if add_eos:
            ids.append(self.eos_id)
        return ids

    def decode(self, ids: list[int], *, skip_special: bool = True) -> str:
        data = bytearray()
        for token_id in ids:
            if not isinstance(token_id, int) or not 0 <= token_id < self.vocab_size:
                raise ValueError("token ID is outside the tokenizer vocabulary")
            if token_id < 256:
                data.append(token_id)
            elif not skip_special:
                raise ValueError("special tokens cannot be decoded as UTF-8 bytes")
        return data.decode("utf-8", errors="replace")

    def manifest(self) -> dict[str, int | str]:
        return {
            "name": "KilnByteTokenizer",
            "version": "0.1.0",
            "kind": "utf8-byte",
            "vocab_size": self.vocab_size,
            "pad_id": self.pad_id,
            "bos_id": self.bos_id,
            "eos_id": self.eos_id,
            "unk_id": self.unk_id,
        }
