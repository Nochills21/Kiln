from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from training.adapt.guards.builder_eval import evaluate_manifest, load_cases, run_task, validate_case


def make_case() -> dict:
    return {
        "id": "creates-output",
        "fixture": "starter",
        "commands": [[sys.executable, "-c", "from pathlib import Path; Path('answer.txt').write_text('ok')"]],
        "required_files": ["answer.txt"],
        "timeout_seconds": 5,
    }


def test_task_executes_in_copy_and_checks_required_output(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    starter = fixture_root / "starter"
    starter.mkdir(parents=True)
    (starter / "input.txt").write_text("starter")
    result = run_task(make_case(), fixture_root)
    assert result["passed"] is True
    assert result["commands_passed"] is True
    assert result["required_outputs_passed"] is True
    assert (starter / "answer.txt").exists() is False


def test_nonzero_command_fails_task(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    (fixture_root / "starter").mkdir(parents=True)
    case = make_case()
    case["commands"] = [[sys.executable, "-c", "raise SystemExit(7)"]]
    result = run_task(case, fixture_root)
    assert result["passed"] is False
    assert result["steps"][0]["exit_code"] == 7


def test_command_timeout_fails_task(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    (fixture_root / "starter").mkdir(parents=True)
    case = make_case()
    case["commands"] = [[sys.executable, "-c", "import time; time.sleep(2)"]]
    case["timeout_seconds"] = 1
    result = run_task(case, fixture_root)
    assert result["passed"] is False
    assert result["steps"][0]["timed_out"] is True


@pytest.mark.parametrize("unsafe", ["../escape", "/absolute/path", "a/../../escape", "C:/escape"])
def test_manifest_rejects_unsafe_paths(unsafe: str) -> None:
    case = make_case()
    case["required_files"] = [unsafe]
    with pytest.raises(ValueError, match="unsafe|unsupported"):
        validate_case(case)


def test_manifest_rejects_shell_string_commands() -> None:
    case = make_case()
    case["commands"] = ["python build.py"]
    with pytest.raises(ValueError, match="argv array"):
        validate_case(case)


def test_fixture_symlinks_are_rejected(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    starter = fixture_root / "starter"
    starter.mkdir(parents=True)
    target = tmp_path / "outside.txt"
    target.write_text("outside")
    (starter / "linked.txt").symlink_to(target)
    with pytest.raises(ValueError, match="symlink"):
        run_task(make_case(), fixture_root)


def test_manifest_report_is_machine_readable(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    (fixture_root / "starter").mkdir(parents=True)
    manifest = tmp_path / "tasks.jsonl"
    manifest.write_text(json.dumps(make_case()) + "\n")
    report = evaluate_manifest(manifest, fixture_root)
    assert report["schema"] == "kiln.builder-eval.report.v1"
    assert report["task_count"] == 1
    assert report["passed"] == 1
    assert report["pass_rate"] == 1.0


def test_duplicate_task_ids_are_rejected(tmp_path: Path) -> None:
    manifest = tmp_path / "tasks.jsonl"
    row = json.dumps(make_case())
    manifest.write_text(row + "\n" + row + "\n")
    with pytest.raises(ValueError, match="duplicate task id"):
        load_cases(manifest)


def test_required_output_symlink_cannot_escape_workspace(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    (fixture_root / "starter").mkdir(parents=True)
    case = make_case()
    case["commands"] = [[
        sys.executable, "-c",
        "from pathlib import Path; Path('answer.txt').symlink_to('/etc/passwd')",
    ]]
    result = run_task(case, fixture_root)
    assert result["passed"] is False
    assert result["required_outputs_passed"] is False


def test_fixture_entry_symlink_is_rejected(tmp_path: Path) -> None:
    fixture_root = tmp_path / "fixtures"
    fixture_root.mkdir()
    actual = tmp_path / "actual"
    actual.mkdir()
    (fixture_root / "starter").symlink_to(actual, target_is_directory=True)
    with pytest.raises(ValueError, match="must not be a symlink"):
        run_task(make_case(), fixture_root)
