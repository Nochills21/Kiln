# Kiln model selection (v0.0.2 base correction)

Updated: 2026-12-20. Decision: **use `Qwen/Qwen3-14B-Base` at revision
`0b0bd3732e2c374d483664439ea334928b65f304` (Apache-2.0) as the foundation for
Kiln's adaptation pipeline.** This corrects the earlier v0.0.1 choice of the
instruction-tuned `Qwen/Qwen3-14B` checkpoint.

## Why the base checkpoint

The directive asks Kiln to become its own model, not a renamed assistant.
Starting from an instruction-tuned checkpoint bakes in another product's
assistant persona and refusal style. Starting from `Qwen3-14B-Base` removes
this inherited instruction-following persona as the starting behaviour, so
Kiln's identity comes from Kiln's own SFT and DPO data plus the runtime
identity layer. This does **not** make the pretraining data or weights
originally ours: the architecture and base weights remain Qwen's, under
Apache-2.0, and upstream notices are preserved.

## Verified foundation facts

| Item | Value |
|---|---|
| Base id | `Qwen/Qwen3-14B-Base` |
| Pinned revision | `0b0bd3732e2c374d483664439ea334928b65f304` |
| Licence | Apache-2.0 (`model/LICENSE`, sha256 `832dd9e0…` unchanged from base repo) |
| Architecture | 14.8B total / 13.2B non-embedding parameters, dense, 40 layers, GQA |
| Context | 32,768 tokens native (config), tokenizer Qwen2Tokenizer, vocab 151,936 |
| EOS token | `<|endoftext|>` (151643) |
| Tokenizer compatibility | Same vocabulary as the Qwen3 family; `tokenizer_config.json` from the base repo is pinned in `model/manifest.json` |
| Pinned files | 18 files with SHA-256 in `model/manifest.json` |

## Base GGUF for the unmodified baseline

Kiln's llama.cpp path needs a GGUF of the base checkpoint before any Kiln
adapter is trained:

| Field | Value |
|---|---|
| Repo | `mradermacher/Qwen3-14B-Base-GGUF` |
| Revision | `7c835dd1a0c22634be5569f4d583279c7eb9cae0` |
| Default file | `Qwen3-14B-Base.Q4_K_M.gguf`, 9,001,753,408 bytes, sha256 `30d27f5291ef4ec25caddbf6468fa9fbb3e4ceffadbcf098bc618b54b65d9708` |
| Other variants | Q5_K_M (`c9143fd8…`, 10.5 GB), Q6_K (`5fea42ca…`, 12.1 GB) |
| Role | Baseline and fallback only. Kiln's own adapted checkpoints will be converted locally with `training/adapt/export_gguf.py`. |

These are third-party quantisations of the pinned base weights. They are not
Kiln-trained weights.

## Other candidates considered

- **Qwen3-14B-Instruct** — rejected as foundation: carries an inherited
  instruction-tuned persona. Useful only as a teacher if its licence and output
  use are acceptable, never as a runtime dependency.
- **Mistral Small 3.x 24B** — permissive but 32 GB class for comfortable local use.
- **Gemma 3 / 4 family** — Gemma 3 carries extra use restrictions; Gemma 4 is
  Apache-2.0 but not chosen as the v0.0.2 foundation.
- **DeepSeek / MoE 27B+ models** — licence and memory requirements are a poorer
  fit for consumer local hardware.
- **Smaller Qwen3 dense models (0.6B–8B)** — pass the licence gate and are the
  intended distillation targets for Kiln Small / Kiln Minimal once a trained
  Kiln checkpoint exists.

## Hardware reality

No CUDA GPU, `llama-server`, or GGUF is present on the current machine. No
weights were downloaded, loaded or evaluated. Full parameter counts, layer
counts and hashes above come from the pinned Hugging Face metadata and config
files; runtime memory, speed and quality remain unmeasured (see
`docs/STATUS.md`, `docs/PERFORMANCE.md`).
