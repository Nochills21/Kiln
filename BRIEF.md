# Kiln: brief (model transformation, 2026-12-20)

**What it is:** Kiln is a local-first AI product: a multi-turn chatbot,
software builder and coding partner powered by a Kiln-adapted open-weight model
that runs only on the user's computer.

**For:** A single person on their own machine. First action: open Kiln, start a
chat (by typing or speaking), or hand it a brief to build or fix software. The
answer streams from the local Kiln runtime; when the model or runtime is
missing, the UI says so and shows the install steps.

**Success in month one:** a corrected base-model foundation (base, not
instruct, checkpoint), a complete Kiln identity spec plus reviewed English and
Arabic identity datasets and preference pairs, a complete local chatbot UI
(conversations, rename/delete, stop, regenerate, edit/resend, copy, memory
controls, first-run setup), local voice input/output with text fallback, an
adapter-to-GGUF merge/quantise/benchmark path, a real training handoff for a
CUDA machine, and passing security, test and launch checks.

## Scope (this pass)

- **Audit:** `docs/IMPLEMENTATION_MAP.md` separates code, tests, real-model
  runs, hardware measurements and user readiness.
- **Foundation:** switch the pinned base from `Qwen/Qwen3-14B` (instruct /
  thinking) to `Qwen/Qwen3-14B-Base` after licence, revision and file-hash
  verification. Keep upstream notices and hashes. No random init.
- **Identity:** full written specification, runtime identity prompt v2, curated
  English and Arabic multi-turn SFT examples, human-authored DPO preference
  pairs, and offline identity/consistency tests.
- **Chatbot:** full conversation controls (new, history, multiple chats,
  rename, delete, stop, regenerate, edit and resend, copy, markdown/code
  highlighting), first-run setup and model-download guidance, memory controls,
  settings, clear offline/error states. Keep the existing plain HTML/CSS/JS PWA
  and Cloudflare Worker plus Node/Python backend.
- **Voice:** local-only speech layer: loopback audio service wrapping
  whisper.cpp (speech to text) and Piper (text to speech), Worker proxy routes,
  browser recording/playback controls, per-user voice settings, text-only
  fallback when components or models are missing.
- **Training path:** keep `training/adapt/` gates, add base-model config,
  identity data pipeline, adapter merge script, GGUF conversion/quantisation
  commands, and a single reproducible handoff script. Real training and
  quantisation stay blocked until a CUDA GPU or suitable hardware exists.
- **Evaluation and performance:** frozen baseline suite kept; add a Kiln
  identity/consistency suite and an audio/voice checklist; extend the
  benchmark script to cover variants. No numbers are invented.
- **Docs:** update README, `docs/MODEL_SELECTION.md`,
  `docs/MODEL_LICENSE_AUDIT.md`, `docs/KILN_PERSONALITY.md`,
  `docs/ARCHITECTURE.md`, `docs/STATUS.md`, `docs/NEXT_STEPS.md`,
  `docs/SECURITY_REVIEW.md`, `docs/TEST_REPORT.md`, `docs/LAUNCH_CHECKLIST.md`.

**Not in this pass:** trained Kiln weights (no GPU, no 9 GB download),
hosted/cloud inference, fine-tuning on private user conversations without
per-record consent, voice cloning of a real person, a custom trained voice
(the default licensed voice is labelled as such).

## Design

- Existing Kiln visual style stays the base: warm paper/ink palette, Archivo and
  Manrope fonts, kiln-arch mark. Add a Kiln avatar/system asset and consistent
  dark/light tokens, empty/loading/offline/error states, and audio controls.
- Honesty rules: never show model features as working when runtime or audio
  components are missing. No hosted LLM fallback. Upstream model notices stay
  in `model/`.

## Stack

- Existing repository stack: Cloudflare Worker + D1 + static PWA assets,
  Node 22+ agent/runtime scripts, Python 3.12 adaptation pipeline, llama.cpp
  `llama-server` on loopback. Convio's Next.js + AI SDK default is set aside
  because it would duplicate the existing product and contradict local-only
  inference.
- New: `audio/` Node loopback service (whisper.cpp + Piper adapters). No cloud
  audio or LLM dependencies.

## Content and integrations

- Identity datasets are authored in-repo under a project-owned licence
  recorded in the dataset manifest; they pass licence, provenance, dedup, PII
  and contamination gates. Evaluation prompts stay isolated from training.
- Public datasets stay `candidate` until a revision is pinned and reviewed.
- Accounts: none new. Cloudflare and Google OAuth already exist; audio and
  model weights are local files outside Git.

## Constraints and risks

- This machine has no CUDA GPU, no llama.cpp binary, no GGUF and no Python
  training stack installed. Real baseline, training, merge, quantisation and
  hardware benchmarks are handed off with exact commands and marked not run.
- 9 GB GGUF and voice models are not committed or downloaded here; download
  and checksum verification are implemented but unmeasured.
- Qwen3-14B-Base has no inherited chat template. Kiln supplies its own
  conversation template for the base checkpoint; the manifest records this.

## Assumptions (please check)

- Qwen3-14B-Base is the foundation. If it proves unsuitable on real hardware,
  the manifest and configs switch back without changing product code.
- The published Workers URL is a landing/app shell only; real model chat runs
  on the user's loopback runtime.
- Audio components are optional add-ons with clear missing-component errors.
