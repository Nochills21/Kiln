"""Trainable first-party byte-pair tokenizer for KACF experiments.

The base alphabet is UTF-8 bytes. BPE merges are learned only from the supplied
local corpus; no pretrained vocabulary or remote tokenizer is downloaded.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Iterable


FORMAT = "kiln-kacf-bpe-tokenizer-v1"
BASE_VOCAB_SIZE = 256


class BytePairTokenizer:
    def __init__(self, vocab: list[bytes], merges: list[tuple[int, int]]) -> None:
        if len(vocab) != BASE_VOCAB_SIZE + len(merges):
            raise ValueError("vocabulary size must equal base bytes plus merge count")
        if any(not isinstance(token, bytes) or not token for token in vocab):
            raise ValueError("vocabulary entries must be non-empty byte strings")
        if vocab[:BASE_VOCAB_SIZE] != [bytes([i]) for i in range(BASE_VOCAB_SIZE)]:
            raise ValueError("base vocabulary must be the canonical byte alphabet")
        if len(set(vocab)) != len(vocab):
            raise ValueError("token byte strings must be unique")
        for index, (left, right) in enumerate(merges):
            expected_id = BASE_VOCAB_SIZE + index
            if left < 0 or right < 0 or left >= expected_id or right >= expected_id:
                raise ValueError("merge references a token that does not exist yet")
            if vocab[expected_id] != vocab[left] + vocab[right]:
                raise ValueError("merge vocabulary entry does not match its pair")
        self.vocab = vocab
        self.merges = merges
        self.bos_id = len(vocab)
        self.eos_id = len(vocab) + 1
        self.pad_id = len(vocab) + 2
        self.vocab_size = len(vocab) + 3
        self._merge_ranks = {pair: rank for rank, pair in enumerate(merges)}

    @classmethod
    def train(
        cls,
        texts: Iterable[str],
        *,
        vocab_size: int = 2048,
        min_frequency: int = 2,
    ) -> "BytePairTokenizer":
        if type(vocab_size) is not int or vocab_size < BASE_VOCAB_SIZE + 3:
            raise ValueError("vocab_size must be at least 259")
        if type(min_frequency) is not int or min_frequency < 2:
            raise ValueError("min_frequency must be an integer >= 2")

        sequences: list[list[int]] = []
        for text in texts:
            if not isinstance(text, str):
                raise TypeError("all training texts must be strings")
            if text:
                sequences.append(list(text.encode("utf-8")))
        if not sequences:
            raise ValueError("cannot train a tokenizer on an empty corpus")

        vocab = [bytes([i]) for i in range(BASE_VOCAB_SIZE)]
        merges: list[tuple[int, int]] = []
        max_merges = vocab_size - BASE_VOCAB_SIZE - 3

        for _ in range(max_merges):
            counts: Counter[tuple[int, int]] = Counter()
            for sequence in sequences:
                counts.update(zip(sequence, sequence[1:]))
            if not counts:
                break
            best_pair, frequency = min(
                counts.items(), key=lambda item: (-item[1], item[0])
            )
            if frequency < min_frequency:
                break

            left, right = best_pair
            merged_id = len(vocab)
            vocab.append(vocab[left] + vocab[right])
            merges.append(best_pair)

            for index, sequence in enumerate(sequences):
                if len(sequence) < 2:
                    continue
                merged: list[int] = []
                cursor = 0
                while cursor < len(sequence):
                    if (
                        cursor + 1 < len(sequence)
                        and sequence[cursor] == left
                        and sequence[cursor + 1] == right
                    ):
                        merged.append(merged_id)
                        cursor += 2
                    else:
                        merged.append(sequence[cursor])
                        cursor += 1
                sequences[index] = merged

        return cls(vocab, merges)

    def encode(
        self, text: str, *, add_bos: bool = False, add_eos: bool = False
    ) -> list[int]:
        if not isinstance(text, str):
            raise TypeError("text must be a string")
        ids = list(text.encode("utf-8"))
        for left, right in self.merges:
            if len(ids) < 2:
                break
            merged_id = BASE_VOCAB_SIZE + self._merge_ranks[(left, right)]
            merged: list[int] = []
            cursor = 0
            while cursor < len(ids):
                if (
                    cursor + 1 < len(ids)
                    and ids[cursor] == left
                    and ids[cursor + 1] == right
                ):
                    merged.append(merged_id)
                    cursor += 2
                else:
                    merged.append(ids[cursor])
                    cursor += 1
            ids = merged
        if add_bos:
            ids.insert(0, self.bos_id)
        if add_eos:
            ids.append(self.eos_id)
        return ids

    def decode(self, ids: list[int], *, skip_special: bool = True) -> str:
        data = bytearray()
        for token_id in ids:
            if type(token_id) is not int or not 0 <= token_id < self.vocab_size:
                raise ValueError("token ID is outside the tokenizer vocabulary")
            if token_id < len(self.vocab):
                data.extend(self.vocab[token_id])
            elif not skip_special:
                raise ValueError("special tokens cannot be decoded as UTF-8 bytes")
        return data.decode("utf-8", errors="replace")

    def to_dict(self) -> dict:
        return {
            "format": FORMAT,
            "vocab_hex": [token.hex() for token in self.vocab],
            "merges": [list(pair) for pair in self.merges],
        }

    @classmethod
    def from_dict(cls, payload: dict) -> "BytePairTokenizer":
        if not isinstance(payload, dict) or payload.get("format") != FORMAT:
            raise ValueError("unsupported BPE tokenizer format")
        try:
            vocab = [bytes.fromhex(value) for value in payload["vocab_hex"]]
            merges = [tuple(pair) for pair in payload["merges"]]
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError("malformed BPE tokenizer artifact") from error
        if any(len(pair) != 2 or any(type(value) is not int for value in pair) for pair in merges):
            raise ValueError("each merge must contain two integer token IDs")
        return cls(vocab, merges)

    @classmethod
    def load(cls, path: Path) -> "BytePairTokenizer":
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise ValueError(f"cannot load tokenizer artifact: {error}") from error
        return cls.from_dict(payload)

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(path.suffix + ".tmp")
        temporary.write_text(
            json.dumps(self.to_dict(), separators=(",", ":"), sort_keys=True) + "\n",
            encoding="utf-8",
        )
        temporary.replace(path)

    def manifest(self) -> dict[str, int | str]:
        return {
            "name": "KilnBytePairTokenizer",
            "version": "1.0.0",
            "kind": "utf8-byte-bpe",
            "vocab_size": self.vocab_size,
            "base_vocab_size": BASE_VOCAB_SIZE,
            "merge_count": len(self.merges),
            "bos_id": self.bos_id,
            "eos_id": self.eos_id,
            "pad_id": self.pad_id,
        }
