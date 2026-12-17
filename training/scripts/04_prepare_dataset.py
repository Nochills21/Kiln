#!/usr/bin/env python3
"""Prepare the final Kiln SFT/DPO datasets.

Pipeline:
  load canonical JSONL -> validate -> scrub -> exact/near dedupe -> token filter
  -> weighted mix -> deterministic train/val split -> canonical + ShareGPT JSONL

A manifest records every drop reason and the exact input/config hashes, so a
training run is reproducible.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None

TRAINING = Path(__file__).resolve().parents[1]
if str(TRAINING) not in sys.path:
    sys.path.insert(0, str(TRAINING))

from schemas.trajectory import (  # noqa: E402
    ChatMessage,
    DPORecord,
    SFTRecord,
    dedupe_records,
    scrub_action,
    scrub_blueprint,
    scrub_text,
)
from scripts.corpus_gate import (  # noqa: E402
    DEFAULT_CORPUS,
    DEFAULT_MANIFEST,
    CorpusGate,
    payload_pair,
    verified_corpus_messages,
)

DEFAULT_OPEN_SYSTEM = (
    "You are a precise senior software engineer. Produce complete, runnable code "
    "and explain only what the user needs to apply it."
)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def iter_jsonl(path: Path) -> Iterable[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                value = json.loads(line)
            except json.JSONDecodeError:
                yield {"__parse_error__": f"{path}:{line_number}"}
                continue
            if isinstance(value, dict):
                yield value


def scrub_value(value: Any) -> Any:
    if isinstance(value, str):
        return scrub_text(value)
    if isinstance(value, list):
        return [scrub_value(item) for item in value]
    if isinstance(value, dict):
        return {key: scrub_value(item) for key, item in value.items()}
    return value


def normalize_sft(payload: dict[str, Any], *, source: str, open_system: str) -> SFTRecord:
    if payload.get("schema_version") == "kiln.sft.v1":
        record = SFTRecord.model_validate(payload)
    else:
        messages = [ChatMessage.model_validate(item) for item in payload.get("messages") or []]
        if not messages:
            raise ValueError("no messages")
        if not any(message.role == "system" for message in messages):
            messages.insert(0, ChatMessage(role="system", content=open_system))
        record = SFTRecord(
            id=str(payload.get("id") or sha256_text(json.dumps(payload, sort_keys=True))[:16]),
            source=source,
            task="unknown",
            messages=messages,
            metadata={
                **(payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}),
                "normalized_from": "open",
            },
        )
    return record.model_copy(
        update={
            "source": source,
            "messages": [
                message.model_copy(
                    update={
                        "content": scrub_text(message.content),
                        "actions": [scrub_action(action) for action in message.actions],
                    }
                )
                for message in record.messages
            ],
            "actions": [scrub_action(action) for action in record.actions],
            "blueprint": scrub_blueprint(record.blueprint) if record.blueprint else None,
            "metadata": scrub_value(record.metadata),
        }
    )


def normalize_dpo(payload: dict[str, Any], *, source: str, open_system: str) -> DPORecord:
    if payload.get("schema_version") == "kiln.dpo.v1":
        record = DPORecord.model_validate(payload)
    else:
        prompt = payload.get("prompt")
        if isinstance(prompt, list):
            prompt_messages = [ChatMessage.model_validate(item) for item in prompt]
        else:
            prompt_messages = [ChatMessage(role="user", content=str(prompt or ""))]
        if not any(message.role == "system" for message in prompt_messages):
            prompt_messages.insert(0, ChatMessage(role="system", content=open_system))
        chosen_value = payload.get("chosen")
        rejected_value = payload.get("rejected")
        chosen = (
            ChatMessage.model_validate(chosen_value)
            if isinstance(chosen_value, dict)
            else ChatMessage(role="assistant", content=str(chosen_value or ""))
        )
        rejected = (
            ChatMessage.model_validate(rejected_value)
            if isinstance(rejected_value, dict)
            else ChatMessage(role="assistant", content=str(rejected_value or ""))
        )
        record = DPORecord(
            id=str(payload.get("id") or sha256_text(json.dumps(payload, sort_keys=True))[:16]),
            source=source,
            prompt=prompt_messages,
            chosen=chosen,
            rejected=rejected,
            reason=str(payload.get("reason") or "open_preference"),
            metadata=payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {},
        )
    return record.model_copy(
        update={
            "source": source,
            "prompt": [
                message.model_copy(update={"content": scrub_text(message.content)}) for message in record.prompt
            ],
            "chosen": record.chosen.model_copy(update={"content": scrub_text(record.chosen.content)}),
            "rejected": record.rejected.model_copy(update={"content": scrub_text(record.rejected.content)}),
            "metadata": scrub_value(record.metadata),
        }
    )


def sft_text(record: SFTRecord) -> str:
    return "\n".join(f"{message.role}: {message.content}" for message in record.messages)


def dpo_text(record: DPORecord) -> str:
    return "\n".join(
        [*(f"{message.role}: {message.content}" for message in record.prompt), f"chosen: {record.chosen.content}"]
    )


def token_counter(name: str | None):
    if name:
        try:
            from transformers import AutoTokenizer
        except ImportError as error:
            raise SystemExit(f"transformers is required for --tokenizer: {error}") from error
        tokenizer = AutoTokenizer.from_pretrained(name, trust_remote_code=False)

        def count(value: str) -> int:
            return len(tokenizer.encode(value, add_special_tokens=False))

        return count, name
    # Conservative estimate when no tokenizer is available: ~4 chars/token,
    # minimum one token for non-empty text.
    def estimate(value: str) -> int:
        return max(1, math.ceil(len(value) / 4)) if value.strip() else 0

    return estimate, "chars_div_4"


def token_stats(values: list[int]) -> dict[str, Any]:
    if not values:
        return {"count": 0, "mean": 0, "p50": 0, "p95": 0, "max": 0}
    ordered = sorted(values)
    return {
        "count": len(values),
        "mean": round(sum(values) / len(values), 1),
        "p50": ordered[len(ordered) // 2],
        "p95": ordered[min(len(ordered) - 1, math.ceil(len(ordered) * 0.95) - 1)],
        "max": ordered[-1],
    }


def allocate(available: dict[str, int], weights: dict[str, float], total: int) -> dict[str, int]:
    """Allocate a total across sources by weight, capped by availability."""
    total = min(total, sum(available.values()))
    if total <= 0:
        return {key: 0 for key in available}
    active = {key: max(0.0, weights.get(key, 0.0)) for key in available if available[key] > 0}
    if not active or sum(active.values()) == 0:
        active = {key: 1.0 for key in available if available[key] > 0}
    allocation = {key: 0 for key in available}
    remaining = total
    while remaining > 0 and active:
        weight_sum = sum(active.values())
        progressed = False
        for key in list(active):
            share = max(0, int(math.floor(remaining * active[key] / weight_sum)))
            take = min(share, available[key] - allocation[key])
            if take > 0:
                allocation[key] += take
                remaining -= take
                progressed = True
            if allocation[key] >= available[key]:
                active.pop(key, None)
        if not progressed:
            # Give one remaining slot to the largest unsatisfied source.
            key = max(active, key=lambda item: (available[item] - allocation[item], active[item]))
            allocation[key] += 1
            remaining -= 1
            if allocation[key] >= available[key]:
                active.pop(key, None)
    return allocation


def split_records(records: list[Any], fraction: float, seed: int) -> tuple[list[Any], list[Any]]:
    if not records:
        return [], []
    shuffled = list(records)
    random.Random(seed).shuffle(shuffled)
    if fraction <= 0:
        return shuffled, []
    count = max(1, int(round(len(shuffled) * fraction)))
    count = min(count, len(shuffled))
    if len(shuffled) - count < 1:
        count = max(0, len(shuffled) - 1)
    return shuffled[count:], shuffled[:count]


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
    temporary.replace(path)
    return count, digest.hexdigest()


def load_config(path: Path) -> dict[str, Any]:
    if yaml is None:
        raise SystemExit("PyYAML is required: pip install -r requirements.txt")
    with path.open("r", encoding="utf-8") as handle:
        data = yaml.safe_load(handle) or {}
    if not isinstance(data, dict):
        raise SystemExit(f"{path} must contain a YAML object")
    return data


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=TRAINING / "configs/dataset_mix.yaml")
    parser.add_argument("--input", action="append", type=Path, default=[], help="override: SFT file or dir")
    parser.add_argument("--dpo-input", action="append", type=Path, default=[], help="extra DPO file or dir")
    parser.add_argument("--out-dir", type=Path, default=TRAINING / "data/processed")
    parser.add_argument("--max-samples", type=int, default=None)
    parser.add_argument("--val-fraction", type=float, default=None)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--max-seq-len", type=int, default=None)
    parser.add_argument("--tokenizer", default=None, help="HF tokenizer name/path; estimates chars/4 otherwise")
    parser.add_argument("--no-near-dedupe", action="store_true")
    parser.add_argument("--open-system-prompt", default=None)
    parser.add_argument(
        "--corpus-manifest",
        type=Path,
        default=DEFAULT_MANIFEST,
        help="model/corpus-verification.json; unreviewed corpus pairs are always dropped",
    )
    args = parser.parse_args()

    config = load_config(args.config)
    seed = args.seed if args.seed is not None else int(config.get("seed", 42))
    val_fraction = (
        args.val_fraction if args.val_fraction is not None else float(config.get("val_fraction", 0.05))
    )
    max_seq_len = args.max_seq_len or int(config.get("max_seq_len", 8192))
    min_tokens = int(config.get("min_tokens", 24))
    max_tokens = min(max_seq_len, int(config.get("max_tokens", max_seq_len)))
    dedupe_config = config.get("dedupe") or {}
    threshold = float(dedupe_config.get("near_duplicate_jaccard", 0.9))
    near_dedupe = not args.no_near_dedupe and bool(dedupe_config.get("enabled", True))
    open_system = args.open_system_prompt or config.get("open_system_prompt") or DEFAULT_OPEN_SYSTEM
    sources_config = config.get("sources") or {}
    if not isinstance(sources_config, dict) or not sources_config:
        raise SystemExit("config.sources must define at least one source")

    # The corpus gate is not optional: an unreviewed Kiln corpus pair must not
    # reach a training file, whichever source it arrives through.
    if not args.corpus_manifest.is_file():
        raise SystemExit(f"corpus manifest not found: {args.corpus_manifest} (run `npm run corpus:tag`)")
    gate = CorpusGate.load(args.corpus_manifest)

    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    # Build the source -> paths plan. --input overrides paths for a single
    # "override" source while retaining configured weights if present.
    plans: dict[str, list[Path]] = {}
    corpus_sources: dict[str, Path] = {}
    weights: dict[str, float] = {}
    priorities: dict[str, int] = {}
    for name, spec in sources_config.items():
        spec = spec if isinstance(spec, dict) else {}
        if spec.get("type") == "kiln_corpus":
            corpus = spec.get("corpus")
            corpus_path = (
                DEFAULT_CORPUS if not corpus else Path(corpus) if Path(corpus).is_absolute() else TRAINING / corpus
            )
            corpus_sources[name] = corpus_path
        paths = spec.get("paths") or []
        plans[name] = [Path(item) if Path(item).is_absolute() else TRAINING / item for item in paths]
        weights[name] = float(spec.get("weight", 1.0))
        priorities[name] = int(spec.get("priority", 0))
    if args.input:
        corpus_sources = {}
        plans = {"override": []}
        for item in args.input:
            if item.is_dir():
                plans["override"].extend(sorted(item.glob("*.jsonl")))
            else:
                plans["override"].append(item)
        weights = {"override": 1.0}
        priorities = {"override": 100}

    sft_records: list[SFTRecord] = []
    dpo_records: list[DPORecord] = []
    drops: dict[str, int] = {}
    file_hashes: dict[str, str] = {}
    source_counts: dict[str, int] = {}

    def drop(reason: str, count: int = 1) -> None:
        drops[reason] = drops.get(reason, 0) + count

    def gated(payload: dict[str, Any]) -> bool:
        pair = payload_pair(payload)
        if pair is not None and gate.blocks(*pair):
            drop("unverified_corpus_pair")
            return True
        return False

    def source_payloads(name: str, paths: list[Path]) -> Iterable[dict[str, Any]]:
        if name in corpus_sources:
            corpus_path = corpus_sources[name]
            if not corpus_path.is_file():
                drop("missing_input_file")
            else:
                file_hashes[str(corpus_path)] = sha256_file(corpus_path)
                yield from verified_corpus_messages(corpus_path, args.corpus_manifest)
        for path in paths:
            if not path.is_file():
                drop("missing_input_file")
                continue
            file_hashes[str(path)] = sha256_file(path)
            yield from iter_jsonl(path)

    for name, paths in plans.items():
        for payload in source_payloads(name, paths):
            if "__parse_error__" in payload:
                drop("invalid_jsonl")
                continue
            if gated(payload):
                continue
            kind = payload.get("kind")
            try:
                if kind == "dpo" or (payload.get("chosen") and payload.get("rejected")):
                    record = normalize_dpo(payload, source=name, open_system=open_system)
                    dpo_records.append(record)
                else:
                    record = normalize_sft(payload, source=name, open_system=open_system)
                    sft_records.append(record)
                source_counts[name] = source_counts.get(name, 0) + 1
            except Exception as error:
                drop(f"schema:{type(error).__name__}")

    # DPO files are configured separately from SFT sources. Load them after
    # the source pass, skipping files already read through a source path.
    dpo_config = config.get("dpo") or {}
    dpo_paths: list[Path] = []
    for item in dpo_config.get("paths") or []:
        dpo_paths.append(Path(item) if Path(item).is_absolute() else TRAINING / item)
    for item in args.dpo_input:
        if item.is_dir():
            dpo_paths.extend(sorted(item.glob("*.jsonl")))
        else:
            dpo_paths.append(item)
    dpo_source = str(dpo_config.get("source") or "dpo")
    for path in dpo_paths:
        if not path.is_file():
            drop("missing_dpo_file")
            continue
        if str(path) in file_hashes:
            continue
        file_hashes[str(path)] = sha256_file(path)
        for payload in iter_jsonl(path):
            if "__parse_error__" in payload:
                drop("invalid_dpo_jsonl")
                continue
            if gated(payload):
                continue
            try:
                dpo_records.append(normalize_dpo(payload, source=dpo_source, open_system=open_system))
                source_counts[dpo_source] = source_counts.get(dpo_source, 0) + 1
            except Exception as error:
                drop(f"dpo_schema:{type(error).__name__}")

    # Highest-priority sources win exact/near duplicates.
    priority = {name: priorities.get(name, 0) for name in plans}
    sft_records.sort(key=lambda record: priority.get(record.source, 0), reverse=True)
    if not near_dedupe:
        seen: set[str] = set()
        kept_sft: list[SFTRecord] = []
        for record in sft_records:
            key = sha256_text(sft_text(record))
            if key in seen:
                drop("exact_duplicate")
                continue
            seen.add(key)
            kept_sft.append(record)
        sft_records = kept_sft
    else:
        sft_records, dropped = dedupe_records(sft_records, text_fn=sft_text, threshold=threshold)
        for item in dropped:
            drop(f"dedupe:{item['reason']}")

    dpo_records, dropped_dpo = dedupe_records(dpo_records, text_fn=dpo_text, threshold=0.995)
    for item in dropped_dpo:
        drop(f"dpo_dedupe:{item['reason']}")
    max_pairs = dpo_config.get("max_pairs")
    if isinstance(max_pairs, int) and max_pairs > 0:
        dpo_records = dpo_records[:max_pairs]

    count_tokens, tokenizer_name = token_counter(args.tokenizer)
    sft_lengths: list[int] = []
    kept_sft = []
    for record in sft_records:
        length = count_tokens(sft_text(record))
        if length < min_tokens:
            drop("too_short")
            continue
        if length > max_tokens:
            drop("too_long")
            continue
        sft_lengths.append(length)
        kept_sft.append(record)
    sft_records = kept_sft

    dpo_lengths: list[int] = []
    kept_dpo = []
    for record in dpo_records:
        length = count_tokens(dpo_text(record))
        if length < min_tokens:
            drop("dpo_too_short")
            continue
        if length > max_tokens:
            drop("dpo_too_long")
            continue
        dpo_lengths.append(length)
        kept_dpo.append(record)
    dpo_records = kept_dpo

    available = {name: sum(1 for record in sft_records if record.source == name) for name in plans}
    total = args.max_samples if args.max_samples is not None else sum(available.values())
    allocation = allocate(available, weights, total)
    mixed: list[SFTRecord] = []
    for name in plans:
        pool = [record for record in sft_records if record.source == name]
        random.Random(seed ^ (hash(name) & 0xFFFF)).shuffle(pool)
        mixed.extend(pool[: allocation.get(name, 0)])
    random.Random(seed).shuffle(mixed)

    train, val = split_records(mixed, val_fraction, seed)
    dpo_train, dpo_val = split_records(dpo_records, val_fraction, seed)

    outputs: dict[str, dict[str, Any]] = {}
    for filename, rows in (
        ("train.jsonl", [record.model_dump(mode="json") for record in train]),
        ("val.jsonl", [record.model_dump(mode="json") for record in val]),
        ("train_sharegpt.jsonl", [record.to_sharegpt() for record in train]),
        ("val_sharegpt.jsonl", [record.to_sharegpt() for record in val]),
        ("dpo_train.jsonl", [record.to_sharegpt() for record in dpo_train]),
        ("dpo_val.jsonl", [record.to_sharegpt() for record in dpo_val]),
    ):
        count, digest = write_jsonl(out_dir / filename, rows)
        outputs[filename] = {"count": count, "sha256": digest}

    manifest = {
        "created_at": utc_now(),
        "config": str(args.config),
        "config_sha256": sha256_file(args.config),
        "inputs": file_hashes,
        "tokenizer": tokenizer_name,
        "limits": {"max_seq_len": max_seq_len, "min_tokens": min_tokens, "max_tokens": max_tokens},
        "counts": {
            "sft_total": len(sft_records),
            "sft_mixed": len(mixed),
            "train": len(train),
            "val": len(val),
            "dpo_total": len(dpo_records),
            "dpo_train": len(dpo_train),
            "dpo_val": len(dpo_val),
        },
        "allocation": allocation,
        "source_available": available,
        "source_counts": source_counts,
        "drops": drops,
        "token_stats": {"sft": token_stats(sft_lengths), "dpo": token_stats(dpo_lengths)},
        "outputs": outputs,
        "dedupe_threshold": threshold,
        "corpus_gate": {
            "manifest": str(args.corpus_manifest),
            "manifest_sha256": sha256_file(args.corpus_manifest),
            "verified_pairs": len(gate.verified_exact),
            "blocked_pairs": len(gate.blocked_exact),
        },
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    def registry_path(filename: str) -> str:
        resolved = (out_dir / filename).resolve()
        try:
            return resolved.relative_to(TRAINING.resolve()).as_posix()
        except ValueError:
            return resolved.as_posix()

    dataset_info = {
        "kiln_sft_train": {
            "file_name": registry_path("train_sharegpt.jsonl"),
            "formatting": "sharegpt",
            "columns": {"messages": "conversations"},
        },
        "kiln_sft_val": {
            "file_name": registry_path("val_sharegpt.jsonl"),
            "formatting": "sharegpt",
            "columns": {"messages": "conversations"},
        },
        "kiln_dpo_train": {
            "file_name": registry_path("dpo_train.jsonl"),
            "formatting": "sharegpt",
            "columns": {"messages": "conversations", "chosen": "chosen", "rejected": "rejected"},
        },
        "kiln_dpo_val": {
            "file_name": registry_path("dpo_val.jsonl"),
            "formatting": "sharegpt",
            "columns": {"messages": "conversations", "chosen": "chosen", "rejected": "rejected"},
        },
    }
    (out_dir / "dataset_info.json").write_text(json.dumps(dataset_info, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest["counts"], indent=2))
    print(json.dumps(manifest["drops"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
