"""Validation helpers for explicitly reviewed Qwen-generated training candidates.

This module does not call Qwen or infer rights from model-weight licenses. A
teacher-generated record is opt-in and must carry a human approval record,
evidence references, and an explicit review reference for output-use terms.
"""

from __future__ import annotations

import re
from typing import Any

CORE_PROVENANCE = {
    "first_party_authored",
    "human_authored",
    "public_domain",
    "open_licensed",
}
QWEN_PROVENANCE = "qwen_teacher_generated_reviewed"
ACCEPTED_PROVENANCE = CORE_PROVENANCE | {QWEN_PROVENANCE}

_REQUIRED_REVIEW_CHECKS = (
    "factuality",
    "source_support",
    "quality",
    "privacy",
    "rights",
    "deduplication",
    "eval_contamination",
)


def reviewed_qwen_metadata(
    payload: dict[str, Any],
    *,
    allow_reviewed_qwen: bool = False,
) -> tuple[dict[str, Any] | None, list[str]]:
    """Return normalized teacher/review metadata only after explicit opt-in.

    Qwen weights, tokenizer, and inference are never imported by Foundry. This
    validates candidate records generated elsewhere and reviewed by a person.
    """
    provenance = str(payload.get("provenance") or "").strip().lower()
    if provenance in CORE_PROVENANCE:
        return None, []
    if provenance != QWEN_PROVENANCE:
        return None, ["provenance_not_allowed"]
    if not allow_reviewed_qwen:
        return None, ["qwen_teacher_data_requires_explicit_opt_in"]

    reasons: list[str] = []
    teacher = payload.get("teacher")
    review = payload.get("human_review")
    if not isinstance(teacher, dict):
        teacher = {}
        reasons.append("missing_teacher_metadata")
    if not isinstance(review, dict):
        review = {}
        reasons.append("missing_human_review")

    provider = str(teacher.get("provider") or "").strip()
    model = str(teacher.get("model") or "").strip()
    revision = str(teacher.get("model_revision") or "").strip()
    run_id = str(teacher.get("generation_run_id") or "").strip()
    generated_at = str(teacher.get("generated_at") or "").strip()
    prompt_hash = str(teacher.get("prompt_template_sha256") or "").strip().lower()

    if not provider:
        reasons.append("missing_teacher_provider")
    if "qwen" not in model.lower():
        reasons.append("teacher_model_must_be_qwen")
    if not revision:
        reasons.append("missing_teacher_model_revision")
    if not run_id:
        reasons.append("missing_teacher_generation_run_id")
    if not generated_at:
        reasons.append("missing_teacher_generated_at")
    if not re.fullmatch(r"[0-9a-f]{64}", prompt_hash):
        reasons.append("invalid_teacher_prompt_template_sha256")

    if str(review.get("decision") or "").strip().lower() != "approved":
        reasons.append("human_review_not_approved")
    if not str(review.get("reviewer") or "").strip():
        reasons.append("missing_human_reviewer")
    if not str(review.get("reviewed_at") or "").strip():
        reasons.append("missing_human_review_timestamp")
    checks = review.get("checks")
    if not isinstance(checks, dict):
        checks = {}
        reasons.append("missing_human_review_checks")
    for check in _REQUIRED_REVIEW_CHECKS:
        if checks.get(check) is not True:
            reasons.append(f"human_review_check_failed_{check}")

    evidence_refs = payload.get("evidence_refs")
    if not isinstance(evidence_refs, list) or not any(
        isinstance(value, str) and value.strip() for value in evidence_refs
    ):
        reasons.append("missing_teacher_evidence_references")

    license_review_reference = str(
        payload.get("license_review_reference") or ""
    ).strip()
    if not license_review_reference:
        reasons.append("missing_teacher_output_rights_review_reference")

    if reasons:
        return None, sorted(set(reasons))

    return {
        "teacher": {
            "provider": provider,
            "model": model,
            "model_revision": revision,
            "generation_run_id": run_id,
            "generated_at": generated_at,
            "prompt_template_sha256": prompt_hash,
        },
        "human_review": {
            "decision": "approved",
            "reviewer": str(review["reviewer"]).strip(),
            "reviewed_at": str(review["reviewed_at"]).strip(),
            "checks": {check: True for check in _REQUIRED_REVIEW_CHECKS},
        },
        "evidence_refs": [
            value.strip()
            for value in evidence_refs
            if isinstance(value, str) and value.strip()
        ],
        "license_review_reference": license_review_reference,
    }, []
