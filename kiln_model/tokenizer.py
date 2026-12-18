"""Kiln byte-level BPE tokenizer.

A self-contained tokenizer: 256 raw-byte tokens, special tokens, then learned
BPE merges. It trains on local text, saves to JSON, and round-trips any UTF-8
string losslessly.
"""
from __future__ import annotations

import functools
import json
import re
from collections import Counter
from pathlib import Path

SPECIAL_TOKENS = ["<|endoftext|>", "<|pad|>", "<|user|>", "<|assistant|>"]

_PRETOKENIZE = re.compile(
    r"'s|'t|'re|'ve|'m|'ll|'d| ?[A-Za-z]+| ?[0-9]+| ?[^\sA-Za-z0-9]+|\s+(?!\S)|\s+"
)


class KilnTokenizer:
    """Byte-level BPE tokenizer with special tokens."""

    def __init__(self, merges, token_bytes, specials=None):
        self.specials = list(SPECIAL_TOKENS if specials is None else specials)
        self._special_to_id = {
            s: 256 + i for i, s in enumerate(self.specials)
        }
        self._base = 256 + len(self.specials)
        self.merges = [tuple(m) for m in merges]
        self.token_bytes = [bytes.fromhex(h) for h in token_bytes]
        self._ranks = {pair: i for i, pair in enumerate(self.merges)}
        self._rank_to_id = [self._base + i for i in range(len(self.merges))]
        if len(self.token_bytes) != self.vocab_size:
            raise ValueError("token_bytes length does not match vocab size")

    # ------------------------------------------------------------------ sizes
    @property
    def vocab_size(self) -> int:
        return self._base + len(self.merges)

    @property
    def eos_id(self) -> int:
        return self._special_to_id["<|endoftext|>"]

    @property
    def pad_id(self) -> int:
        return self._special_to_id["<|pad|>"]

    # ---------------------------------------------------------------- training
    @classmethod
    def train(cls, texts, vocab_size=512, max_words=8000, specials=None,
              min_pair_count=2):
        """Train a byte-level BPE tokenizer on local texts."""
        specials = list(SPECIAL_TOKENS if specials is None else specials)
        n_special = len(specials)
        n_merges = max(0, vocab_size - 256 - n_special)

        counts: Counter = Counter()
        for text in texts:
            for word in _PRETOKENIZE.findall(text):
                counts[word] += 1

        words = [
            [list(w.encode("utf-8")), c]
            for w, c in counts.most_common(max_words)
        ]
        token_bytes = [bytes([i]) for i in range(256)]
        token_bytes += [s.encode("utf-8") for s in specials]

        merges = []
        next_id = 256 + n_special
        for _ in range(n_merges):
            pair_counts: Counter = Counter()
            for ids, c in words:
                for i in range(len(ids) - 1):
                    pair_counts[(ids[i], ids[i + 1])] += c
            if not pair_counts:
                break
            best, best_count = pair_counts.most_common(1)[0]
            if best_count < min_pair_count:
                break
            merges.append(best)
            token_bytes.append(token_bytes[best[0]] + token_bytes[best[1]])
            for w in words:
                ids = w[0]
                out = []
                i = 0
                n = len(ids)
                while i < n:
                    if i < n - 1 and ids[i] == best[0] and ids[i + 1] == best[1]:
                        out.append(next_id)
                        i += 2
                    else:
                        out.append(ids[i])
                        i += 1
                w[0] = out
            next_id += 1

        return cls(
            merges,
            [b.hex() for b in token_bytes],
            specials=specials,
        )

    @classmethod
    def train_from_corpus(cls, corpus_path, out_path, vocab_size=512,
                          max_items=None, max_words=8000):
        """Train on a Kiln corpus JSON (list of {prompt, answer})."""
        data = json.loads(Path(corpus_path).read_text(encoding="utf-8"))
        if max_items is not None:
            data = data[:max_items]
        texts = []
        for item in data:
            if isinstance(item, dict):
                texts.append(str(item.get("prompt", "")))
                texts.append(str(item.get("answer", "")))
            else:
                texts.append(str(item))
        tok = cls.train(texts, vocab_size=vocab_size, max_words=max_words)
        tok.save(out_path)
        return tok

    # ---------------------------------------------------------------- encoding
    def _encode_word(self, data: bytes) -> list[int]:
        self._word_cache = getattr(self, "_word_cache", {})
        cached = self._word_cache.get(data)
        if cached is not None:
            return list(cached)
        ids = list(data)
        while len(ids) >= 2:
            best_rank = None
            best_pos = None
            for i in range(len(ids) - 1):
                r = self._ranks.get((ids[i], ids[i + 1]))
                if r is not None and (best_rank is None or r < best_rank):
                    best_rank = r
                    best_pos = i
            if best_rank is None:
                break
            ids[best_pos:best_pos + 2] = [self._rank_to_id[best_rank]]
        if len(self._word_cache) < 200000:
            self._word_cache[data] = tuple(ids)
        return ids

    def encode(self, text: str, add_eos: bool = False) -> list[int]:
        ids: list[int] = []
        if self.specials:
            pattern = "(" + "|".join(re.escape(s) for s in self.specials) + ")"
            parts = re.split(pattern, text)
        else:
            parts = [text]
        for part in parts:
            if not part:
                continue
            special = self._special_to_id.get(part)
            if special is not None:
                ids.append(special)
                continue
            for word in _PRETOKENIZE.findall(part):
                ids.extend(self._encode_word(word.encode("utf-8")))
        if add_eos:
            ids.append(self.eos_id)
        return ids

    def decode(self, ids) -> str:
        chunks = []
        for i in ids:
            i = int(i)
            if 0 <= i < len(self.token_bytes):
                chunks.append(self.token_bytes[i])
        raw = b"".join(chunks)
        return raw.decode("utf-8", errors="replace")

    # ------------------------------------------------------------------ saving
    def save(self, path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "format": "kiln-bpe-v1",
            "specials": self.specials,
            "merges": [list(m) for m in self.merges],
            "token_bytes": [b.hex() for b in self.token_bytes],
        }
        path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    @classmethod
    def load(cls, path) -> "KilnTokenizer":
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        if payload.get("format") != "kiln-bpe-v1":
            raise ValueError("not a kiln-bpe-v1 tokenizer file")
        return cls(
            payload["merges"],
            payload["token_bytes"],
            specials=payload.get("specials"),
        )

    def stats(self) -> dict:
        return {
            "format": "kiln-bpe-v1",
            "vocab_size": self.vocab_size,
            "base_bytes": 256,
            "special_tokens": len(self.specials),
            "merges": len(self.merges),
        }
