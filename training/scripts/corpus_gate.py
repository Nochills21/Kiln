"""Keeps unreviewed Kiln corpus pairs out of training.

Owner decision (2026-12-17): the 20,120-pair retrieval corpus is set aside, not
deleted. Every pair is tagged in ``model/corpus-verification.json`` (written by
``scripts/tag-corpus.mjs``) and only a pair with status ``verified`` and a
review record may train a Kiln model.

The gate works in two directions:

* ``verified_corpus_messages`` yields the reviewed pairs, for a dataset source
  of ``type: kiln_corpus``.
* ``CorpusGate.blocks`` recognises an unreviewed corpus pair wherever it shows
  up, for example copied into a teacher or open JSONL file, by its exact or
  case/whitespace-normalised text.

The hashes must match ``scripts/tag-corpus.mjs``. Change both together.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MANIFEST = REPO_ROOT / "model" / "corpus-verification.json"
DEFAULT_CORPUS = REPO_ROOT / "model" / "corpus.json"

INDEX, HASH, NORM_HASH, ORIGIN, MODEL, STATUS = range(6)


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:32]


def normalize_text(text: Any) -> str:
    return " ".join(str(text if text is not None else "").lower().split())


def pair_hash(prompt: Any, answer: Any) -> str:
    return _digest(f"{prompt if prompt is not None else ''}\u0000{answer if answer is not None else ''}")


# Short answers ("Yes.", "Use flexbox.") are too generic to match on alone.
MIN_ANSWER_CHARS = 40


def answer_hash(answer: Any) -> str:
    return _digest(normalize_text(answer))


def norm_pair_hash(prompt: Any, answer: Any) -> str:
    return _digest(f"{normalize_text(prompt)}\u0000{normalize_text(answer)}")


@dataclass
class CorpusGate:
    """Hashes of every corpus pair, and every answer, that may not train."""

    blocked_exact: set[str] = field(default_factory=set)
    blocked_norm: set[str] = field(default_factory=set)
    blocked_answers: set[str] = field(default_factory=set)
    verified_exact: set[str] = field(default_factory=set)

    @classmethod
    def load(cls, manifest_path: Path = DEFAULT_MANIFEST, corpus_path: Path | None = DEFAULT_CORPUS) -> "CorpusGate":
        manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        reviews = manifest.get("reviews") or {}
        gate = cls()
        blocked_rows = set()
        for row in manifest.get("pairs") or []:
            if row[STATUS] == "verified" and row[HASH] in reviews:
                gate.verified_exact.add(row[HASH])
            else:
                gate.blocked_exact.add(row[HASH])
                gate.blocked_norm.add(row[NORM_HASH])
                blocked_rows.add(row[INDEX])
        # An unreviewed answer stays out even under a different question.
        if corpus_path is not None and Path(corpus_path).is_file():
            corpus = json.loads(Path(corpus_path).read_text(encoding="utf-8"))
            for index, pair in enumerate(corpus):
                answer = pair.get("answer")
                if index in blocked_rows and len(normalize_text(answer)) >= MIN_ANSWER_CHARS:
                    gate.blocked_answers.add(answer_hash(answer))
        return gate

    def blocks(self, prompt: Any, answer: Any) -> bool:
        # A reviewed pair passes even when an unreviewed duplicate shares its
        # normalised text; anything else that matches a blocked pair or a
        # blocked answer is held.
        exact = pair_hash(prompt, answer)
        if exact in self.verified_exact:
            return False
        return (
            exact in self.blocked_exact
            or norm_pair_hash(prompt, answer) in self.blocked_norm
            or answer_hash(answer) in self.blocked_answers
        )


def _last(messages: list[Any], role: str) -> str | None:
    for message in reversed(messages):
        if isinstance(message, dict) and message.get("role") == role:
            content = message.get("content")
            return content if isinstance(content, str) else None
    return None


def payload_pair(payload: dict[str, Any]) -> tuple[str, str] | None:
    """The (user prompt, preferred answer) of an SFT or DPO payload, raw."""
    if payload.get("chosen") is not None:
        prompt = payload.get("prompt")
        user = _last(prompt, "user") if isinstance(prompt, list) else prompt
        chosen = payload.get("chosen")
        answer = chosen.get("content") if isinstance(chosen, dict) else chosen
    else:
        messages = payload.get("messages") or []
        user = _last(messages, "user")
        answer = _last(messages, "assistant")
    if not isinstance(user, str) or not isinstance(answer, str):
        return None
    return user, answer


def verified_corpus_messages(
    corpus_path: Path = DEFAULT_CORPUS,
    manifest_path: Path = DEFAULT_MANIFEST,
) -> Iterator[dict[str, Any]]:
    """Yield an SFT payload for each reviewed corpus pair, and nothing else."""
    corpus = json.loads(Path(corpus_path).read_text(encoding="utf-8"))
    gate = CorpusGate.load(manifest_path)
    for index, pair in enumerate(corpus):
        prompt, answer = pair.get("prompt"), pair.get("answer")
        if pair_hash(prompt, answer) not in gate.verified_exact:
            continue
        yield {
            "id": f"kiln-corpus-{index}",
            "messages": [
                {"role": "user", "content": prompt},
                {"role": "assistant", "content": answer},
            ],
            "metadata": {"corpus_index": index, "corpus_status": "verified"},
        }
