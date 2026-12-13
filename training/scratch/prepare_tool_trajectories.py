"""Validate and curate human-reviewed Kiln tool-use trajectories from JSONL."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from training.schemas.tool_trajectory import prepare_trajectories


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()

    report = prepare_trajectories(args.input, args.output)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(
        f"Kiln tool trajectories: {report['accepted']} accepted, "
        f"{report['rejected']} rejected, {report['duplicates']} duplicates."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
