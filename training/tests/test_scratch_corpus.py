from __future__ import annotations

import json

from training.scratch.prepare_corpus import curate_record, prepare_corpus


def approved_record(identifier: str, text: str) -> dict:
    return {
        "id": identifier,
        "text": text,
        "source": "Kiln first-party notes",
        "source_ref": "project://docs/example",
        "license": "first-party",
        "license_reviewed": True,
        "provenance": "first_party_authored",
        "language": "en",
    }


def test_curator_accepts_reviewed_first_party_text() -> None:
    record, reasons = curate_record(approved_record("a", "A" * 100))
    assert reasons == []
    assert record is not None
    assert record["provenance"] == "first_party_authored"
    assert record["text_sha256"]


def test_curator_rejects_unreviewed_and_unknown_license() -> None:
    payload = approved_record("a", "B" * 100)
    payload["license_reviewed"] = False
    payload["license"] = "unknown"
    record, reasons = curate_record(payload)
    assert record is None
    assert "license_not_reviewed" in reasons
    assert "missing_or_unknown_license" in reasons


def test_curator_rejects_teacher_and_model_generated_samples() -> None:
    payload = approved_record("a", "C" * 100)
    payload["provenance"] = "teacher_generated"
    record, reasons = curate_record(payload)
    assert record is None
    assert "provenance_not_allowed" in reasons


def test_prepare_splits_by_document_and_deduplicates(tmp_path) -> None:
    source = tmp_path / "source.jsonl"
    rows = [
        approved_record("a", "alpha " * 40),
        approved_record("b", "beta " * 40),
        approved_record("c", "gamma " * 40),
        approved_record("duplicate", "alpha " * 40),
        {
            **approved_record("teacher", "delta " * 40),
            "provenance": "teacher_generated",
        },
    ]
    source.write_text(
        "".join(json.dumps(row) + "\n" for row in rows),
        encoding="utf-8",
    )

    manifest = prepare_corpus(
        source,
        tmp_path / "out",
        validation_fraction=0.34,
        seed=7,
    )
    assert manifest["accepted_documents"] == 3
    assert manifest["train_documents"] == 2
    assert manifest["validation_documents"] == 1
    assert manifest["exact_duplicates_dropped"] == 1
    assert manifest["rejected_documents"] == 1

    train = (tmp_path / "out/raw_train.jsonl").read_text(encoding="utf-8")
    validation = (tmp_path / "out/raw_val.jsonl").read_text(encoding="utf-8")
    assert not (set(train.splitlines()) & set(validation.splitlines()))
    rejects = (tmp_path / "out/rejects.jsonl").read_text(encoding="utf-8")
    assert "teacher_generated" not in rejects
