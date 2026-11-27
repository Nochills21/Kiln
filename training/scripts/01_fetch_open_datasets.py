#!/usr/bin/env python3
"""Fetch and normalize open coding/DPO datasets.

The output is canonical JSONL consumed by 04_prepare_dataset.py:

  {"kind":"sft","id","source","messages":[{"role":"user",...},{"role":"assistant",...}],"metadata":{...}}
  {"kind":"dpo","id","source","prompt":[{"role":"user",...}],"chosen":"...","rejected":"...","metadata":{...}}

Streaming is used so a 75k-row dataset does not need to fit in memory. Field
names vary by dataset; this script maps known aliases and records every skipped
row in the manifest instead of silently dropping it.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

try:
    import yaml
except ImportError:  # pragma: no cover - requirements installs PyYAML
    yaml = None


DEFAULT_SOURCES = [
    {
        "name": "HuggingFaceH4/CodeAlpaca_20K",
        "split": "train",
        "kind": "sft",
        "language_field": "language",
    },
    {
        "name": "microsoft/CodeXGLUE",
        "config": "code-refinement",
        "split": "train",
        "kind": "sft",
    },
]

INSTRUCTION_FIELDS = ("instruction", "prompt", "question", "problem", "task", "query")
INPUT_FIELDS = ("input", "context", "system", "source")
OUTPUT_FIELDS = ("output", "response", "completion", "answer", "solution", "chosen", "completion_text")
LANGUAGE_FIELDS = ("language", "lang", "programming_language", "language_name")
PROMPT_FIELDS = ("prompt", "question", "instruction", "query", "input")
CHOSEN_FIELDS = ("chosen", "chosen_response", "chosen_completion", "accepted", "preferred")
REJECTED_FIELDS = ("rejected", "rejected_response", "rejected_completion", "refused", "dispreferred")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def pick(record: dict[str, Any], fields: Iterable[str], default: Any = None) -> Any:
    for field in fields:
        if field in record and record[field] not in (None, ""):
            return record[field]
    return default


def stringify(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(stringify(item) for item in value if item is not None)
    if isinstance(value, dict):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def record_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def stable_id(source: str, split: str, index: int, prompt: str) -> str:
    return f"{source}:{split}:{index}:{record_hash(prompt)[:12]}"


def load_yaml(path: Path) -> dict[str, Any]:
    if yaml is None:
        raise SystemExit("PyYAML is required: pip install -r requirements.txt")
    with path.open("r", encoding="utf-8") as handle:
        data = yaml.safe_load(handle) or {}
    if not isinstance(data, dict):
        raise SystemExit(f"{path} must contain a YAML object")
    return data


def normalize_sft(record: dict[str, Any], *, source: str, split: str, index: int) -> dict[str, Any] | None:
    messages = record.get("messages")
    if isinstance(messages, list) and messages:
        normalized_messages = []
        for message in messages:
            if not isinstance(message, dict):
                continue
            role = str(message.get("role", "")).lower()
            content = stringify(message.get("content", message.get("value", "")))
            if role in {"system", "user", "assistant"} and content.strip():
                normalized_messages.append({"role": role, "content": content})
        if len(normalized_messages) >= 2 and normalized_messages[-1]["role"] == "assistant":
            prompt = "\n".join(
                message["content"] for message in normalized_messages if message["role"] == "user"
            )
            return {
                "kind": "sft",
                "id": stable_id(source, split, index, prompt),
                "source": source,
                "messages": normalized_messages,
                "metadata": {"dataset": source, "split": split, "row": index, "language": pick(record, LANGUAGE_FIELDS)},
            }

    prompt = stringify(pick(record, INSTRUCTION_FIELDS, ""))
    context = stringify(pick(record, INPUT_FIELDS, ""))
    completion = stringify(pick(record, OUTPUT_FIELDS, ""))
    if not prompt.strip() or not completion.strip():
        return None
    user = f"{prompt}\n\n{context}".strip() if context.strip() else prompt.strip()
    if not user:
        return None
    return {
        "kind": "sft",
        "id": stable_id(source, split, index, user),
        "source": source,
        "messages": [
            {"role": "user", "content": user},
            {"role": "assistant", "content": completion.strip()},
        ],
        "metadata": {
            "dataset": source,
            "split": split,
            "row": index,
            "language": pick(record, LANGUAGE_FIELDS),
        },
    }


def normalize_dpo(record: dict[str, Any], *, source: str, split: str, index: int) -> dict[str, Any] | None:
    prompt = stringify(pick(record, PROMPT_FIELDS, ""))
    chosen = stringify(pick(record, CHOSEN_FIELDS, ""))
    rejected = stringify(pick(record, REJECTED_FIELDS, ""))
    if not prompt.strip() or not chosen.strip() or not rejected.strip():
        return None
    if chosen.strip() == rejected.strip():
        return None
    return {
        "kind": "dpo",
        "id": stable_id(source, split, index, prompt),
        "source": source,
        "prompt": [{"role": "user", "content": prompt.strip()}],
        "chosen": chosen.strip(),
        "rejected": rejected.strip(),
        "metadata": {"dataset": source, "split": split, "row": index},
    }


def language_allowed(record: dict[str, Any], allowed: set[str] | None) -> bool:
    if not allowed:
        return True
    value = pick(record, LANGUAGE_FIELDS, None)
    if value is None:
        return True
    return str(value).strip().lower() in allowed


def iter_source(
    source: dict[str, Any],
    *,
    limit: int | None,
    allowed_languages: set[str] | None,
) -> tuple[Iterable[dict[str, Any]], dict[str, Any]]:
    try:
        from datasets import load_dataset
    except ImportError as error:
        raise SystemExit(f"datasets is required: pip install -r requirements.txt ({error})") from error

    name = str(source["name"])
    split = str(source.get("split", "train"))
    kind = str(source.get("kind", "sft")).lower()
    config = source.get("config")
    kwargs: dict[str, Any] = {"split": split, "streaming": True}
    if config:
        kwargs["name"] = config
    dataset = load_dataset(name, **kwargs)
    stats = {"requested": 0, "kept": 0, "skipped": 0, "language_skipped": 0, "kind": kind}

    def rows() -> Iterable[dict[str, Any]]:
        for index, record in enumerate(dataset):
            if limit is not None and stats["requested"] >= limit:
                break
            stats["requested"] += 1
            if not isinstance(record, dict):
                stats["skipped"] += 1
                continue
            if not language_allowed(record, allowed_languages):
                stats["language_skipped"] += 1
                continue
            normalized = (
                normalize_dpo(record, source=name, split=split, index=index)
                if kind == "dpo"
                else normalize_sft(record, source=name, split=split, index=index)
            )
            if normalized is None:
                stats["skipped"] += 1
                continue
            stats["kept"] += 1
            yield normalized

    return rows(), stats


def write_jsonl(path: Path, rows: Iterable[dict[str, Any]]) -> tuple[int, str]:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    digest = hashlib.sha256()
    count = 0
    with temporary.open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            line = json.dumps(row, ensure_ascii=False, sort_keys=True)
            handle.write(line + "\n")
            digest.update((line + "\n").encode("utf-8"))
            count += 1
    os.replace(temporary, path)
    return count, digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, help="YAML with a datasets: list")
    parser.add_argument("--dataset", action="append", default=[], help="name[:split[:kind]] override")
    parser.add_argument("--out", type=Path, default=Path("data/open/open_sft.jsonl"))
    parser.add_argument("--dpo-out", type=Path, default=Path("data/open/open_dpo.jsonl"))
    parser.add_argument("--manifest", type=Path, default=Path("data/open/manifest.json"))
    parser.add_argument("--max-per-dataset", type=int, default=5_000)
    parser.add_argument("--limit", type=int, default=None, help="global row cap after normalization")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--languages", default="", help="comma-separated allowed language labels")
    args = parser.parse_args()

    random.seed(args.seed)
    config = load_yaml(args.config) if args.config else {}
    sources = list(config.get("datasets") or DEFAULT_SOURCES)
    for spec in args.dataset:
        parts = spec.split(":")
        sources.append(
            {
                "name": parts[0],
                "split": parts[1] if len(parts) > 1 and parts[1] else "train",
                "kind": parts[2] if len(parts) > 2 and parts[2] else "sft",
            }
        )
    allowed = {item.strip().lower() for item in args.languages.split(",") if item.strip()} or None

    sft: list[dict[str, Any]] = []
    dpo: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    source_stats: dict[str, Any] = {}
    seen_prompts: set[str] = set()

    for source in sources:
        name = str(source.get("name", "")).strip()
        if not name:
            continue
        try:
            rows, stats = iter_source(source, limit=args.max_per_dataset, allowed_languages=allowed)
            for row in rows:
                prompt_key = json.dumps(
                    row.get("messages") or row.get("prompt"), ensure_ascii=False, sort_keys=True
                )
                if prompt_key in seen_prompts:
                    stats["skipped"] += 1
                    continue
                seen_prompts.add(prompt_key)
                (dpo if row["kind"] == "dpo" else sft).append(row)
                if args.limit is not None and len(sft) + len(dpo) >= args.limit:
                    break
            source_stats[name] = stats
        except Exception as error:  # a missing/gated dataset should not stop the rest
            errors.append({"dataset": name, "error": f"{type(error).__name__}: {error}"})
            source_stats[name] = {"error": str(error)}
        if args.limit is not None and len(sft) + len(dpo) >= args.limit:
            break

    sft_count, sft_hash = write_jsonl(args.out, sft)
    dpo_count, dpo_hash = write_jsonl(args.dpo_out, dpo)
    manifest = {
        "created_at": utc_now(),
        "config": str(args.config) if args.config else None,
        "sources": source_stats,
        "errors": errors,
        "counts": {"sft": sft_count, "dpo": dpo_count},
        "files": {
            str(args.out): {"count": sft_count, "sha256": sft_hash},
            str(args.dpo_out): {"count": dpo_count, "sha256": dpo_hash},
        },
    }
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(manifest["counts"], indent=2))
    if errors:
        print(f"{len(errors)} dataset(s) failed; see {args.manifest}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
