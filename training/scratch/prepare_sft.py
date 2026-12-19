#!/usr/bin/env python3
"""Prepare reviewed human or explicitly approved Qwen chat candidates for Kiln SFT.

Qwen-generated conversations are rejected by default. The opt-in requires
teacher lineage, an output-rights review, evidence references, and a human
approval checklist. Only assistant-message tokens are supervised.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from tokenizers import Tokenizer

TRAINING_ROOT = Path(__file__).resolve().parents[1]
if str(TRAINING_ROOT) not in sys.path:
    sys.path.insert(0, str(TRAINING_ROOT))

from schemas.trajectory import scrub_text  # noqa: E402
from schemas.teacher_data import ACCEPTED_PROVENANCE, CORE_PROVENANCE, reviewed_qwen_metadata  # noqa: E402

from .config import load_config

IGNORE_INDEX = -100
ROLE_TOKENS = {
    "system": "<|system|>",
    "user": "<|user|>",
    "assistant": "<|assistant|>",
    "tool": "<|tool|>",
}
REQUIRED_TOKENS = [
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


def read_jsonl(path: Path) -> Iterable[tuple[int, dict[str, Any] | None]]:
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                yield line_number, None
                continue
            yield line_number, payload if isinstance(payload, dict) else None


def validate_conversation(
    payload: dict[str, Any],
    *,
    allow_reviewed_qwen: bool = False,
) -> tuple[dict[str, Any] | None, list[str]]:
    """Validate provenance, license, role structure, and plain-text content."""
    reasons: list[str] = []
    source = str(payload.get("source") or "").strip()
    source_ref = str(payload.get("source_ref") or "").strip()
    license_id = str(payload.get("license") or "").strip()
    provenance = str(payload.get("provenance") or "").strip().lower()

    if not source:
        reasons.append("missing_source")
    if not source_ref:
        reasons.append("missing_source_ref")
    if not license_id or license_id.lower() in {"unknown", "unlicensed", "unspecified"}:
        reasons.append("missing_or_unknown_license")
    if payload.get("license_reviewed") is not True:
        reasons.append("license_not_reviewed")
    teacher_metadata, teacher_reasons = reviewed_qwen_metadata(
        payload, allow_reviewed_qwen=allow_reviewed_qwen
    )
    reasons.extend(teacher_reasons)

    raw_messages = payload.get("messages")
    if not isinstance(raw_messages, list) or len(raw_messages) < 2:
        reasons.append("invalid_messages")
        raw_messages = []

    messages: list[dict[str, str]] = []
    has_user = False
    has_assistant = False
    for index, message in enumerate(raw_messages):
        if not isinstance(message, dict):
            reasons.append(f"message_{index}_not_object")
            continue
        role = message.get("role")
        content = message.get("content")
        if role not in ROLE_TOKENS:
            reasons.append(f"message_{index}_invalid_role")
            continue
        if not isinstance(content, str) or not content.strip():
            reasons.append(f"message_{index}_empty_content")
            continue
        cleaned = scrub_text(content).strip()
        if not cleaned:
            reasons.append(f"message_{index}_empty_after_scrub")
            continue
        if len(cleaned) > 2_000_000:
            reasons.append(f"message_{index}_too_large")
            continue
        messages.append({"role": role, "content": cleaned})
        has_user = has_user or role == "user"
        has_assistant = has_assistant or role == "assistant"

    if not has_user:
        reasons.append("missing_user_message")
    if not has_assistant:
        reasons.append("missing_assistant_message")

    if reasons:
        return None, sorted(set(reasons))

    digest_source = json.dumps(
        messages, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    digest = hashlib.sha256(digest_source.encode("utf-8")).hexdigest()
    record = {
        "id": str(payload.get("id") or digest[:24]),
        "messages": messages,
        "source": source,
        "source_ref": source_ref,
        "license": license_id,
        "license_reviewed": True,
        "provenance": provenance,
        "language": str(payload.get("language") or "und"),
        "conversation_sha256": digest,
    }
    if teacher_metadata:
        record.update(teacher_metadata)
    return record, []


def required_token_ids(tokenizer: Tokenizer) -> dict[str, int]:
    token_ids: dict[str, int] = {}
    for token in REQUIRED_TOKENS:
        token_id = tokenizer.token_to_id(token)
        if token_id is None:
            raise ValueError(f"tokenizer is missing required special token {token}")
        token_ids[token] = int(token_id)
    return token_ids


def encode_conversation(
    record: dict[str, Any],
    tokenizer: Tokenizer,
    token_ids: dict[str, int],
) -> tuple[list[int], list[int]]:
    """Return token IDs and assistant-only labels aligned at identical positions."""
    input_ids = [token_ids["<|bos|>"]]
    labels = [IGNORE_INDEX]

    for message in record["messages"]:
        role = message["role"]
        input_ids.append(token_ids[ROLE_TOKENS[role]])
        labels.append(IGNORE_INDEX)

        content_ids = tokenizer.encode(
            message["content"], add_special_tokens=False
        ).ids
        input_ids.extend(content_ids)
        if role == "assistant":
            labels.extend(int(value) for value in content_ids)
        else:
            labels.extend([IGNORE_INDEX] * len(content_ids))

        input_ids.append(token_ids["<|im_end|>"])
        labels.append(
            token_ids["<|im_end|>"] if role == "assistant" else IGNORE_INDEX
        )

    if record["messages"][-1]["role"] == "assistant":
        input_ids.append(token_ids["<|eos|>"])
        labels.append(token_ids["<|eos|>"])

    if len(input_ids) != len(labels):
        raise RuntimeError("input/label alignment invariant was violated")
    if not any(value != IGNORE_INDEX for value in labels[1:]):
        raise ValueError("conversation contains no supervised assistant targets")
    return input_ids, labels


def conversation_rows(
    input_ids: list[int],
    labels: list[int],
    *,
    block_size: int,
    pad_id: int,
) -> list[tuple[np.ndarray, np.ndarray]]:
    """Split long conversations with one-token overlap and right-pad each row."""
    if block_size < 2:
        raise ValueError("block_size must be at least 2")
    rows: list[tuple[np.ndarray, np.ndarray]] = []
    start = 0

    while start < len(input_ids) - 1:
        end = min(start + block_size, len(input_ids))
        ids_chunk = input_ids[start:end]
        labels_chunk = labels[start:end]

        # The model shifts labels by one position. A row needs at least one
        # supervised target after its first context token to contribute loss.
        if len(ids_chunk) >= 2 and any(
            value != IGNORE_INDEX for value in labels_chunk[1:]
        ):
            ids_row = np.full(block_size, pad_id, dtype=np.uint32)
            labels_row = np.full(block_size, IGNORE_INDEX, dtype=np.int32)
            ids_row[: len(ids_chunk)] = ids_chunk
            labels_row[: len(labels_chunk)] = labels_chunk
            rows.append((ids_row, labels_row))

        if end == len(input_ids):
            break
        start = end - 1

    return rows


def write_split(
    records: list[dict[str, Any]],
    *,
    split: str,
    tokenizer: Tokenizer,
    token_ids: dict[str, int],
    block_size: int,
    output_dir: Path,
) -> dict[str, Any]:
    ids_path = output_dir / f"{split}_ids.bin"
    labels_path = output_dir / f"{split}_labels.bin"
    rows_written = 0
    conversations_written = 0
    supervised_targets = 0

    with ids_path.open("wb") as ids_file, labels_path.open("wb") as labels_file:
        for record in records:
            input_ids, labels = encode_conversation(record, tokenizer, token_ids)
            rows = conversation_rows(
                input_ids,
                labels,
                block_size=block_size,
                pad_id=token_ids["<|pad|>"],
            )
            if not rows:
                continue
            conversations_written += 1
            for ids_row, labels_row in rows:
                ids_row.tofile(ids_file)
                labels_row.tofile(labels_file)
                rows_written += 1
                supervised_targets += int(np.count_nonzero(labels_row[1:] != IGNORE_INDEX))

    if rows_written == 0:
        raise ValueError(
            f"{split} split produced no trainable rows; add valid assistant responses"
        )

    return {
        "conversations": conversations_written,
        "rows": rows_written,
        "block_size": block_size,
        "supervised_targets": supervised_targets,
        "ids_path": str(ids_path),
        "ids_sha256": sha256_file(ids_path),
        "labels_path": str(labels_path),
        "labels_sha256": sha256_file(labels_path),
        "ids_bytes": ids_path.stat().st_size,
        "labels_bytes": labels_path.stat().st_size,
    }


def prepare_sft_dataset(
    input_path: Path,
    tokenizer_path: Path,
    config_path: Path,
    output_dir: Path,
    *,
    validation_fraction: float = 0.05,
    seed: int = 1337,
    allow_reviewed_qwen: bool = False,
) -> dict[str, Any]:
    if not input_path.is_file():
        raise FileNotFoundError(input_path)
    if not tokenizer_path.is_file():
        raise FileNotFoundError(tokenizer_path)
    if not config_path.is_file():
        raise FileNotFoundError(config_path)
    if not 0.0 < validation_fraction < 0.5:
        raise ValueError("validation_fraction must be in (0, 0.5)")

    config = load_config(config_path)
    tokenizer = Tokenizer.from_file(str(tokenizer_path))
    if tokenizer.get_vocab_size(with_added_tokens=True) != config.vocab_size:
        raise ValueError("tokenizer vocabulary size does not match model config")
    token_ids = required_token_ids(tokenizer)
    output_dir.mkdir(parents=True, exist_ok=True)

    accepted: list[dict[str, Any]] = []
    seen: set[str] = set()
    rejected: Counter[str] = Counter()
    duplicates = 0
    rejected_records = 0

    for line_number, payload in read_jsonl(input_path):
        if payload is None:
            rejected["invalid_json_or_record"] += 1
            rejected_records += 1
            continue
        record, reasons = validate_conversation(payload, allow_reviewed_qwen=allow_reviewed_qwen)
        if reasons:
            rejected.update(reasons)
            rejected_records += 1
            continue
        assert record is not None
        digest = record["conversation_sha256"]
        if digest in seen:
            duplicates += 1
            continue
        seen.add(digest)
        accepted.append(record)

    if len(accepted) < 2:
        raise ValueError("at least two unique, valid conversations are required")

    random.Random(seed).shuffle(accepted)
    validation_count = max(1, round(len(accepted) * validation_fraction))
    validation_count = min(validation_count, len(accepted) - 1)
    validation_records = accepted[:validation_count]
    training_records = accepted[validation_count:]

    train_result = write_split(
        training_records,
        split="train",
        tokenizer=tokenizer,
        token_ids=token_ids,
        block_size=config.block_size,
        output_dir=output_dir,
    )
    validation_result = write_split(
        validation_records,
        split="val",
        tokenizer=tokenizer,
        token_ids=token_ids,
        block_size=config.block_size,
        output_dir=output_dir,
    )

    manifest = {
        "schema": "kiln.foundry.sft-data.v1",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "trained_from_scratch_base_required": True,
        "teacher_or_model_generated_data_allowed": bool(allow_reviewed_qwen),
        "qwen_teacher_data_requires_explicit_opt_in": True,
        "teacher_output_must_be_human_reviewed": True,
        "accepted_provenance": sorted(ACCEPTED_PROVENANCE if allow_reviewed_qwen else CORE_PROVENANCE),
        "loss_policy": "assistant_tokens_only_ignore_index_minus_100",
        "split_policy": "whole_conversation_before_tokenization",
        "input_jsonl": str(input_path),
        "input_sha256": sha256_file(input_path),
        "tokenizer_path": str(tokenizer_path),
        "tokenizer_sha256": sha256_file(tokenizer_path),
        "config_path": str(config_path),
        "block_size": config.block_size,
        "accepted_conversations": len(accepted),
        "rejected_records": rejected_records,
        "rejection_reasons": dict(sorted(rejected.items())),
        "exact_duplicates_dropped": duplicates,
        "license_distribution": dict(
            sorted(Counter(item["license"] for item in accepted).items())
        ),
        "provenance_distribution": dict(
            sorted(Counter(item["provenance"] for item in accepted).items())
        ),
        "train": train_result,
        "validation": validation_result,
    }
    (output_dir / "sft_manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("data/foundry/sft"))
    parser.add_argument("--validation-fraction", type=float, default=0.05)
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument(
        "--allow-reviewed-qwen-data",
        action="store_true",
        help="admit only Qwen conversations with complete human approval and rights metadata",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    manifest = prepare_sft_dataset(
        args.input,
        args.tokenizer,
        args.config,
        args.output_dir,
        validation_fraction=args.validation_fraction,
        seed=args.seed,
        allow_reviewed_qwen=args.allow_reviewed_qwen_data,
    )
    print(
        f"Kiln SFT data ready: {manifest['train']['conversations']} train and "
        f"{manifest['validation']['conversations']} validation conversations; "
        f"{manifest['train']['supervised_targets']:,} train assistant targets."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
