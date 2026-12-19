#!/usr/bin/env python3
"""Curate traceable source documents and opt-in, human-reviewed Qwen candidates.

This script does not call a teacher or access the network. Qwen-generated
candidates are rejected by default; an explicit flag only admits records with
complete teacher provenance, rights review, evidence references, and a human
approval checklist. Rejected records are logged by reason, not copied.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

TRAINING_ROOT = Path(__file__).resolve().parents[1]
if str(TRAINING_ROOT) not in sys.path:
    sys.path.insert(0, str(TRAINING_ROOT))

from schemas.trajectory import scrub_text  # noqa: E402
from schemas.teacher_data import ACCEPTED_PROVENANCE, CORE_PROVENANCE, QWEN_PROVENANCE, reviewed_qwen_metadata  # noqa: E402
SECRET_MARKERS = (
    "teacher",
    "distill",
    "model_generated",
    "model-generated",
    "ai_generated",
    "ai-generated",
    "llm_generated",
    "llm-generated",
)


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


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


def curate_record(
    payload: dict[str, Any],
    *,
    min_chars: int = 64,
    max_chars: int = 2_000_000,
    allow_reviewed_qwen: bool = False,
) -> tuple[dict[str, Any] | None, list[str]]:
    """Validate provenance/license, scrub secrets, and normalize one document."""
    reasons: list[str] = []
    text = payload.get("text")
    if not isinstance(text, str):
        reasons.append("missing_text")
        text = ""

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
    if provenance in CORE_PROVENANCE and any(marker in provenance for marker in SECRET_MARKERS):
        reasons.append("model_generated_data_not_allowed")

    cleaned = scrub_text(text).strip() if text else ""
    if len(cleaned) < min_chars:
        reasons.append("document_too_short")
    if len(cleaned) > max_chars:
        reasons.append("document_too_large")

    if reasons:
        return None, sorted(set(reasons))

    digest = sha256_bytes(cleaned.encode("utf-8"))
    identifier = str(payload.get("id") or digest[:24])
    record = {
        "id": identifier,
        "text": cleaned,
        "source": source,
        "source_ref": source_ref,
        "license": license_id,
        "license_reviewed": True,
        "provenance": provenance,
        "language": str(payload.get("language") or "und"),
        "text_sha256": digest,
    }
    if teacher_metadata:
        record.update(teacher_metadata)
    return record, []


def prepare_corpus(
    input_path: Path,
    output_dir: Path,
    *,
    validation_fraction: float = 0.02,
    seed: int = 1337,
    min_chars: int = 64,
    max_chars: int = 2_000_000,
    max_records: int | None = None,
    allow_reviewed_qwen: bool = False,
) -> dict[str, Any]:
    if not 0.0 <= validation_fraction < 0.5:
        raise ValueError("validation_fraction must be in [0, 0.5)")
    if not input_path.is_file():
        raise FileNotFoundError(input_path)

    accepted: list[dict[str, Any]] = []
    rejects: list[dict[str, Any]] = []
    seen_hashes: set[str] = set()
    duplicate_count = 0
    reasons_count: Counter[str] = Counter()

    for line_number, payload in read_jsonl(input_path):
        if max_records is not None and len(accepted) + len(rejects) >= max_records:
            break
        if payload is None:
            rejects.append({"line": line_number, "reasons": ["invalid_json_or_not_object"]})
            reasons_count["invalid_json_or_not_object"] += 1
            continue

        record, reasons = curate_record(
            payload,
            min_chars=min_chars,
            max_chars=max_chars,
            allow_reviewed_qwen=allow_reviewed_qwen,
        )
        if reasons:
            rejects.append({"line": line_number, "id": str(payload.get("id") or ""), "reasons": reasons})
            reasons_count.update(reasons)
            continue

        assert record is not None
        text_hash = record["text_sha256"]
        if text_hash in seen_hashes:
            duplicate_count += 1
            reasons_count["exact_duplicate"] += 1
            continue
        seen_hashes.add(text_hash)
        accepted.append(record)

    if len(accepted) < 2:
        raise ValueError(
            f"at least two unique, approved documents are required; found {len(accepted)}"
        )

    random.Random(seed).shuffle(accepted)
    validation_count = max(1, round(len(accepted) * validation_fraction)) if validation_fraction else 0
    validation_count = min(validation_count, len(accepted) - 1)
    validation = accepted[:validation_count]
    train = accepted[validation_count:]

    output_dir.mkdir(parents=True, exist_ok=True)
    outputs = {
        "train": output_dir / "raw_train.jsonl",
        "validation": output_dir / "raw_val.jsonl",
        "rejects": output_dir / "rejects.jsonl",
    }
    for key, records in (("train", train), ("validation", validation)):
        with outputs[key].open("w", encoding="utf-8") as handle:
            for record in records:
                handle.write(json.dumps(record, ensure_ascii=False) + "\n")

    with outputs["rejects"].open("w", encoding="utf-8") as handle:
        for reject in rejects:
            handle.write(json.dumps(reject, ensure_ascii=False) + "\n")

    manifest = {
        "schema": "kiln.foundry.corpus.v1",
        "created_at": utc_now(),
        "input": str(input_path),
        "input_sha256": sha256_file(input_path),
        "seed": seed,
        "validation_fraction": validation_fraction,
        "accepted_documents": len(accepted),
        "train_documents": len(train),
        "validation_documents": len(validation),
        "exact_duplicates_dropped": duplicate_count,
        "rejected_documents": len(rejects),
        "reject_reasons": dict(sorted(reasons_count.items())),
        "license_distribution": dict(sorted(Counter(row["license"] for row in accepted).items())),
        "provenance_distribution": dict(sorted(Counter(row["provenance"] for row in accepted).items())),
        "outputs": {
            key: {
                "path": str(path),
                "sha256": sha256_file(path),
                "bytes": path.stat().st_size,
            }
            for key, path in outputs.items()
        },
        "policy": {
            "requires_license_review": True,
            "accepted_provenance": sorted(ACCEPTED_PROVENANCE),
            "teacher_or_model_generated_data_allowed": bool(allow_reviewed_qwen),
            "qwen_teacher_data_requires_explicit_opt_in": True,
            "teacher_output_must_be_human_reviewed": True,
            "accepted_provenance": sorted(ACCEPTED_PROVENANCE if allow_reviewed_qwen else CORE_PROVENANCE),
            "network_access": False,
        },
    }
    (output_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("data/foundry/curated"))
    parser.add_argument("--validation-fraction", type=float, default=0.02)
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--min-chars", type=int, default=64)
    parser.add_argument("--max-chars", type=int, default=2_000_000)
    parser.add_argument("--max-records", type=int, default=None)
    parser.add_argument(
        "--allow-reviewed-qwen-data",
        action="store_true",
        help="admit only Qwen candidate records with complete human approval and rights metadata",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    manifest = prepare_corpus(
        args.input,
        args.output_dir,
        validation_fraction=args.validation_fraction,
        seed=args.seed,
        min_chars=args.min_chars,
        max_chars=args.max_chars,
        max_records=args.max_records,
        allow_reviewed_qwen=args.allow_reviewed_qwen_data,
    )
    print(
        "Kiln Foundry corpus ready: "
        f"{manifest['train_documents']} train, "
        f"{manifest['validation_documents']} validation, "
        f"{manifest['rejected_documents']} rejected, "
        f"{manifest['exact_duplicates_dropped']} exact duplicates"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
