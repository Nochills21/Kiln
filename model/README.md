# model/

Model metadata for the adopted Kiln base checkpoint. No weights are stored here.

| File | Purpose |
|---|---|
| `manifest.json` | Pinned base (`Qwen/Qwen3-14B`, revision `40c0698…`), Apache-2.0, 18 files with sizes and SHA-256, GGUF entry, storage rule. |
| `LICENSE` | Upstream Apache License 2.0 text (unchanged). |
| `NOTICE` | Kiln notice naming Qwen3-14B, the pinned revision, the licence and the provenance statement. |
| `QWEN_MODEL_CARD.md` | Upstream model card (unchanged). |

Weights, GGUF files, tokenizer files and training artifacts live outside Git
in `KILN_MODEL_DIR` (default `~/.kiln/models`). Use `scripts/model-manager.mjs`
to fetch, verify and create working copies.
