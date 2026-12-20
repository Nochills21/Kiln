# Model licence audit (Kiln v0.0.1)

Audit date: 2026-12-20. Scope: serious open-weight candidates for Kiln's base.
This is a technical licence review, not legal advice. Sources checked: model
cards, repository `LICENSE` files and designated licence pages on Hugging Face
and vendor sites. An inference-licence conclusion is never taken from a code
licence or a dataset licence.

Gate rule: a candidate may be adopted only if its weights permit modification,
continued training, commercial deployment and redistribution, keep required
notices without forcing provider branding into Kiln's product UI (beyond
notices), and have clear derivative rights and a separate acceptable-use policy
that Kiln can comply with.

## Selected base

### Qwen/Qwen3-14B — revision `40c069824f4251a91eefaf281ebe4c544efd3e18`

| Field | Value |
|---|---|
| Weights licence | **Apache License 2.0** (`LICENSE` in repo, 11,343 bytes, SHA-256 `832dd9e00a68…`) |
| Source | https://huggingface.co/Qwen/Qwen3-14B/tree/40c069824f4251a91eefaf281ebe4c544efd3e18 |
| Base model tag | `base_model:Qwen/Qwen3-14B-Base` (Apache-2.0) |
| Separate AUP | None found in the repository. |
| Commercial use / modification / derivatives / redistribution | Allowed under Apache-2.0, including closed derivatives and model-as-a-service. |
| Obligations | Include a copy of the licence; keep copyright, patent, trademark and attribution notices; mark modified files as changed; include any `NOTICE` file. |
| UI branding | Not required. Kiln can brand the product as Kiln. |
| Trademark | No trademark rights granted (Apache-2.0 §6); do not imply Qwen endorsement. |
| Outputs | No restriction in the licence. |
| Notice kept by Kiln | `model/LICENSE`, `model/NOTICE`, `model/QWEN_MODEL_CARD.md`. |
| Decision | **Pass. Selected as Kiln v0.0.1 base.** |

## Candidates audited

### openai/gpt-oss-20b — revision `6cee5e81ee83917806bbde320786a8fb61efebee`

- Weights licence: **Apache-2.0** (`LICENSE` in repo).
- Separate policy: `USAGE_POLICY` (about 200 bytes) — "By using OpenAI gpt-oss-20b, you agree to comply with all applicable law." No further prohibited-use list found.
- Source: https://huggingface.co/openai/gpt-oss-20b/tree/6cee5e81ee83917806bbde320786a8fb61efebee
- Commercial/modification/derivatives: allowed; Apache-2.0 notices and modified-file marks required; no UI branding requirement.
- Decision: **Pass licence gate. Not selected for v0.0.1** (Arabic not listed; 12.8 GiB MXFP4 weights, ~14.9–15.5 GB runtime, ~42 GB BF16 for TRL training; Unsloth reports 14 GB VRAM QLoRA).

### Qwen/Qwen3.8-27B — revision `37561816e66b5b9153b1b64c10968c18c1e6f4a0`

- Weights licence: **Apache-2.0**. No separate AUP found.
- Source: https://huggingface.co/Qwen/Qwen3.8-27B/tree/37561816e66b5b9153b1b64c10968c18c1e6f4a0
- Obligations: standard Apache-2.0 notices; no UI branding.
- Decision: **Pass licence gate. Not selected for v0.0.1** — 27.8B parameters, Q4 needs a 32 GB machine. Candidate for the high-performance tier.

### google/gemma-4-12B-it — revision `43c9d014b231474fa7212dbb48a762566c2b255d`

- Weights licence: **Apache-2.0**, designated by Google's Gemma 4 licence page (https://ai.google.dev/gemma/apache_2). Gemma 4 is separate from Gemma 3; the old Gemma Terms of Use do **not** apply to Gemma 4.
- Obligations: Apache-2.0 notices; no UI branding. Google publishes intended-use/prohibited-use guidance separately; no contractual AUP was found incorporated into the Gemma 4 Apache licence.
- Decision: **Pass licence gate. Alternative** — runtime and fine-tuning support for this new multimodal-class model were not verified here. Re-evaluate with a measured benchmark before adopting.

### mistralai/Ministral-3-8B-Instruct-2512 — revision `d2ff65a33fc5f72d77a65a2bc366feefd44ca320`

- Weights licence: **Apache-2.0** embedded in the model card.
- Extra card sentence: the card also states the model must not be used to infringe third-party rights. This is separate from the Apache text and creates a small contractual ambiguity.
- Source: https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512/tree/d2ff65a33fc5f72d77a65a2bc366feefd44ca320
- Decision: **Pass with note. Not selected for v0.0.1** — llama.cpp and Unsloth support unverified; card wording to review. Note: older `Ministral-8B-Instruct-2410` is under the non-commercial Mistral Research License and is **not** usable.

### mistralai/Mistral-Small-3.2-24B-Instruct-2506 — revision `95a6d26c4bfb886c58daf9d3f7332c857cb27b43`

- Weights licence: **Apache-2.0** with the same extra non-infringement sentence in the card.
- Decision: **Pass with note. Not selected for v0.0.1** — 24B dense, 32 GB class.

### meta-llama/Llama-3.1-8B-Instruct (`0e9e39f`) and Llama-3.3-70B-Instruct (`6f6073b`)

- Weights licence: **Llama 3.1 / 3.3 Community License Agreement** (custom, not OSI-approved).
- Incorporated policy: Acceptable Use Policy (https://www.llama.com/llama3_1/use-policy, https://www.llama.com/llama3_3/use-policy).
- Restrictions: commercial use allowed below 700M monthly active users; **prominent "Built with Llama" attribution required in product UI/docs**; distributed fine-tunes must have a name beginning with "Llama"; AUP prohibitions travel with derivatives; gated download. Only eight officially supported languages; Arabic is not among them.
- Decision: **Fail licence gate** for Kiln's requirement of no mandatory provider branding and free derivative naming; also weak Arabic fit.

### google/gemma-3-12b-it — revision `96b6f1eccf38110c56df3a15bffe176da04bfd80`

- Weights licence: **Gemma Terms of Use** (last modified 2026-04-01, https://ai.google.dev/gemma/terms), which incorporates the Gemma Prohibited Use Policy (https://ai.google.dev/gemma/prohibited_use_policy).
- Obligations: provide the agreement; incorporate Section 3.2 use restrictions into downstream terms; notify users; mark modified files; ship the `Notice` text "Gemma is provided under and subject to the Gemma Terms of Use found at gemma.ai/resources/terms." No UI branding required, but derivative use restrictions travel and Google can restrict non-compliant usage.
- Decision: **Fail licence gate for v0.0.1** — extra contractual use restrictions and pass-through terms compared with Apache-2.0. Do not confuse with Gemma 4 (Apache-2.0).

### deepseek-ai/DeepSeek-R1-Distill-Qwen-7B — revision `916b56a44061fd5cd7d6a8fb632557ed4f724f60`

- Weights licence: **MIT** (card explicitly permits commercial use, modification, derivatives and distillation). Base is Qwen2.5 (Apache-2.0); the MIT tag is consistent with that base.
- Note: `DeepSeek-R1-Distill-Llama-8B/70B` carry the Llama licence instead, despite the MIT tag. Never infer a distill's licence from its tag alone.
- Decision: **Pass licence gate. Not selected** — reasoning specialist; tool calling and Arabic not advertised as supported.

### deepseek-ai/DeepSeek-V3

- Weights licence: custom **DeepSeek License Agreement v1.0** (`LICENSE-MODEL`), with Attachment A use restrictions and downstream notice/incorporation duties; later V3.1/V3.2 releases use MIT but are still 671B-class models.
- Decision: **Fail for local v0.0.1** — 671B total / 37B active, not local; custom licence terms on V3.

### microsoft/phi-4 — revision `2db69c1c3e91a05d2c64a3185acfbaf36f744e25`

- Weights licence: **MIT**. No separate AUP found; no UI attribution required.
- Decision: **Pass licence gate. Not selected** — English-only, 16K context, 14.7B dense.

### HuggingFaceTB/SmolLM3-3B — revision `fcdab600285a1a9288ed2b08a38e2499bb9cca79`

- Weights licence: **Apache-2.0**. No separate AUP; no UI attribution required.
- Decision: **Pass licence gate.** Not selected for v0.0.1 base; Arabic is not claimed as supported. Possible small-tier candidate / distillation target if Arabic evaluation is acceptable.

### zai-org/GLM-4.7-Flash — revision `7dd20894a642a0aa287e9827cb1a1f7f91386b67`

- Weights licence: **MIT** (Copyright 2026 Z.AI). No separate AUP found.
- Decision: **Pass licence gate. Not selected** — English/Chinese focus, no Arabic claim.

### allenai/Olmo-3.1-32B-Instruct — revision `ac0587e4a7744a551c059d8cd17ba220bc940dae`

- Weights licence: **Apache-2.0**.
- Decision: **Pass licence gate. Not selected** — English-only, 32B dense needs quantization on 32 GB.

## Required notices for Kiln distributions

Every Kiln model release, installer or distribution that includes the adopted
weights or derivatives must include:

1. A copy of Apache License 2.0 (`model/LICENSE`).
2. `model/NOTICE` naming Qwen3-14B (Alibaba Cloud / Qwen), the pinned source
   revision and the licence.
3. The upstream model card (`model/QWEN_MODEL_CARD.md`).
4. A statement that modified files and derived checkpoints are changed from the
   upstream checkpoint.

Kiln's product UI is branded Kiln and requires no third-party model branding,
but these notice obligations must not be removed. Kiln must not state or imply
that the inherited weights, architecture or tokenizer were created by Kiln.

## Source URLs

- Qwen3-14B: https://huggingface.co/Qwen/Qwen3-14B/tree/40c069824f4251a91eefaf281ebe4c544efd3e18 · LICENSE https://huggingface.co/Qwen/Qwen3-14B/blob/40c069824f4251a91eefaf281ebe4c544efd3e18/LICENSE · GGUF https://huggingface.co/Qwen/Qwen3-14B-GGUF
- gpt-oss-20b: https://huggingface.co/openai/gpt-oss-20b · USAGE_POLICY in repo
- Qwen3.8-27B: https://huggingface.co/Qwen/Qwen3.8-27B/blob/main/LICENSE
- Gemma 4 licence page: https://ai.google.dev/gemma/apache_2
- Gemma 3 terms: https://ai.google.dev/gemma/terms · Prohibited use: https://ai.google.dev/gemma/prohibited_use_policy
- Llama 3.1 licence: https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct/blob/main/LICENSE · AUP https://www.llama.com/llama3_1/use-policy
- Mistral cards: https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512 · https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506
- DeepSeek: https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B · https://huggingface.co/deepseek-ai/DeepSeek-V3/blob/main/LICENSE-MODEL
- Phi-4: https://huggingface.co/microsoft/phi-4/blob/main/LICENSE
- SmolLM3: https://huggingface.co/HuggingFaceTB/SmolLM3-3B
- GLM-4.7-Flash: https://huggingface.co/zai-org/GLM-4.7-Flash/raw/main/LICENSE
- OLMo 3.1: https://huggingface.co/allenai/Olmo-3.1-32B-Instruct

External terms can change independently of repository SHAs; re-check before a
new model release.
