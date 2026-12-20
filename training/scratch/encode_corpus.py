#!/usr/bin/env python3
"""Encode curated Kiln documents into compact uint32 token streams."""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from tokenizers import Tokenizer


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def encode_split(
    input_jsonl: Path,
    output_bin: Path,
    tokenizer: Tokenizer,
    *,
    bos_id: int,
    eos_id: int,
) -> dict[str, Any]:
    documents = 0
    token_count = 0
    output_bin.parent.mkdir(parents=True, exist_ok=True)

    with output_bin.open("wb") as output, input_jsonl.open("r", encoding="utf-8") as source:
        for line_number, line in enumerate(source, start=1):
            if not line.strip():
                continue
            record = json.loads(line)
            text = record.get("text")
            if not isinstance(text, str) or not text:
                raise ValueError(f"{input_jsonl}:{line_number} has no text")
            ids = [bos_id, *tokenizer.encode(text).ids, eos_id]
            np.asarray(ids, dtype=np.uint32).tofile(output)
            documents += 1
            token_count += len(ids)

    if token_count < 2:
        raise ValueError(f"{input_jsonl} produced fewer than two tokens")
    return {
        "documents": documents,
        "tokens": token_count,
        "bytes": output_bin.stat().st_size,
        "sha256": sha256_file(output_bin),
        "path": str(output_bin),
    }


def encode_corpus(
    train_jsonl: Path,
    validation_jsonl: Path,
    tokenizer_path: Path,
    output_dir: Path,
) -> dict[str, Any]:
    tokenizer = Tokenizer.from_file(str(tokenizer_path))
    bos_id = tokenizer.token_to_id("<|bos|>")
    eos_id = tokenizer.token_to_id("<|eos|>")
    if bos_id is None or eos_id is None:
        raise ValueError("tokenizer is missing required <|bos|> or <|eos|> tokens")

    output_dir.mkdir(parents=True, exist_ok=True)
    train_result = encode_split(
        train_jsonl,
        output_dir / "train.bin",
        tokenizer,
        bos_id=bos_id,
        eos_id=eos_id,
    )
    validation_result = encode_split(
        validation_jsonl,
        output_dir / "val.bin",
        tokenizer,
        bos_id=bos_id,
        eos_id=eos_id,
    )
    manifest = {
        "schema": "kiln.foundry.tokens.v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "tokenizer": str(tokenizer_path),
        "tokenizer_sha256": sha256_file(tokenizer_path),
        "vocab_size": tokenizer.get_vocab_size(with_added_tokens=True),
        "dtype": "uint32",
        "train": train_result,
        "validation": validation_result,
    }
    (output_dir / "tokens_manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train-jsonl", type=Path, required=True)
    parser.add_argument("--validation-jsonl", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("data/foundry/tokens"))
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    manifest = encode_corpus(
        args.train_jsonl,
        args.validation_jsonl,
        args.tokenizer,
        args.output_dir,
    )
    print(
        f"Encoded {manifest['train']['tokens']:,} train and "
        f"{manifest['validation']['tokens']:,} validation tokens."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
