# Kiln model selection (v0.0.1)

Decision date: 2026-12-20. Research covered ten serious open-weight candidates.
Licensing details and sources are in `docs/MODEL_LICENSE_AUDIT.md`.

## Recommendation

**Adopt `Qwen/Qwen3-14B` at revision `40c069824f4251a91eefaf281ebe4c544efd3e18`
(Apache-2.0), instruction-tuned checkpoint, as the Kiln v0.0.1 base.**

It is the best fit across the owner's hard requirements: permissive licence
with no product-interface branding requirement, strong English and Arabic,
native tool calling, a thinking/non-thinking switch, official GGUF
quantisations, and first-class support in the frameworks Kiln uses.

## Ranked comparison

| Rank | Candidate (pinned revision) | Licence gate | Fit for v0.0.1 | Decision |
|---:|---|---|---|---|
| 1 | **Qwen/Qwen3-14B** `40c0698` | Pass: Apache-2.0, no separate AUP | 14.8B dense, GQA, 32K→131K YaRN, 151,936 tokenizer, English+Arabic, tools, Q4_K_M 9.0 GB, QLoRA ~8.5 GB VRAM, llama.cpp/TRL/PEFT/Unsloth supported | **Selected** |
| 2 | openai/gpt-oss-20b `6cee5e8` | Pass: Apache-2.0 + USAGE_POLICY (law compliance) | 20.9B MoE / 3.6B active, MXFP4 12.8 GiB, 131K ctx, Harmony tokenizer, native tools; Arabic not listed; ~14.9–15.5 GB runtime; dequantises to ~42 GB for TRL training (Unsloth claims 14 GB VRAM QLoRA) | Runner-up; strong on 16 GB-VRAM machines, weaker Arabic and heavier training/CPU memory |
| 3 | Qwen/Qwen3.8-27B `3756181` | Pass: Apache-2.0 | 27.8B total (vision included), dense 27B LM, 262K ctx, 3:1 Gated DeltaNet, tools/thinking/coding | High-performance tier only; Q4 needs 32 GB; later desktop option |
| 4 | google/gemma-4-12B-it `43c9d01` | Pass: Gemma 4 is Apache-2.0 (not the old Gemma Terms) | 12B dense, 256K, 35+ languages, function calling | Alternative; multimodal class and runtime/finetune support for the new model not verified; revisit after bench |
| 5 | mistralai/Ministral-3-8B-Instruct-2512 `d2ff65a` | Pass with note: Apache-2.0 plus a non-infringement sentence in the card | 8.9B (incl. vision), 262K, Arabic listed, tool calling, FP8 weights | Good 8B option; llama.cpp/Unsloth support unverified; card wording needs review |
| 6 | mistralai/Mistral-Small-3.2-24B-Instruct-2506 `95a6d26` | Pass with same note | 24B dense, 131K, Arabic, function calling, multimodal | 32 GB class; not chosen for v0.0.1 |
| 7 | HuggingFaceTB/SmolLM3-3B `fcdab60` | Pass: Apache-2.0 | 3.08B, tools, 6 native languages; Arabic not supported | Possible smallest-tier base; weaker assistant and Arabic quality |
| 8 | deepseek-ai/DeepSeek-R1-Distill-Qwen-7B `916b56a` | Pass: MIT (Qwen2.5 Apache-2.0 base) | Reasoning specialist; tool calling and Arabic not advertised | Not chosen as assistant base |
| 9 | microsoft/phi-4 `2db69c1` | Pass: MIT | 14.7B, 16K ctx, English-only | Rejected on capability fit |
| 10 | meta-llama/Llama-3.1-8B-Instruct `0e9e39f`, Llama-3.3-70B-Instruct `6f6073b` | **Fail:** UI attribution "Built with Llama", derivative names must start with "Llama", 700M MAU clause, incorporated AUP | 8 supported languages, Arabic not supported; 70B not local | Rejected at licence gate |
| — | google/gemma-3-12b-it `96b6f1e` | **Fail for v0.0.1:** Gemma Terms of Use + incorporated Prohibited Use Policy; restrictions travel with derivatives | 12B, 128K, 140+ languages | Rejected: extra contractual use restrictions vs Apache-2.0 |
| — | deepseek-ai/DeepSeek-V3 | **Fail for local:** DeepSeek License v1.0 with Attachment A restrictions | 671B / 37B active; not local | Rejected |
| — | zai-org/GLM-4.7-Flash `7dd2089` | Pass: MIT | 31.2B / ~3B active MoE, 202K, en/zh focused, no Arabic claim | Not selected (Arabic target) |
| — | allenai/Olmo-3.1-32B-Instruct `ac0587e` | Pass: Apache-2.0 | 32B dense, English-only, 64K | Not selected (Arabic, 32 GB) |

## Base vs instruction-tuned checkpoint

Kiln adopts the **instruction-tuned** `Qwen/Qwen3-14B` rather than
`Qwen3-14B-Base`. Reasons: v0.0.1 needs a working chatbot and coding agent
immediately; the post-trained model already handles multi-turn chat, tool
calling, English and Arabic; and Kiln's adaptation budget (LoRA/QLoRA on
consumer hardware) favours a model that starts with strong behaviour. A base
checkpoint would need a larger continued-pretraining and alignment budget to
reach the same chat quality and none is available on the current hardware. The
instruction tuning does not restrict modification or commercial use under
Apache-2.0.

## Adaptation strategy

1. **Baseline evaluation** with `eval/baseline-suite.json` against the pinned
   checkpoint through the local runtime (`eval/run-baseline.mjs`). Record the
   scores before any training.
2. **Continued pretraining (LoRA)** on curated, licence-cleared domain text
   (programming, web/app development, English/Arabic language), keeping the
   original tokenizer and embedding layers unchanged.
3. **Supervised fine-tuning (QLoRA)** on reviewed Kiln conversations and
   builder/tool trajectories with assistant-only loss.
4. **Preference optimisation (DPO)** using human preferences and verified
   executable outcomes only.
5. **Personality** through the runtime system prompt plus SFT/DPO examples
   (`docs/KILN_PERSONALITY.md`).
6. **Distillation (later):** Qwen3-14B may legally serve as a teacher for a
   smaller Kiln model under Apache-2.0; the distilled model still carries
   Apache-2.0 notices. Target: a Qwen3.5-4B-class or smaller model for 8 GB
   machines; evaluate licence and runtime support before starting.

## Resource estimate

| Resource | Qwen3-14B Q4_K_M | Notes |
|---|---:|---|
| Weight file | 9.0 GB (9,001,752,960 bytes) | Pinned SHA-256 in manifest |
| Runtime RAM/VRAM (4K ctx) | ~10–11.5 GB | Weights + compute buffers + KV cache; measure with `benchmark:runtime` |
| Practical hardware | 16 GB RAM (CPU, slower) or 8–12 GB VRAM GPU | Minimum viable class; not an 8 GB machine |
| Training VRAM (QLoRA 4-bit) | ~8.5–12 GB | Third-party reports for Qwen3-14B; not measured here (no GPU) |
| Full BF16 fine-tune | ~30 GB+ weights plus optimizer states | Multi-GPU workstation only |
| Small tier (distilled, later) | 3–6 GB | Needed for 8 GB machines; not built yet |

Active parameters are not memory requirements: Qwen3-14B is dense (all 14.77B
parameters active per token). Sparse candidates such as gpt-oss-20b (3.6B
active) still need their full 12.8 GiB weight set in memory.

## What was not done here

No checkpoint was downloaded or benchmarked on this machine (no CUDA GPU,
9 GB download not performed). Capability claims above come from model cards and
primary framework documentation; the first local action is to run
`model:fetch-gguf`, `runtime:doctor`, then `eval:baseline` and record the
measured baseline before any training.
