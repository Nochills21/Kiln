"""Prepare Kiln preference pairs (DPO).

Accepted evidence is a recorded human preference or a verified executable outcome.
A model-generated quality score is never accepted as approval.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from training.adapt.gates import ALLOWED_LICENSES, load_eval_prompts, load_jsonl

ALLOWED_VERIFICATION = {"human_preference", "verified_test"}


def verify_pair(record: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    for field in ("prompt", "chosen", "rejected"):
        if not isinstance(record.get(field), str) or not record[field].strip():
            problems.append(f"{field}_required")
    if record.get("chosen") == record.get("rejected"):
        problems.append("chosen_equals_rejected")
    if record.get("licence") not in ALLOWED_LICENSES:
        problems.append(f"licence_not_allowed:{record.get('licence')}")
    verification = record.get("verification")
    if not isinstance(verification, dict):
        problems.append("verification_required")
        return problems
    kind = verification.get("type")
    if kind not in ALLOWED_VERIFICATION:
        problems.append(f"verification_type_not_allowed:{kind}")
    if verification.get("verified") is not True:
        problems.append("verification_not_passed")
    if not str(verification.get("evidence", "")).strip():
        problems.append("verification_evidence_required")
    if kind == "verified_test":
        outcome = verification.get("outcome")
        if not isinstance(outcome, dict):
            problems.append("verified_test_outcome_required")
        else:
            for field in ("task", "repository_context", "patch", "test_results"):
                if not outcome.get(field):
                    problems.append(f"verified_test_missing:{field}")
            results = outcome.get("test_results")
            if isinstance(results, dict) and results.get("passed") is not True:
                problems.append("verified_test_not_passing")
    return problems


def prepare_dpo(records: list[dict[str, Any]], *, eval_prompts: list[str] | None = None) -> dict[str, Any]:
    accepted: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    prompts = [p.lower() for p in (eval_prompts or []) if len(p.split()) >= 5]
    for record in records:
        problems = verify_pair(record)
        prompt = str(record.get("prompt", "")).lower()
        if any(p in prompt for p in prompts):
            problems.append("contaminated_with_eval_suite")
        if problems:
            rejected.append({"id": record.get("id"), "reasons": problems})
            continue
        accepted.append(
            {
                "id": record.get("id"),
                "prompt": record["prompt"],
                "chosen": record["chosen"],
                "rejected": record["rejected"],
                "verification": record["verification"],
                "metadata": {
                    "domain": record.get("domain"),
                    "source_id": record.get("source_id"),
                    "licence": record.get("licence"),
                    "provenance": record.get("provenance"),
                },
            }
        )
    return {
        "schema": "kiln.preference-manifest.v1",
        "total": len(records),
        "accepted": len(accepted),
        "rejected": len(rejected),
        "rejected_records": rejected,
        "records": accepted,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare Kiln preference datasets")
    parser.add_argument("--in", dest="input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--suite", default="eval/baseline-suite.json")
    args = parser.parse_args()
    records = load_jsonl(Path(args.input))
    result = prepare_dpo(records, eval_prompts=load_eval_prompts(Path(args.suite)))
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in result.pop("records")) + "\n",
        encoding="utf-8",
    )
    Path(args.manifest).write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"prepare_dpo: {result['accepted']}/{result['total']} preference pairs accepted")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
