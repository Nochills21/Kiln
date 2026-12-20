"""Data gates for every Kiln adaptation dataset.

Pure standard library. Default deny: a record enters a manifest only when its
licence, provenance, privacy, duplication and contamination checks pass.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path
from typing import Any

ALLOWED_LICENSES = {
    "Apache-2.0",
    "MIT",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "CC0-1.0",
    "CC-BY-2.0",
    "CC-BY-4.0",
    "ODC-By-1.0",
    "Kiln-Owned-1.0",
}
DOMAINS = {
    "general_knowledge",
    "conversation",
    "programming",
    "math_science",
    "reasoning",
    "english_arabic",
    "web_apps",
    "identity",
    "software_building",
}
PROVENANCE = {"human_authored", "public_dataset", "user_opt_in", "reviewed_teacher"}
SPLITS = {"train", "val"}

SECRET_PATTERNS = [
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]{10,}"),
]
PII_PATTERNS = [
    re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
    re.compile(r"\b(?:\d[ -]*?){13,19}\b"),
]


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "").strip().lower())


def shingles(text: str, size: int = 5) -> set[str]:
    words = re.findall(r"[a-z0-9]+", normalize_text(text))
    if len(words) < size:
        return {" ".join(words)} if words else set()
    return {" ".join(words[i : i + size]) for i in range(len(words) - size + 1)}


def record_text(record: dict[str, Any]) -> str:
    for key in ("text", "prompt", "chosen"):
        if isinstance(record.get(key), str) and record[key].strip():
            return record[key]
    messages = record.get("messages")
    if isinstance(messages, list):
        return " ".join(str(m.get("content", "")) for m in messages if isinstance(m, dict))
    return ""


def load_eval_prompts(suite_path: Path | str | None) -> list[str]:
    if not suite_path:
        return []
    if isinstance(suite_path, str) and "," in suite_path:
        prompts: list[str] = []
        for part in suite_path.split(","):
            prompts.extend(load_eval_prompts(Path(part.strip())))
        return prompts
    suite_path = Path(suite_path)
    if not suite_path.exists():
        return []
    suite = json.loads(suite_path.read_text(encoding="utf-8"))
    prompts: list[str] = []
    for task in suite.get("tasks", []):
        for turn in task.get("messages", []):
            if turn.get("role") == "user" and isinstance(turn.get("content"), str):
                prompts.append(turn["content"])
        for turn in task.get("turns", []):
            if isinstance(turn, str):
                prompts.append(turn)
    return prompts


def gate_records(
    records: list[dict[str, Any]],
    *,
    eval_prompts: list[str] | None = None,
    max_jaccard: float = 0.8,
) -> dict[str, Any]:
    """Return accepted records, rejected records with reasons, and a manifest."""
    accepted: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    seen_exact: set[str] = set()
    seen_shingles: list[tuple[str, set[str]]] = []
    eval_shingles = [shingles(p, 5) for p in (eval_prompts or []) if len(normalize_text(p).split()) >= 5]

    def reject(record: dict[str, Any], reasons: list[str]) -> None:
        rejected.append({"id": record.get("id"), "reasons": reasons})

    for record in records:
        reasons: list[str] = []
        if not isinstance(record, dict):
            rejected.append({"id": None, "reasons": ["not_an_object"]})
            continue
        if record.get("licence") not in ALLOWED_LICENSES:
            reasons.append(f"licence_not_allowed:{record.get('licence')}")
        if record.get("domain") not in DOMAINS:
            reasons.append(f"domain_not_allowed:{record.get('domain')}")
        provenance = record.get("provenance")
        if provenance not in PROVENANCE:
            reasons.append(f"provenance_not_allowed:{provenance}")
        if record.get("split") not in SPLITS:
            reasons.append("split_invalid")
        if provenance == "reviewed_teacher" and record.get("human_reviewed") is not True:
            reasons.append("teacher_data_needs_human_review")
        if provenance == "user_opt_in" and record.get("consent") is not True:
            reasons.append("user_data_needs_explicit_consent")
        text = record_text(record)
        if not text.strip():
            reasons.append("empty_text")
        for pattern in SECRET_PATTERNS:
            if pattern.search(text):
                reasons.append("contains_secret")
                break
        for pattern in PII_PATTERNS:
            if pattern.search(text):
                reasons.append("contains_personal_data")
                break
        digest = hashlib.sha256(normalize_text(text).encode("utf-8")).hexdigest()
        if digest in seen_exact:
            reasons.append("duplicate_exact")
        current = shingles(text, 5)
        if not reasons and current:
            for other_id, other in seen_shingles:
                union = current | other
                similarity = len(current & other) / len(union) if union else 0.0
                if similarity > max_jaccard:
                    reasons.append(f"duplicate_near:{other_id}")
                    break
            for prompt_shingles in eval_shingles:
                if prompt_shingles and prompt_shingles <= current:
                    reasons.append("contaminated_with_eval_suite")
                    break
        if reasons:
            reject(record, reasons)
            continue
        seen_exact.add(digest)
        seen_shingles.append((str(record.get("id")), current))
        accepted.append(record)

    return {
        "schema": "kiln.dataset-manifest.v1",
        "total": len(records),
        "accepted": len(accepted),
        "rejected": len(rejected),
        "by_domain": dict(Counter(r.get("domain") for r in accepted)),
        "by_split": dict(Counter(r.get("split") for r in accepted)),
        "licences": dict(Counter(r.get("licence") for r in accepted)),
        "rejected_records": rejected,
        "records": accepted,
        "accepted_sha256": hashlib.sha256(
            json.dumps(accepted, sort_keys=True, ensure_ascii=False).encode("utf-8")
        ).hexdigest(),
    }


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Gate Kiln training records")
    parser.add_argument("--in", dest="input", required=True)
    parser.add_argument("--out", required=True, help="manifest JSON path")
    parser.add_argument("--accepted", help="accepted JSONL path")
    parser.add_argument("--suite", default="eval/baseline-suite.json")
    args = parser.parse_args()

    records = load_jsonl(Path(args.input))
    manifest = gate_records(records, eval_prompts=load_eval_prompts(Path(args.suite)))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if args.accepted:
        Path(args.accepted).parent.mkdir(parents=True, exist_ok=True)
        Path(args.accepted).write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in manifest["records"]) + "\n",
            encoding="utf-8",
        )
    print(f"gates: accepted {manifest['accepted']}/{manifest['total']} records")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
