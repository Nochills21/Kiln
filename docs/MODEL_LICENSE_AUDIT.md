# Model licence audit (Kiln transformation, 2026-12-20)

Scope: the pinned foundation in `model/manifest.json` and its redistribution
terms. Not legal advice; verify primary sources before commercial release.

## Selected foundation — Qwen/Qwen3-14B-Base

| Field | Value |
|---|---|
| Source | https://huggingface.co/Qwen/Qwen3-14B-Base/tree/0b0bd3732e2c374d483664439ea334928b65f304 |
| Revision | `0b0bd3732e2c374d483664439ea334928b65f304` |
| Licence | Apache License 2.0 |
| Licence file | Copied unchanged to `model/LICENSE` (sha256 `832dd9e0…`) |
| Model card | Base model card copied to `model/QWEN_MODEL_CARD.md` |
| Notice | `model/NOTICE` names Qwen3-14B-Base, Alibaba Cloud/Qwen, the pinned revision, the licence and the files changed |
| Modification rights | Apache-2.0 allows use, reproduction, modification and derivative works, including commercial, with attribution and notice retention |
| Obligations | Keep `LICENSE`, `NOTICE` and upstream notices; state significant changes (Kiln adaptation data/weights); do not imply Qwen endorses Kiln |
| Decision | **Pass. Selected as the v0.0.2 foundation.** |

### GGUF quantisation of the base

`mradermacher/Qwen3-14B-Base-GGUF` at revision
`7c835dd1a0c22634be5569f4d583279c7eb9cae0` provides third-party GGUF
quantisations of the same base checkpoint (Q4_K_M, Q5_K_M, Q6_K pinned by size
and SHA-256 in `model/manifest.json`). The repository page carries Apache-2.0
terms inherited from Qwen3-14B-Base. These files are baseline only, not Kiln
weights. Kiln's own derived GGUFs must be packed with `model/LICENSE` and
`model/NOTICE` plus a provenance record.

### Base versus instruct

`Qwen/Qwen3-14B` is the earlier v0.0.1 choice (Apache-2.0, revision
`40c069824f4251a91eefaf281ebe4c544efd3e18`). It is not wrong legally, but it is
instruction-tuned with another product's assistant persona. It is replaced as
the foundation by `Qwen/Qwen3-14B-Base`. The uint8 byte-level licence file is
identical between both repositories.

## Other checkpoints reviewed

- **Mistral Small 3.x 24B** — permissive, but 32 GB class for local inference; not chosen.
- **Gemma 3** — extra use restrictions pass through to derivatives; rejected.
- **Gemma 4** — Apache-2.0; a future candidate, not chosen for v0.0.2.
- **DeepSeek / large MoE models** — custom terms or memory requirements make them poor local foundations.
- **Smaller Qwen3 dense models** — Apache-2.0; reserved as distillation targets for Kiln Small / Kiln Minimal.

## Identity data licence

Own-authored Kiln identity data (`training/adapt/data/identity/*.jsonl`) uses
the repository's `Kiln-Owned-1.0` licence code with provenance
`human_authored`, `source_id` `kiln-identity-v1`, approved in
`training/adapt/manifests/datasets.json`. No third-party conversations or
private user data are included.

## Audio components (not shipped as weights)

Whisper.cpp and Piper are MIT-licensed local tools. Voice models vary by
speaker licence and are **not** shipped or selected in this repository
(`audio/manifest.json`). No cloned voice is used; Kiln's default voice profile
is an unmodified licensed Piper voice and is described that way.

## Required notices for any distributed Kiln checkpoint

1. `model/LICENSE` (Apache-2.0) and `model/NOTICE`.
2. A provenance record naming the base id, base revision, adapter/merge steps
   and SHA-256 of released files.
3. Clear wording that the base weights were created by Qwen and adapted by Kiln.
