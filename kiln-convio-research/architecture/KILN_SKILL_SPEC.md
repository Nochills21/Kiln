# Kiln SkillSpec — Architecture

## 1. Metadata surface

A Kiln skill package is a directory with a `skill.json` at its root. The schema is:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema#",
  "title": "Kiln Skill",
  "type": "object",
  "required": ["name", "id", "version", "license", "compatiblePacks"],
  "properties": {
    "name": {"type": "string", "description": "Human‑readable skill name."},
    "id": {"type": "string", "description": "Reverse‑domain skill identifier, e.g. stripe/stripe-best-practices."},
    "version": {"type": "string", "description": "SemVer 2.0.0, e.g. 1.2.0."},
    "license": {"type": "string", "enum": ["MIT", "Apache-2.0", "GPL-3.0", "Proprietary"], "description": "SPDX license identifier."},
    "author": {"type": "string", "description": "Publisher or author name."},
    "description": {"type": "string", "description": "One‑sentence skill purpose."},
    "trigger_hints": {
      "type": "array",
      "items": {"type": "string"},
      "description": "Common phrases that activate the skill."
    },
    "compatiblePacks": {
      "type": "array",
      "items": {"type": "string"},
      "description": "Convio pack names the skill belongs to or was adapted from."
    },
    "tags": {
      "type": "array",
      "items": {"type": "string"},
      "description": "Free‑form tags for discovery (OWASP, category, platform)."
    },
    "nist_csf": {
      "type": "array",
      "items": {"type": "string"},
      "description": "NIST CSF subcategories the skill maps to."
    },
    "mitre_attack": {
      "type": "array",
      "items": {"type": "string"},
      "description": "MITRE ATT&CK techniques the skill addresses."
    },
    "dependencies": {
      "type": "array",
      "items": {"$ref": "#/$defs/tool-binding"},
      "description": "External tools or MCP servers the skill depends on."
    },
    "permissions": {
      "type": "array",
      "items": {"type": "string"},
      "description": "Required env vars, API keys, or approvals."
    },
    "executionConstraints": {
      "type": "object",
      "properties": {
        "allowedRuntimes": {"type": "array", "items": {"type": "string"}, "description": "e.g. node, python, bash."},
        "allowedOS": {"type": "array", "items": {"type": "string"}, "description": "e.g. Linux, macOS, Windows."},
        "requiresNetwork": {"type": "boolean"},
        "timeoutSeconds": {"type": "integer", "minimum": 1}
      },
      "description": "Hard limits for safe execution in Kiln."
    },
    "inputSchema": {
      "type": "object",
      "description": "JSON Schema for the skill's input parameters."
    },
    "outputSchema": {
      "type": "object",
      "description": "JSON Schema for the skill's output payload."
    }
  },
  "definitions": {
    "tool-binding": {
      "type": "object",
      "required": ["name", "server"],
      "properties": {
        "name": {"type": "string", "description": "Human‑readable tool name, e.g. browserbase/browser."},
        "server": {"type": "string", "description": "MCP server id: remote:xxx or device:xxx:yyy."},
        "capabilities": {"type": "array", "items": {"type": "string"}, "description": "What the tool can do."}
      }
    }
  }
}
```

## 2. Automatic orchestration flow

The orchestration runtime (built into Kiln) runs these steps each time a user asks you to build, fix, or research something:

### Step 1 — Understand the task
- Parse the user's request into intent, required expertise, and any named tools or domains.
- Look up the last project's `BRAIN.md` for contextual memory (previously chosen skills, constraints, decisions).

### Step 2 — Inspect the project
- `run_terminal_command` `git status` / `git log --oneline -5` to see current state.
- Read `package.json`, `BRAIN.md`, and any `skills/` the project already loads.
- If the project is a GitHub repo, `gh api repo` to list top-level files and recent commits.

### Step 3 — Identify required expertise
- Match intent keywords against the `catalog/catalog.json` pack → skill index.
- Rank matching skills by: (a) pack relevance, (b) tag overlap (OWASP, MITRE, NIST), (c) classification (NATIVE_IMPORT > ADAPTER_REQUIRED > others).
- If multiple skills match, prefer the one with fewest dependencies and a NATIVE_IMPORT classification.

### Step 4 — Select relevant skills
- Load the top‑ranked skill via `get_skill(id)`.
- If the skill has `download:true`, fetch the folder and unpack it.
- If the skill requires MCP tools, register the tool bindings from `executionConstraints.dependencies` into the runtime.
- If the skill is `REFERENCE_ONLY`, surface its guidance as a markdown sidebar; do not execute.

### Step 5 — Load only necessary instructions
- Read only the `SKILL.md` portion of the skill; skip supporting files unless explicitly needed.
- Extract `trigger_hints`, `inputSchema`, `outputSchema`, and `executionConstraints`.
- Cache the skill metadata so subsequent calls in the same project reuse it.

### Step 6 — Build a dependency‑aware plan
- Enumerate all tools, env vars, and external services the skill needs.
- If any dependency is unavailable, flag the skill as `MCP_DEPENDENCY` and ask the user to provision it, or fall back to the next‑best skill.
- If the skill has scripts, verify the runtime (node/python/bash) is on `PATH`.
- Build a step list: `setup → run → verify → teardown`.

### Step 7 — Execute, test, and verify
- Run the skill's script(s) in the sandbox.
- Capture exit code, stdout, and stderr.
- If the skill has an `outputSchema`, validate the output against it.
- If verification passes, surface the result to the user and record the skill usage in `BRAIN.md`.
- If verification fails, report the failure, suggest the next‑best skill, and offer to adapt the plan.

## 3. Compatibility mapping (from the import matrix)

| Convio classification | Kiln handling |
|---|---|
| `NATIVE_IMPORT` | Import SKILL.md verbatim; register any non‑script dependencies as tool bindings. |
| `ADAPTER_REQUIRED` | Wrap the skill's scripts in a Kiln‑compatible shim; convert trigger phrases to Kiln‑native prompts. |
| `MCP_DEPENDENCY` | Register the required MCP server/tool; the orchestration runtime will spin up the external tool if reachable. |
| `REFERENCE_ONLY` | Render the SKILL.md as a read‑only reference panel; do not invoke scripts. |
| `INCOMPATIBLE` | Decline — the skill targets a platform or hardware Kiln cannot emulate. |
| `RESTRICTED` | Import only with explicit user consent and attribution; license terms are embedded in the skill's `license` field. |

## 4. Composition

Skills may be composed by listing multiple `id` values in a parent skill's `dependencies`. The orchestration runtime runs them in order, piping the output of one as input to the next (if the downstream skill's `inputSchema` accepts the upstream's `outputSchema`). Circular dependencies are rejected at load time.
