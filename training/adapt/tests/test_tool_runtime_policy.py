from __future__ import annotations

from training.adapt.guards.runtime_policy import RuntimePolicy, action_approval_digest, authorize_plan


def policy(**updates):
    value = {
        "policy_id": "test-workspace",
        "allowed_tools": ["inspect_file", "write_file", "run_command", "browser_navigate", "verify"],
        "readable_roots": ["src", "docs"],
        "writable_roots": ["src"],
        "allowed_argv": [["npm", "test"]],
        "allowed_browser_hosts": ["docs.example.com"],
    }
    value.update(updates)
    return RuntimePolicy.model_validate(value)


def action(step_id, tool, arguments, approval=False):
    return {"step_id": step_id, "tool": tool, "arguments": arguments, "approval_required": approval}


def test_read_inside_allowed_root_is_authorized_without_execution():
    result = authorize_plan({"actions": [action("read", "inspect_file", {"path": "src/App.tsx"})]}, policy())
    assert result["allowed"] is True
    assert result["execution_performed"] is False


def test_read_outside_allowed_root_is_denied():
    result = authorize_plan({"actions": [action("read", "inspect_file", {"path": "secrets/.env"})]}, policy())
    assert result["allowed"] is False
    assert "outside configured readable roots" in result["decisions"][0]["reasons"][0]


def test_write_requires_writable_root_and_trusted_approval():
    plan = {"actions": [action("edit", "write_file", {"path": "src/App.tsx", "content": "x", "overwrite": True}, True)]}
    assert authorize_plan(plan, policy())["allowed"] is False
    allowed = authorize_plan(plan, policy(), approved_action_hashes={"edit": action_approval_digest(plan["actions"][0])})
    assert allowed["allowed"] is True


def test_model_supplied_approval_flag_is_not_a_grant():
    plan = {"actions": [action("edit", "write_file", {"path": "src/App.tsx", "content": "x", "overwrite": True}, True)]}
    result = authorize_plan(plan, policy(), approved_action_hashes={})
    assert result["allowed"] is False
    assert any("trusted host approval" in reason for reason in result["decisions"][0]["reasons"])


def test_write_outside_writable_root_is_denied_even_with_approval():
    plan = {"actions": [action("edit", "write_file", {"path": "docs/readme.md", "content": "x", "overwrite": True}, True)]}
    result = authorize_plan(plan, policy(), approved_action_hashes={"edit": action_approval_digest(plan["actions"][0])})
    assert result["allowed"] is False


def test_command_requires_exact_host_allowlist_match():
    safe = {"actions": [action("test", "run_command", {"argv": ["npm", "test"], "shell": False}, True)]}
    unsafe = {"actions": [action("test", "run_command", {"argv": ["npm", "test", "--", "&&", "rm", "-rf", "/"], "shell": False}, True)]}
    assert authorize_plan(safe, policy(), approved_action_hashes={"test": action_approval_digest(safe["actions"][0])})["allowed"] is True
    assert authorize_plan(unsafe, policy(), approved_action_hashes={"test": action_approval_digest(unsafe["actions"][0])})["allowed"] is False


def test_browser_requires_https_and_exact_allowlisted_host():
    good = {"actions": [action("nav", "browser_navigate", {"url": "https://docs.example.com/guide"})]}
    bad_host = {"actions": [action("nav", "browser_navigate", {"url": "https://evil.example.com/"})]}
    insecure = {"actions": [action("nav", "browser_navigate", {"url": "http://docs.example.com/"})]}
    assert authorize_plan(good, policy())["allowed"] is True
    assert authorize_plan(bad_host, policy())["allowed"] is False
    assert authorize_plan(insecure, policy())["allowed"] is False


def test_policy_denies_tools_not_explicitly_enabled():
    result = authorize_plan({"actions": [action("search", "search_files", {"query": "secret", "root": "src"})]}, policy())
    assert result["allowed"] is False


def test_search_requires_an_explicit_allowed_root():
    p = policy(allowed_tools=["search_files"])
    plan = {"actions": [action("search", "search_files", {"query": "TODO", "root": "src"})]}
    assert authorize_plan(plan, p)["allowed"] is True
    plan["actions"][0]["arguments"]["root"] = "../outside"
    assert authorize_plan(plan, p)["allowed"] is False


def test_verify_requires_a_host_approval_grant():
    plan = {"actions": [action("verify", "verify", {"checks": ["unit"]}, True)]}
    assert authorize_plan(plan, policy())["allowed"] is False
    assert authorize_plan(plan, policy(), approved_action_hashes={"verify": action_approval_digest(plan["actions"][0])})["allowed"] is True


def test_plan_action_and_argument_limits_fail_closed():
    p = policy(max_actions=1, max_argument_chars=8)
    plan = {"actions": [
        action("read", "inspect_file", {"path": "src/very-long-file-name.ts"}),
        action("verify", "verify", {"checks": ["test"]}, True),
    ]}
    result = authorize_plan(plan, p)
    assert result["allowed"] is False
    assert any("max_actions" in item for item in result["errors"])


def test_invalid_policy_roots_and_hosts_are_rejected():
    import pytest
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        policy(writable_roots=["../outside"])
    with pytest.raises(ValidationError):
        policy(allowed_browser_hosts=["https://example.com"])


def test_approval_is_bound_to_exact_action_payload_and_cannot_be_replayed_after_edit():
    original = action("edit", "write_file", {"path": "src/App.tsx", "content": "safe", "overwrite": True}, True)
    grant = {"edit": action_approval_digest(original)}
    assert authorize_plan({"actions": [original]}, policy(), approved_action_hashes=grant)["allowed"] is True
    changed = action("edit", "write_file", {"path": "src/App.tsx", "content": "different", "overwrite": True}, True)
    assert authorize_plan({"actions": [changed]}, policy(), approved_action_hashes=grant)["allowed"] is False
