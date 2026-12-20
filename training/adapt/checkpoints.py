"""Checkpoint registry with explicit approval, regression gate and rollback."""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REGISTRY_SCHEMA = "kiln.checkpoint-registry.v1"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def empty_registry() -> dict[str, Any]:
    return {"schema": REGISTRY_SCHEMA, "active": None, "checkpoints": []}


def load_registry(path: Path) -> dict[str, Any]:
    if not path.exists():
        return empty_registry()
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schema") != REGISTRY_SCHEMA:
        raise ValueError("unsupported checkpoint registry schema")
    return data


def save_registry(path: Path, registry: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(registry, indent=2) + "\n", encoding="utf-8")


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def register_checkpoint(registry: dict[str, Any], name: str, path: Path, *, base_revision: str, stage: str) -> dict[str, Any]:
    if not path.exists():
        raise ValueError(f"checkpoint path does not exist: {path}")
    if any(entry["name"] == name for entry in registry["checkpoints"]):
        raise ValueError(f"checkpoint already registered: {name}")
    entry = {
        "name": name,
        "stage": stage,
        "path": str(path),
        "base_revision": base_revision,
        "status": "candidate",
        "registered_at": _now(),
        "files": sorted(str(p.relative_to(path)) for p in path.rglob("*") if p.is_file())[:200],
    }
    registry["checkpoints"].append(entry)
    return entry


def approve_checkpoint(
    registry: dict[str, Any],
    name: str,
    eval_report: dict[str, Any],
    *,
    max_regression: float = 0.02,
) -> dict[str, Any]:
    """Promote a candidate only with a passing evaluation and no regression."""
    entry = next((c for c in registry["checkpoints"] if c["name"] == name), None)
    if entry is None:
        raise ValueError(f"unknown checkpoint: {name}")
    if eval_report.get("status") != "measured":
        raise ValueError("approval requires a measured evaluation report")
    if eval_report.get("gate_passed") is not True:
        raise ValueError("evaluation gate did not pass")
    baseline = eval_report.get("baseline_overall")
    candidate = eval_report.get("overall")
    if not isinstance(baseline, (int, float)) or not isinstance(candidate, (int, float)):
        raise ValueError("evaluation report needs overall and baseline_overall scores")
    if candidate + max_regression < baseline:
        raise ValueError(
            f"regression beyond tolerance: candidate {candidate} < baseline {baseline} - {max_regression}"
        )
    previous = registry.get("active")
    entry["status"] = "approved"
    entry["approved_at"] = _now()
    entry["previous_active"] = previous
    entry["evaluation"] = {
        "overall": candidate,
        "baseline_overall": baseline,
        "suite_sha256": eval_report.get("suite_sha256"),
        "model": eval_report.get("model"),
    }
    registry["active"] = name
    return entry


def rollback(registry: dict[str, Any], name: str | None = None) -> str | None:
    if registry.get("active") is None:
        raise ValueError("no active checkpoint to roll back")
    active = next(c for c in registry["checkpoints"] if c["name"] == registry["active"])
    target = name if name is not None else active.get("previous_active")
    if target is None:
        raise ValueError("no previous checkpoint to roll back to")
    if not any(c["name"] == target for c in registry["checkpoints"]):
        raise ValueError(f"unknown rollback target: {target}")
    registry["active"] = target
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiln checkpoint registry")
    parser.add_argument("--registry", default="training/adapt/checkpoints.json")
    parser.add_argument("command", choices=["list", "register", "approve", "rollback"])
    parser.add_argument("--name")
    parser.add_argument("--path")
    parser.add_argument("--base-revision")
    parser.add_argument("--stage", default="sft")
    parser.add_argument("--report")
    parser.add_argument("--target")
    args = parser.parse_args()
    registry_path = Path(args.registry)
    registry = load_registry(registry_path)
    if args.command == "register":
        if not (args.name and args.path and args.base_revision):
            raise SystemExit("register needs --name --path --base-revision")
        register_checkpoint(registry, args.name, Path(args.path), base_revision=args.base_revision, stage=args.stage)
    elif args.command == "approve":
        if not (args.name and args.report):
            raise SystemExit("approve needs --name --report")
        approve_checkpoint(registry, args.name, json.loads(Path(args.report).read_text(encoding="utf-8")))
    elif args.command == "rollback":
        rollback(registry, args.target)
    save_registry(registry_path, registry)
    print(json.dumps({"active": registry.get("active"), "checkpoints": len(registry["checkpoints"])}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
