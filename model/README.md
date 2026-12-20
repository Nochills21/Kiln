# Kiln model manifest

This directory records the pinned foundation checkpoint and its notices. No
model weights or adapters are committed to Git.

| File | Purpose |
|---|---|
| `manifest.json` | Pinned base `Qwen/Qwen3-14B-Base` (revision `0b0bd37…`), Apache-2.0, 18 files with sizes and SHA-256, base GGUF and quant variants, storage rule. |
| `LICENSE` | Upstream Apache License 2.0 text from the base checkpoint. |
| `NOTICE` | Kiln notice naming Qwen3-14B-Base, the pinned revision, the licence and provenance. |
| `QWEN_MODEL_CARD.md` | Upstream model card from the base checkpoint. |

The earlier pin (`Qwen/Qwen3-14B`, revision `40c06982…`) is the
instruction/thinking checkpoint. Kiln v0.0.2 starts from the pretrained base so
its conversation, identity and preference behaviour come from Kiln's own SFT
and DPO curriculum (see `docs/MODEL_SELECTION.md` and
`docs/TRAINING_PLAN.md`).

Model commands:

```bash
npm run model:status        # what is pinned and where files live
npm run model:manifest      # validate the manifest hashes and paths
npm run model:fetch         # download the 18 base files with resume + SHA-256
npm run model:verify        # verify downloaded files
npm run model:fetch-gguf    # download the pinned Q4_K_M base GGUF
```

Weights live outside Git under `~/.kiln/models` (override with
`KILN_MODEL_DIR`). Only safe formats are accepted: `.safetensors`, `.gguf` and
plain config/tokenizer text. Pickle-style checkpoints are refused.
