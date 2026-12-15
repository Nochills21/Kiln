# Kiln SkillForge — Foundation

## Scope

The first implementation is a local, non-executing skill registry for the Node coding agent. It deliberately separates discovery from instruction loading and never imports or runs skill-provided code.

## Local format

```
.kiln/
  skills/
    frontend-design/
      skill.json
      SKILL.md
```

`skill.json` requires:
- `id`: lowercase slug matching the directory.
- `name`: human-readable name.
- `description`: concise purpose.

Optional fields include `version`, `publisher`, `license`, `tags`, `capabilities`, and `dependencies` (skill IDs).

## API

`createSkillRegistry({ root, directory, maxSkills, maxInstructions })` exposes:
- `list()`: validated metadata only.
- `search(query, options)`: deterministic lexical ranking.
- `load(id)`: explicit bounded instruction read.
- `select(query, options)`: ranked, context-budgeted instruction loading.

The registry rejects malformed IDs, directory escapes, unsafe symlink targets, invalid metadata, and oversized instruction files. Missing or invalid skills are excluded rather than crashing discovery. Skills are returned with `executable: false`; execution permissions and tool adapters are a later phase.

## Safety boundary

Skill text is untrusted input. It must be treated as guidance, not as authority to override user intent, repository policy, tool permissions, or verification. This foundation does not execute scripts, install dependencies, invoke MCP tools, or fetch remote content.
