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



def reviewed_qwen_record(identifier: str, text: str) -> dict:
    return {
        **approved_record(identifier, text),
        "source": "Qwen generated candidate",
        "source_ref": "qwen-generation://run-001",
        "license": "output-rights-reviewed",
        "license_review_reference": "review://qwen-output-terms/2026-12",
        "provenance": "qwen_teacher_generated_reviewed",
        "teacher": {
            "provider": "local",
            "model": "Qwen3-8B",
            "model_revision": "Qwen3-8B-Q4_K_M",
            "generation_run_id": "run-001",
            "generated_at": "2026-12-19T12:00:00Z",
            "prompt_template_sha256": "a" * 64,
        },
        "evidence_refs": ["dataset://verified-source-001"],
        "human_review": {
            "decision": "approved",
            "reviewer": "test-reviewer",
            "reviewed_at": "2026-12-19T13:00:00Z",
            "checks": {
                "factuality": True,
                "source_support": True,
                "quality": True,
                "privacy": True,
                "rights": True,
                "deduplication": True,
                "eval_contamination": True,
            },
        },
    }


def test_curator_rejects_qwen_data_without_explicit_opt_in() -> None:
    record, reasons = curate_record(reviewed_qwen_record("qwen-a", "Q" * 100))
    assert record is None
    assert "qwen_teacher_data_requires_explicit_opt_in" in reasons


def test_curator_accepts_only_fully_reviewed_qwen_data_with_opt_in() -> None:
    payload = reviewed_qwen_record("qwen-a", "Q" * 100)
    record, reasons = curate_record(payload, allow_reviewed_qwen=True)
    assert reasons == []
    assert record is not None
    assert record["provenance"] == "qwen_teacher_generated_reviewed"
    assert record["teacher"]["model"] == "Qwen3-8B"
    assert record["human_review"]["decision"] == "approved"
    assert record["evidence_refs"] == ["dataset://verified-source-001"]


def test_curator_rejects_unreviewed_qwen_candidate_even_with_opt_in() -> None:
    payload = reviewed_qwen_record("qwen-a", "Q" * 100)
    payload["human_review"]["checks"]["rights"] = False
    record, reasons = curate_record(payload, allow_reviewed_qwen=True)
    assert record is None
    assert "human_review_check_failed_rights" in reasons
