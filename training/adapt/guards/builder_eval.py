"""Deterministic evaluator for trusted Kiln builder-task fixtures.

This is an evaluation harness, not a security sandbox. Run it only inside an
OS/container sandbox when evaluating model-produced code or untrusted fixtures.
Commands are argv arrays and are never passed through a shell.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path, PurePosixPath
from typing import Any


MAX_TIMEOUT_SECONDS = 3600
MAX_CAPTURE_CHARS = 12000


def _safe_relative_path(value: Any, field: str) -> Path:
    if isinstance(value, Path):
        value = value.as_posix()
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} entries must be non-empty relative paths")
    posix = PurePosixPath(value)
    if posix.is_absolute() or any(part in {"", ".", ".."} for part in posix.parts):
        raise ValueError(f"{field} contains an unsafe path: {value!r}")
    if "\\" in value or ":" in value:
        raise ValueError(f"{field} contains an unsupported path: {value!r}")
    return Path(*posix.parts)


def validate_case(case: Any) -> dict[str, Any]:
    if not isinstance(case, dict):
        raise ValueError("each task must be a JSON object")
    task_id = case.get("id")
    if not isinstance(task_id, str) or not task_id.strip():
        raise ValueError("task id must be a non-empty string")
    fixture = _safe_relative_path(case.get("fixture"), "fixture")
    commands = case.get("commands")
    if not isinstance(commands, list) or not commands:
        raise ValueError(f"{task_id}: commands must be a non-empty array")
    clean_commands: list[list[str]] = []
    for index, command in enumerate(commands):
        if not isinstance(command, list) or not command:
            raise ValueError(f"{task_id}: command {index} must be a non-empty argv array")
        if any(not isinstance(arg, str) or not arg for arg in command):
            raise ValueError(f"{task_id}: command {index} contains an invalid argument")
        clean_commands.append(command)
    required = case.get("required_files", [])
    if not isinstance(required, list):
        raise ValueError(f"{task_id}: required_files must be an array")
    required_paths = [_safe_relative_path(item, "required_files") for item in required]
    timeout = case.get("timeout_seconds", 120)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)):
        raise ValueError(f"{task_id}: timeout_seconds must be numeric")
    if not 1 <= timeout <= MAX_TIMEOUT_SECONDS:
        raise ValueError(f"{task_id}: timeout_seconds must be between 1 and {MAX_TIMEOUT_SECONDS}")
    return {
        "id": task_id.strip(),
        "fixture": fixture,
        "commands": clean_commands,
        "required_files": required_paths,
        "timeout_seconds": float(timeout),
    }


def _reject_symlinks(root: Path) -> None:
    for path in root.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"fixture contains a symlink: {path.relative_to(root)}")


def _required_outputs_exist(workspace: Path, paths: list[Path]) -> tuple[bool, list[str]]:
    missing: list[str] = []
    for relative in paths:
        candidate = workspace / relative
        try:
            candidate.resolve(strict=False).relative_to(workspace.resolve())
        except ValueError:
            missing.append(relative.as_posix())
            continue
        if candidate.is_symlink() or not candidate.is_file():
            missing.append(relative.as_posix())
    return not missing, missing


def run_task(case: Any, fixture_root: Path) -> dict[str, Any]:
    """Copy a trusted fixture, execute its argv checks, and return an audit record."""
    task = validate_case(case)
    fixture_root = fixture_root.resolve(strict=True)
    fixture_candidate = fixture_root / task["fixture"]
    if fixture_candidate.is_symlink():
        raise ValueError(f"{task['id']}: fixture root entry must not be a symlink")
    fixture = fixture_candidate.resolve(strict=True)
    try:
        fixture.relative_to(fixture_root)
    except ValueError as exc:
        raise ValueError(f"{task['id']}: fixture escapes fixture root") from exc
    if not fixture.is_dir():
        raise ValueError(f"{task['id']}: fixture is not a directory")
    _reject_symlinks(fixture)

    started = time.monotonic()
    steps: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="kiln-builder-eval-") as temporary:
        workspace = Path(temporary) / "workspace"
        shutil.copytree(fixture, workspace, symlinks=True)
        _reject_symlinks(workspace)
        env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": str(Path(temporary) / "home"),
            "TMPDIR": str(Path(temporary)),
            "CI": "1",
            "NO_COLOR": "1",
            "PYTHONUNBUFFERED": "1",
        }
        Path(env["HOME"]).mkdir()
        for index, argv in enumerate(task["commands"]):
            step_start = time.monotonic()
            try:
                completed = subprocess.run(
                    argv,
                    cwd=workspace,
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    errors="replace",
                    timeout=task["timeout_seconds"],
                    check=False,
                    shell=False,
                )
                step = {
                    "index": index,
                    "argv": argv,
                    "exit_code": completed.returncode,
                    "timed_out": False,
                    "duration_seconds": round(time.monotonic() - step_start, 4),
                    "stdout": completed.stdout[-MAX_CAPTURE_CHARS:],
                    "stderr": completed.stderr[-MAX_CAPTURE_CHARS:],
                }
            except subprocess.TimeoutExpired as exc:
                step = {
                    "index": index,
                    "argv": argv,
                    "exit_code": None,
                    "timed_out": True,
                    "duration_seconds": round(time.monotonic() - step_start, 4),
                    "stdout": str(exc.stdout or "")[-MAX_CAPTURE_CHARS:],
                    "stderr": str(exc.stderr or "")[-MAX_CAPTURE_CHARS:],
                }
            except OSError as exc:
                step = {
                    "index": index,
                    "argv": argv,
                    "exit_code": None,
                    "timed_out": False,
                    "duration_seconds": round(time.monotonic() - step_start, 4),
                    "stdout": "",
                    "stderr": f"{type(exc).__name__}: {exc}",
                }
            steps.append(step)
            if step["exit_code"] != 0 or step["timed_out"]:
                break

        outputs_ok, missing = _required_outputs_exist(workspace, task["required_files"])
        commands_ok = len(steps) == len(task["commands"]) and all(
            step["exit_code"] == 0 and not step["timed_out"] for step in steps
        )
        passed = commands_ok and outputs_ok

    return {
        "schema": "kiln.builder-eval.result.v1",
        "task_id": task["id"],
        "passed": passed,
        "commands_passed": commands_ok,
        "required_outputs_passed": outputs_ok,
        "missing_outputs": missing,
        "steps": steps,
        "duration_seconds": round(time.monotonic() - started, 4),
    }


def load_cases(path: Path) -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    seen: set[str] = set()
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                case = validate_case(json.loads(line))
            except (json.JSONDecodeError, ValueError) as exc:
                raise ValueError(f"{path}:{line_number}: {exc}") from exc
            if case["id"] in seen:
                raise ValueError(f"{path}:{line_number}: duplicate task id {case['id']!r}")
            seen.add(case["id"])
            cases.append(case)
    if not cases:
        raise ValueError(f"{path}: no evaluation tasks found")
    return cases


def evaluate_manifest(manifest: Path, fixture_root: Path) -> dict[str, Any]:
    cases = load_cases(manifest)
    results = [run_task(case, fixture_root) for case in cases]
    passed = sum(result["passed"] for result in results)
    return {
        "schema": "kiln.builder-eval.report.v1",
        "task_count": len(results),
        "passed": passed,
        "failed": len(results) - passed,
        "pass_rate": passed / len(results),
        "results": results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--fixture-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--execute-trusted-fixtures",
        action="store_true",
        help="required acknowledgement: manifest commands and fixtures must be trusted",
    )
    args = parser.parse_args()
    if not args.execute_trusted_fixtures:
        parser.error("refusing to execute commands without --execute-trusted-fixtures")
    report = evaluate_manifest(args.manifest, args.fixture_root)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"Kiln Builder Eval: {report['passed']}/{report['task_count']} passed ({report['pass_rate']:.1%})")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
