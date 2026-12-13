from __future__ import annotations

import os
from pathlib import Path

import pytest

from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.tool_registry import (
    InspectFileArguments,
    ReadOnlyWorkspace,
    SearchFilesArguments,
    ToolRegistry,
    ToolRegistryError,
    ToolSpec,
    create_read_only_registry,
)


def runtime_policy(**updates):
    data = {
        "policy_id": "read-only-test",
        "allowed_tools": ["inspect_file", "search_files"],
        "readable_roots": ["src", "docs"],
    }
    data.update(updates)
    return RuntimePolicy.model_validate(data)


@pytest.fixture
def workspace(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "docs").mkdir()
    (tmp_path / "src" / "main.py").write_text("print('hello')\n# marker\n", encoding="utf-8")
    (tmp_path / "docs" / "guide.md").write_text("Kiln guide\n", encoding="utf-8")
    return tmp_path


def test_typed_argument_models_reject_unknown_fields_and_bad_limits():
    with pytest.raises(Exception):
        InspectFileArguments.model_validate({"path": "src/a.py", "surprise": True})
    with pytest.raises(Exception):
        SearchFilesArguments.model_validate({"query": "x", "root": "src", "max_results": 1000})


def test_registry_exposes_only_registered_read_only_tools(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src", "docs"])
    try:
        assert registry.names == ("inspect_file", "search_files")
        descriptions = registry.describe()
        assert all(item["read_only"] is True for item in descriptions)
        assert len(descriptions) == 2
    finally:
        reader.close()


def test_inspect_file_runs_through_policy_and_returns_digest(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src", "docs"])
    try:
        call = {"step_id": "read1", "tool": "inspect_file", "arguments": {"path": "src/main.py"}}
        result = registry.execute(call, policy=runtime_policy())
        assert result["ok"] is True
        assert "marker" in result["output"]["content"]
        assert len(result["result_sha256"]) == 64
    finally:
        reader.close()


def test_policy_denies_path_outside_policy_roots(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src", "docs"])
    try:
        call = {"step_id": "read2", "tool": "inspect_file", "arguments": {"path": "docs/guide.md"}}
        result = registry.execute(call, policy=runtime_policy(readable_roots=["src"]))
        assert result["ok"] is False
        assert result["status"] == "policy_denied"
    finally:
        reader.close()


def test_symlink_escape_is_rejected(tmp_path, workspace):
    outside = tmp_path / "secret.txt"
    outside.write_text("do not read", encoding="utf-8")
    link = workspace / "src" / "escape.txt"
    link.symlink_to(outside)
    with ReadOnlyWorkspace(workspace, allowed_roots=["src"]) as reader:
        with pytest.raises(OSError):
            reader.inspect_file("src/escape.txt")


def test_symlink_directory_escape_is_rejected(tmp_path, workspace):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("secret", encoding="utf-8")
    (workspace / "src" / "linked").symlink_to(outside, target_is_directory=True)
    with ReadOnlyWorkspace(workspace, allowed_roots=["src"]) as reader:
        with pytest.raises(OSError):
            reader.inspect_file("src/linked/secret.txt")


def test_non_regular_files_are_rejected(workspace):
    fifo = workspace / "src" / "pipe"
    os.mkfifo(fifo)
    with ReadOnlyWorkspace(workspace, allowed_roots=["src"]) as reader:
        with pytest.raises(ValueError):
            reader.inspect_file("src/pipe")


def test_reader_rejects_outside_roots_and_parent_traversal(workspace):
    with ReadOnlyWorkspace(workspace, allowed_roots=["src"]) as reader:
        with pytest.raises((ValueError, PermissionError)):
            reader.inspect_file("../secret")
        with pytest.raises(PermissionError):
            reader.inspect_file("docs/guide.md")


def test_search_files_is_bounded_and_returns_matching_paths(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src", "docs"])
    try:
        call = {
            "step_id": "search1", "tool": "search_files",
            "arguments": {"query": "marker", "root": "src", "max_files": 20},
        }
        result = registry.execute(call, policy=runtime_policy())
        assert result["ok"] is True
        assert [item["path"] for item in result["output"]["matches"]] == ["src/main.py"]
        assert result["output"]["files_scanned"] == 1
    finally:
        reader.close()


def test_registry_does_not_run_unregistered_or_mutating_tools(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src"])
    try:
        unknown = registry.execute(
            {"step_id": "write", "tool": "write_file", "arguments": {"path": "src/a", "content": "x", "overwrite": True}},
            policy=runtime_policy(allowed_tools=["write_file"], readable_roots=["src"]),
        )
        assert unknown["ok"] is False
        assert unknown["status"] == "tool_not_registered"
    finally:
        reader.close()


def test_registry_rejects_duplicate_tools():
    spec = ToolSpec("inspect_file", InspectFileArguments, lambda args: {})
    with pytest.raises(ToolRegistryError):
        ToolRegistry([spec, spec])


def test_registry_rejects_mutating_tool_specs():
    spec = ToolSpec("write_file", InspectFileArguments, lambda args: {}, read_only=False)
    with pytest.raises(ToolRegistryError):
        ToolRegistry([spec])


def test_registry_rejects_unknown_call_fields_and_empty_step_ids(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src"])
    try:
        unknown = registry.execute(
            {"step_id": "x", "tool": "inspect_file", "arguments": {"path": "src/main.py"}, "extra": "ignored"},
            policy=runtime_policy(readable_roots=["src"]),
        )
        empty_id = registry.execute(
            {"step_id": " ", "tool": "inspect_file", "arguments": {"path": "src/main.py"}},
            policy=runtime_policy(readable_roots=["src"]),
        )
        assert unknown["status"] == "invalid_call"
        assert empty_id["status"] == "invalid_call"
    finally:
        reader.close()


def test_search_marks_result_cap_as_truncated(tmp_path):
    from training.scratch.tool_registry import ReadOnlyWorkspace
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.txt").write_text("needle one", encoding="utf-8")
    (tmp_path / "src" / "b.txt").write_text("needle two", encoding="utf-8")
    with ReadOnlyWorkspace(tmp_path, allowed_roots=["src"]) as reader:
        result = reader.search_files("needle", "src", max_results=1, max_files=10)
    assert len(result["matches"]) == 1
    assert result["truncated"] is True


def test_search_at_exact_result_limit_is_not_marked_truncated(tmp_path):
    from training.scratch.tool_registry import ReadOnlyWorkspace
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "only.txt").write_text("needle", encoding="utf-8")
    with ReadOnlyWorkspace(tmp_path, allowed_roots=["src"]) as reader:
        result = reader.search_files("needle", "src", max_results=1, max_files=10)
    assert len(result["matches"]) == 1
    assert result["truncated"] is False


def test_registry_schema_rejection_does_not_echo_secret_values(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src"])
    try:
        result = registry.execute({
            "step_id": "secret-test",
            "tool": "inspect_file",
            "arguments": {"path": "src/main.py", "token": "TOP-SECRET"},
        }, policy=runtime_policy())
        assert result["status"] == "invalid_arguments"
        assert "TOP-SECRET" not in str(result)
    finally:
        reader.close()


@pytest.mark.parametrize("call", [
    None,
    [],
    {"step_id": "x", "tool": ["inspect_file"], "arguments": {}},
    {"step_id": "x", "tool": "inspect_file", "arguments": []},
    {"step_id": "x", "tool": "inspect_file", "arguments": {}, "approval_required": "true"},
    {"step_id": "x" * 129, "tool": "inspect_file", "arguments": {}},
])
def test_registry_rejects_invalid_call_envelopes_before_lookup(workspace, call):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src"])
    try:
        result = registry.execute(call, policy=runtime_policy())
        assert result["status"] == "invalid_call"
        assert result["execution_performed"] is False
    finally:
        reader.close()


def test_registry_rejects_oversized_call_before_schema_validation(workspace):
    registry, reader = create_read_only_registry(workspace, readable_roots=["src"])
    try:
        result = registry.execute({
            "step_id": "large",
            "tool": "inspect_file",
            "arguments": {"path": "src/" + "a" * (256 * 1024)},
        }, policy=runtime_policy())
        assert result["status"] == "invalid_call"
        assert result["output"]["error"] == "call exceeds size limit"
    finally:
        reader.close()


def test_handler_exception_does_not_echo_host_exception_text():
    def broken(_args):
        raise OSError("credential=/private/secret/path")

    registry = ToolRegistry([ToolSpec("inspect_file", InspectFileArguments, broken)])
    result = registry.execute({
        "step_id": "failure",
        "tool": "inspect_file",
        "arguments": {"path": "src/app.py"},
    }, policy=runtime_policy())
    assert result["status"] == "tool_error"
    assert "credential" not in str(result)
    assert "private/secret" not in str(result)


def test_workspace_root_rejects_symlinked_ancestor(tmp_path):
    real_parent = tmp_path / "real-parent"
    real_parent.mkdir()
    workspace = real_parent / "workspace"
    workspace.mkdir()
    linked_parent = tmp_path / "linked-parent"
    linked_parent.symlink_to(real_parent, target_is_directory=True)
    with pytest.raises(OSError):
        ReadOnlyWorkspace(linked_parent / "workspace", allowed_roots=["."])


def test_workspace_root_rejects_final_symlink(tmp_path):
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "workspace-link"
    link.symlink_to(real, target_is_directory=True)
    with pytest.raises(OSError):
        ReadOnlyWorkspace(link, allowed_roots=["."])


def test_workspace_root_is_pinned_after_open(tmp_path):
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "src").mkdir()
    (root / "src" / "safe.txt").write_text("safe", encoding="utf-8")
    reader = ReadOnlyWorkspace(root, allowed_roots=["src"])
    moved = tmp_path / "workspace-moved"
    root.rename(moved)
    replacement = tmp_path / "workspace"
    replacement.mkdir()
    (replacement / "src").mkdir()
    (replacement / "src" / "safe.txt").write_text("attacker", encoding="utf-8")
    try:
        assert reader.inspect_file("src/safe.txt")["content"] == "safe"
    finally:
        reader.close()


def test_registry_can_be_frozen_against_late_registration():
    registry = ToolRegistry()
    registry.freeze()
    with pytest.raises(ToolRegistryError, match="frozen"):
        registry.register(ToolSpec("inspect_file", InspectFileArguments, lambda _args: {}))
