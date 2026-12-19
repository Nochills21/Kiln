#!/usr/bin/env python3
"""Train Kiln's own byte-level BPE tokenizer from the curated training split."""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from tokenizers import Tokenizer, decoders, models, pre_tokenizers
from tokenizers.trainers import BpeTrainer

from .config import get_preset, save_config

SPECIAL_TOKENS = [
    "<|pad|>",
    "<|bos|>",
    "<|eos|>",
    "<|system|>",
    "<|user|>",
    "<|assistant|>",
    "<|tool|>",
    "<|im_end|>",
    "<|tool_call|>",
    "<|tool_result|>",
    "<|tool_summary|>",
]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def count_jsonl(path: Path) -> int:
    with path.open("r", encoding="utf-8") as handle:
        return sum(1 for line in handle if line.strip())


def text_batches(path: Path, batch_size: int = 1024) -> Iterable[list[str]]:
    batch: list[str] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            record = json.loads(line)
            text = record.get("text")
            if not isinstance(text, str) or not text.strip():
                continue
            batch.append(text)
            if len(batch) >= batch_size:
                yield batch
                batch = []
    if batch:
        yield batch


def train_tokenizer(
    training_jsonl: Path,
    output_dir: Path,
    *,
    vocab_size: int = 32_768,
    min_frequency: int = 2,
    preset: str = "desktop",
    block_size: int | None = None,
) -> dict[str, Any]:
    if not training_jsonl.is_file():
        raise FileNotFoundError(training_jsonl)
    if vocab_size < 512:
        raise ValueError("vocab_size must be at least 512 for byte-level coverage and special tokens")
    if min_frequency < 1:
        raise ValueError("min_frequency must be positive")

    output_dir.mkdir(parents=True, exist_ok=True)
    tokenizer = Tokenizer(models.BPE(unk_token=None))
    tokenizer.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
    tokenizer.decoder = decoders.ByteLevel()

    trainer = BpeTrainer(
        vocab_size=vocab_size,
        min_frequency=min_frequency,
        special_tokens=SPECIAL_TOKENS,
        initial_alphabet=pre_tokenizers.ByteLevel.alphabet(),
        show_progress=True,
    )
    tokenizer.train_from_iterator(
        text_batches(training_jsonl),
        trainer=trainer,
        length=count_jsonl(training_jsonl),
    )

    tokenizer_path = output_dir / "tokenizer.json"
    tokenizer.save(str(tokenizer_path))
    actual_vocab_size = tokenizer.get_vocab_size(with_added_tokens=True)

    base_config = get_preset(preset)
    if block_size is not None:
        if block_size < 128:
            raise ValueError("block_size must be at least 128")
        base_config = type(base_config)(
            **{**base_config.to_dict(), "block_size": block_size}
        )
    model_config = type(base_config)(
        **{**base_config.to_dict(), "vocab_size": actual_vocab_size}
    )
    config_path = output_dir / "model_config.json"
    save_config(model_config, config_path)

    manifest = {
        "schema": "kiln.foundry.tokenizer.v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "trained_from_scratch": True,
        "algorithm": "byte-level-bpe",
        "pretrained_tokenizer_used": False,
        "training_data": str(training_jsonl),
        "training_data_sha256": sha256_file(training_jsonl),
        "training_document_count": count_jsonl(training_jsonl),
        "requested_vocab_size": vocab_size,
        "actual_vocab_size": actual_vocab_size,
        "min_frequency": min_frequency,
        "special_token_ids": {
            token: tokenizer.token_to_id(token) for token in SPECIAL_TOKENS
        },
        "tokenizer_file": str(tokenizer_path),
        "tokenizer_sha256": sha256_file(tokenizer_path),
        "model_config": str(config_path),
        "model_config_sha256": sha256_file(config_path),
    }
    (output_dir / "tokenizer_manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train-jsonl", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("outputs/foundry/tokenizer"))
    parser.add_argument("--vocab-size", type=int, default=32_768)
    parser.add_argument("--min-frequency", type=int, default=2)
    parser.add_argument("--preset", choices=["smoke", "nano", "desktop", "1b", "3b", "6b"], default="desktop")
    parser.add_argument("--block-size", type=int, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    manifest = train_tokenizer(
        args.train_jsonl,
        args.output_dir,
        vocab_size=args.vocab_size,
        min_frequency=args.min_frequency,
        preset=args.preset,
        block_size=args.block_size,
    )
    print(
        f"Kiln tokenizer trained: {manifest['actual_vocab_size']} tokens; "
        f"model preset config saved to {manifest['model_config']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
