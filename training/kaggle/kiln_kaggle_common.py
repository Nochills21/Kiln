"""Shared pure-stdlib helpers for the Kiln Kaggle notebook and local export.

Only the standard library is imported at module level so that plans and data
formatting can be tested on a CPU-only machine. Tokenizer/torch/peft imports
happen inside the functions that need them.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TIERS = Path(__file__).resolve().parent / "tiers.json"
IM_START = "<|im_start|>"
IM_END = "<|im_end|>"


def load_jsonl(path: Path | str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def load_tiers(path: Path | str = DEFAULT_TIERS) -> dict[str, Any]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("schema") != "kiln.kaggle-tiers.v1":
        raise ValueError("unsupported tiers schema")
    if not isinstance(data.get("tiers"), dict) or not data["tiers"]:
        raise ValueError("tiers.json has no tiers")
    return data


def get_tier(tier_key: str, path: Path | str = DEFAULT_TIERS) -> dict[str, Any]:
    tiers = load_tiers(path)["tiers"]
    if tier_key not in tiers:
        raise KeyError(f"unknown tier {tier_key!r}; known: {', '.join(sorted(tiers))}")
    tier = tiers[tier_key]
    base = tier["base"]
    if base["id"] != "Qwen/Qwen3-14B-Base":
        return tier
    # The main tier must match the pinned manifest in the repository.
    manifest = json.loads((ROOT / "model" / "manifest.json").read_text(encoding="utf-8"))
    if base["id"] != manifest["base"]["id"] or base["revision"] != manifest["base"]["revision"]:
        raise ValueError("main tier no longer matches model/manifest.json")
    return tier


def sha256_file(path: Path | str) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_data_index(root: Path | str) -> dict[str, Any]:
    """Write data-index.json (file sizes and hashes) for the Kaggle dataset."""
    root = Path(root)
    files = []
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        rel = path.relative_to(root).as_posix()
        if rel in {"data-index.json", "dataset-metadata.json"}:
            continue
        files.append({"path": rel, "size": path.stat().st_size, "sha256": sha256_file(path)})
    index = {"schema": "kiln.kaggle-data-index.v1", "createdAt": datetime.now(timezone.utc).isoformat(), "files": files}
    (root / "data-index.json").write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    return index


def verify_data_index(root: Path | str) -> list[str]:
    """Return a list of mismatches against data-index.json (empty means OK)."""
    root = Path(root)
    problems: list[str] = []
    index_path = root / "data-index.json"
    if not index_path.is_file():
        return ["data-index.json missing"]
    index = json.loads(index_path.read_text(encoding="utf-8"))
    for entry in index.get("files", []):
        path = root / entry["path"]
        if not path.is_file():
            problems.append(f"missing: {entry['path']}")
            continue
        if path.stat().st_size != entry["size"]:
            problems.append(f"size mismatch: {entry['path']}")
        elif sha256_file(path) != entry["sha256"]:
            problems.append(f"sha256 mismatch: {entry['path']}")
    return problems


DATA_ROOT_MARKERS = ("training/kaggle/tiers.json", "model/manifest.json")
DATA_LISTING_LIMIT = 200


def is_data_root(path: Path | str) -> bool:
    """True when path holds the Kiln training data files (markers, not a name)."""
    root = Path(path)
    return all((root / marker).is_file() for marker in DATA_ROOT_MARKERS)


def list_input_tree(root: Path | str = "/kaggle/input", limit: int = DATA_LISTING_LIMIT) -> list[str]:
    """List what is under the Kaggle input folder for error messages."""
    root = Path(root)
    if not root.is_dir():
        return [f"{root} is not a directory"]
    entries: list[str] = []
    for item in root.rglob("*"):
        entries.append(item.relative_to(root).as_posix() + ("/" if item.is_dir() else ""))
        if len(entries) >= limit:
            entries.sort()
            entries.append(f"... list cut at {limit} entries")
            break
    return sorted(entries) or ["(empty)"]


def find_data_root(
    input_root: Path | str = "/kaggle/input",
    env_root: str | Path | None = None,
    extra_roots: tuple[Path | str, ...] = (),
) -> Path:
    """Find the Kiln data directory by its contents, not by its folder name.

    Searches under input_root for a folder holding training/kaggle/tiers.json
    and model/manifest.json at any depth. Then checks KILN_DATA_ROOT when set,
    then extra_roots. Raises FileNotFoundError listing what it found under
    input_root when nothing matches.
    """
    import os

    root = Path(input_root)
    candidates: list[Path] = []
    if root.is_dir():
        for marker in root.rglob("tiers.json"):
            if marker.parent.name == "kaggle" and marker.parents[1].name == "training":
                candidates.append(marker.parents[2])
    if env_root is None:
        env_root = os.environ.get("KILN_DATA_ROOT")
    if env_root:
        candidates.append(Path(env_root))
    candidates.extend(Path(p) for p in extra_roots)
    seen: set[Path] = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        if is_data_root(candidate):
            return candidate
    listing = "\n".join("  " + line for line in list_input_tree(root))
    raise FileNotFoundError(
        "Kiln data not found. Looked for a folder with training/kaggle/tiers.json and model/manifest.json "
        f"under {root} by contents, in KILN_DATA_ROOT when set, and in the current folder.\n"
        f"Found under {root}:\n{listing}\n"
        "Attach the private dataset with the Kiln training files (built with training/kaggle/prepare_kaggle_data.py) "
        "or set KILN_DATA_ROOT."
    )


def _encode(tokenizer: Any, text: str) -> list[int]:
    return list(tokenizer.encode(text, add_special_tokens=False))


def chatml_turn(role: str, content: str) -> str:
    return f"{IM_START}{role}\n{content}{IM_END}\n"


def chatml_prompt(user_content: str) -> str:
    """Prompt prefix that ends at the start of the assistant reply."""
    return f"{IM_START}user\n{user_content}{IM_END}\n{IM_START}assistant\n"


def encode_sft_example(messages: list[dict[str, str]], tokenizer: Any, max_length: int) -> dict[str, list[int]] | None:
    """Tokenize one conversation with ChatML and assistant-only labels.

    The assistant content and its closing ``<|im_end|>`` are trained on. User
    turns and headers are masked with -100. Returns None when truncation leaves
    no assistant token to learn from.
    """
    input_ids: list[int] = []
    labels: list[int] = []
    for message in messages:
        role = str(message.get("role", ""))
        content = str(message.get("content", ""))
        header = _encode(tokenizer, f"{IM_START}{role}\n")
        body = _encode(tokenizer, content)
        end = _encode(tokenizer, f"{IM_END}\n")
        input_ids.extend(header + body + end)
        if role == "assistant":
            labels.extend([-100] * len(header) + body + end)
        else:
            labels.extend([-100] * (len(header) + len(body) + len(end)))
    input_ids = input_ids[:max_length]
    labels = labels[:max_length]
    if not any(label != -100 for label in labels):
        return None
    return {"input_ids": input_ids, "labels": labels, "attention_mask": [1] * len(input_ids)}


def build_sft_dataset(records: list[dict[str, Any]], tokenizer: Any, max_length: int) -> tuple[list[dict[str, list[int]]], list[str]]:
    """Encode prepared SFT records, keeping the split in metadata.

    Returns (examples, skipped_ids). Each example carries ``split`` so the
    notebook can train on ``train`` and evaluate ``val``.
    """
    examples: list[dict[str, Any]] = []
    skipped: list[str] = []
    for record in records:
        encoded = encode_sft_example(record.get("messages", []), tokenizer, max_length)
        if encoded is None:
            skipped.append(str(record.get("id")))
            continue
        encoded["split"] = record.get("metadata", {}).get("split") or record.get("split") or "train"
        encoded["id"] = record.get("id")
        examples.append(encoded)
    return examples, skipped


def build_dpo_rows(pairs: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Turn prepared DPO pairs into ChatML prompt/chosen/rejected text rows."""
    rows: list[dict[str, str]] = []
    for pair in pairs:
        rows.append(
            {
                "id": str(pair.get("id", "")),
                "prompt": chatml_prompt(str(pair["prompt"])),
                "chosen": f"{pair['chosen']}{IM_END}\n",
                "rejected": f"{pair['rejected']}{IM_END}\n",
            }
        )
    return rows


def split_examples(examples: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    train = [e for e in examples if e.get("split") == "train"]
    val = [e for e in examples if e.get("split") == "val"]
    return train, val


def find_latest_checkpoint(*roots: Path | str) -> str | None:
    """Return the newest checkpoint-* directory across the given roots."""
    best: tuple[int, float, str] | None = None
    for root in roots:
        if not root:
            continue
        directory = Path(root)
        if not directory.is_dir():
            continue
        for child in directory.glob("checkpoint-*"):
            if not child.is_dir():
                continue
            suffix = child.name.split("checkpoint-")[-1]
            try:
                number = int(suffix)
            except ValueError:
                continue
            candidate = (number, child.stat().st_mtime, str(child))
            if best is None or candidate > best:
                best = candidate
    return best[2] if best else None


def make_sft_collator(pad_token_id: int) -> Any:
    """Build a padding collator for pre-tokenized SFT examples."""

    def collate(features: list[dict[str, Any]]) -> dict[str, Any]:
        import torch

        width = max(len(feature["input_ids"]) for feature in features)
        input_ids, labels, attention_mask = [], [], []
        for feature in features:
            pad = width - len(feature["input_ids"])
            input_ids.append(feature["input_ids"] + [pad_token_id] * pad)
            labels.append(feature["labels"] + [-100] * pad)
            attention_mask.append(feature["attention_mask"] + [0] * pad)
        return {
            "input_ids": torch.tensor(input_ids, dtype=torch.long),
            "labels": torch.tensor(labels, dtype=torch.long),
            "attention_mask": torch.tensor(attention_mask, dtype=torch.long),
        }

    return collate


def adapter_files_ok(adapter_dir: Path | str) -> list[str]:
    """Check an adapter directory has safetensors weights and no pickle files."""
    directory = Path(adapter_dir)
    problems: list[str] = []
    if not (directory / "adapter_config.json").is_file():
        problems.append("adapter_config.json missing")
    weights = list(directory.glob("adapter_model*.safetensors"))
    if not weights:
        problems.append("adapter_model*.safetensors missing (safetensors only; pickle checkpoints are refused)")
    forbidden = [
        p.name
        for pattern in ("*.bin", "*.pt", "*.pth", "*.pkl", "*.pickle", "*.ckpt")
        for p in directory.glob(pattern)
    ]
    if forbidden:
        problems.append(f"refused pickle-style files: {', '.join(sorted(set(forbidden)))}")
    return problems
