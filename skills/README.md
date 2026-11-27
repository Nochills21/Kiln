# Vendored Brain toolkit

This directory contains the **brain.md v0.3.0** toolkit by MindMux, supplied as
`brain-install.js` and installed selectively so its root `package.json` and
README could not overwrite Kiln's own.

- Upstream: https://github.com/mindmuxai/brain.md
- License: Apache-2.0 (see `LICENSE`)
- Project memory: `../brain/`
- Protocol: `../BRAIN.md`
- CLI: `node skills/brain-page/bin/brain.mjs <subcommand>` or `npm run brain -- <subcommand>`

The four skills are `brain-setup`, `brain-bootstrap`, `brain-page`, and
`brain-ingest`. They are development tooling, not a Worker runtime dependency.
All brain reads and writes go through the CLI; do not hand-edit files under
`brain/`.
