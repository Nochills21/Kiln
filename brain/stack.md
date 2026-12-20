---
slug: stack
title: Tech stack
role: tech-stack choices
updated: "2026-12-20T16:43:50"
---

# Tech stack

- **Base model:** Qwen/Qwen3-14B, revision `40c069824f4251a91eefaf281ebe4c544efd3e18`, Apache-2.0. Instruction-tuned checkpoint, dense 14.8B, GQA, 32K→131K YaRN context, 151,936-token tokenizer, English + Arabic, tool calling. Runner-up gpt-oss-20b (Apache-2.0 + USAGE_POLICY) rejected for v0.0.1 on Arabic and training memory. See `base-model-qwen3-14b`.
- **Inference:** llama.cpp `llama-server`, OpenAI-compatible `/v1` on `127.0.0.1:18080`; pinned GGUF `Qwen3-14B-Q4_K_M.gguf` (9,001,752,960 bytes, SHA-256 `500a8806e85ee9c83f3ae08420295592451379b4f8cf2d0f41c15dffeb6b81f0`). Managed launcher uses a random per-process API key.
- **App:** Cloudflare Worker (`worker/index.js`) + static `public/` + D1 for shared learning/sites; Studio Vite bundle; Browser Playwright service on loopback.
- **Agent:** Node orchestrator (`agent/`) with host-side permissions, DAG planning, patch/verify/repair; local/managed/live/dry-run adapters.
- **Training:** Python `training/adapt/` (PyTorch/TRL/PEFT/bitsandbytes on a CUDA host); metadata-only model manifest; weights outside Git.
- **Quality:** `node --test` suites, frozen `eval/baseline-suite.json` (24 tasks, `kiln-baseline-v1`), mutation/guard tests, reset invariant checker `scripts/verify-reset.mjs`.
- **Removed:** `@huggingface/transformers`, retrieval engine/embeddings, KACF, Anthropic/OpenAI-style teacher generators, LLaMA-Factory configs, Android/Electron.
