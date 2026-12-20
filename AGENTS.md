# AGENTS.md — Kiln agent instructions

Kiln is a local-first AI assistant and software builder. The canonical
engineering rules are in `CLAUDE.md`; this file states the same contract for
every coding agent.

- Work directly on `main`. Do not create feature branches unless asked.
- Base model: Qwen/Qwen3-14B-Base, revision `0b0bd3732e2c374d483664439ea334928b65f304`,
  Apache-2.0 (`model/manifest.json`). Keep upstream notices. The random-init 6B
  track and the legacy retrieval model are retired; do not restore them.
- Local inference only: loopback Kiln runtime (`runtime/`). No cloud fallback.
  Missing runtime or model produces a clear error, not an invented answer.
- Weights never enter Git. Use the model manager; never load pickle checkpoints.
- Training data goes through `training/adapt/gates.py`; private user data needs
  explicit opt-in; preference labels need human or verified-test evidence.
- The model proposes actions; host code enforces permissions, workspace
  boundaries and approvals.
- Documentation must say what is actually implemented and tested.

For durable project memory, read and write through the brain CLI (`npm run
brain -- ...`); read `BRAIN.md` for the contract.
