# Kiln

Kiln is a local-first AI assistant and software builder. Kiln v0.0.1 adopts a
large, permissively licensed open-weight language model, transforms it into
Kiln through continued pretraining, supervised fine-tuning and preference
optimisation, gives it Kiln's own personality and behaviour, and runs it fully
offline on the user's machine.

- **Base checkpoint:** [Qwen/Qwen3-14B-Base](https://huggingface.co/Qwen/Qwen3-14B-Base)
  at revision `0b0bd3732e2c374d483664439ea334928b65f304`, licence **Apache-2.0**.
- **Provenance:** the inherited weights, architecture and tokenizer were created
  by Qwen (Alibaba Cloud), not by Kiln. Kiln adapts them and keeps the upstream
  licence and notices (`model/LICENSE`, `model/NOTICE`, `model/QWEN_MODEL_CARD.md`).
- **Runtime:** llama.cpp `llama-server` on loopback (`127.0.0.1`) with the pinned
  Q4_K_M GGUF. There is no hosted model fallback.

The previous from-scratch 6B plan, the `kiln_model/` mini-transformer and the
legacy lexical/vector retrieval model were retired in the v0.0.1 reset. See
`docs/STATUS.md` and `docs/archive/LEGACY_RETRIEVAL.md`.

## What is in the repository

| Path | Purpose |
|---|---|
| `model/` | Pinned checkpoint manifest (revision, SHA-256 file list, licence, notice, model card). No weights in Git. |
| `runtime/` | Loopback inference client, adaptive budgets, managed `llama-server` launcher, runtime doctor. |
| `intelligence/` | Kiln personality prompt (v2), conversation shaping, opt-in private memory rules. |
| `audio/` | Local speech service: whisper.cpp STT and Piper TTS on loopback, no cloud speech. |
| `training/adapt/` | Adaptation pipeline: data gates, identity datasets, CPT, SFT, DPO, LoRA merge, GGUF export/quantisation, checkpoint registry. |
| `eval/` | Frozen baseline suite, identity suite and runner. |
| `worker/`, `public/`, `studio/` | Cloudflare Worker app: chat UI, local-runtime chat streaming, deterministic page/app builder, auth, shared learning, sites. |
| `agent/` | Node coding agent: perception, planning DAG, patching, verification, repair, host-enforced permissions. |
| `browser/` | Private Playwright QA and research service on loopback. |
| `docs/` | Authoritative engineering documents. |
| `brain/` | Project memory (use the CLI only; see `BRAIN.md`). |

## Quick start (local)

Requirements: Node 22+, npm, Python 3.12 for training tools, and a llama.cpp
`llama-server` binary for local inference.

```bash
npm install
npm run model:status        # shows pinned manifest and local storage state
npm run model:fetch-gguf    # downloads Qwen3-14B-Base.Q4_K_M.gguf (~9 GB) with SHA-256 check
KILN_LLAMA_SERVER_PATH=/path/to/llama-server npm run runtime:doctor
KILN_LLAMA_SERVER_PATH=/path/to/llama-server npm run runtime:serve
npm run dev                 # Worker UI on loopback; /api/chat streams from the runtime
```

When the model or runtime is not running, `/api/chat` returns `503
model_unavailable` with install steps, and `/api/status` reports the runtime
state. The UI shows that state instead of an answer.

Optional environment (`.dev.vars` for Wrangler, `.env` for scripts):

| Variable | Purpose |
|---|---|
| `KILN_MODEL_DIR` | Where weights live (default `~/.kiln/models`). |
| `KILN_LLAMA_SERVER_PATH` | `llama-server` executable for managed runtime mode. |
| `KILN_MANAGED_MODEL_PATH` | GGUF path; defaults to the pinned downloaded GGUF. |
| `KILN_RUNTIME_URL` | Loopback runtime URL (default `http://127.0.0.1:18080/v1`). Remote URLs are refused. |
| `KILN_RUNTIME_API_KEY` | Bearer token when the runtime requires one. |
| `KILN_RUNTIME_MAX_TOKENS`, `KILN_RUNTIME_CONTEXT_TOKENS` | Optional budget override. |

## Checks

```bash
npm run typecheck                      # syntax checks + TypeScript for core/browser/studio
npm test                               # Node test suite (skips browser tests)
npm run test:browser                   # Playwright/jsdom page journeys
npm run browser:test                   # Playwright browser package tests
node --test tests/eval-runner.test.mjs # offline tests of the frozen eval harness
npm run train:test                     # Python adaptation pipeline tests (no GPU needed)
npm run verify:reset                   # reset invariants: manifest, legacy removal, docs, brain
npm run eval:baseline                  # frozen baseline suite; records "not_run" if no runtime
npm run dev -- --port 8787 --ip 127.0.0.1   # then, in another shell:
npm run a11y:audit -- http://127.0.0.1:8787  # axe WCAG A/AA
node scripts/design-audit.mjs http://127.0.0.1:8787
```

See `TEST-PLAN.md`, `docs/TEST_REPORT.md` and `docs/SECURITY_REVIEW.md`.

## Deploy, secrets, accounts and rollback

Kiln v0.0.1 is local-first: run it with `npm run dev` + `npm run runtime:serve`.
A hosted Cloudflare Worker serves the landing/legal pages, auth, shared
learning, published sites and research, but **cannot reach your loopback
llama.cpp runtime** — hosted `/api/chat` deliberately returns `503
model_unavailable` with no hosted fallback, and hosted `/health` reports
degraded for the same reason.

The deployment code is ready; a live deploy is an open handover item. Full
sequence and exact commands are in `docs/production.md` and
`docs/LAUNCH_CHECKLIST.md`. Summary:

- **Accounts:** Cloudflare (Worker + D1, optional R2 for backups), Google OAuth
  client for sign-in, optional Brave Search key for web research. No model
  provider account is used.
- **Secrets:** set with `wrangler secret put GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET` (32+ chars), optionally
  `KILN_OWNER_CLAIM` / `KILN_OWNER_EMAILS`, `BRAVE_SEARCH_API_KEY`,
  `ERROR_WEBHOOK_URL`. Deploy uses repository secret `CLOUDFLARE_API_TOKEN` and
  variable `CLOUDFLARE_ACCOUNT_ID`. Run `npm run deploy:check` first; it prints
  no secret values.
- **Database:** set the real `database_id` in `wrangler.jsonc`, apply
  `worker/schema.sql` with `--remote`, and keep the D1 backup workflow's R2
  bucket/private storage.
- **Rollback:** `npx wrangler deployments list`, then
  `npx wrangler rollback <deployment-id>`; for data, use D1 Time Travel or the
  nightly dump in `docs/production.md`.
  - **Live deployment:** https://kiln.zaidthaersaadeh.workers.dev (Worker `kiln`,
  deployed 2026-12-20, version `1d2158e6-1edb-4169-9c6f-5489aca5d3e0`,
  redeployed with the `usb` Permissions-Policy fix as version
  `d17e3c2a-3bba-422e-a572-a56b8fdc9e22`). Hosted `/api/chat` still answers
  `503 model_unavailable` because a Cloudflare Worker cannot reach the loopback
  runtime; local chat needs `runtime:serve`.

## Training

See `docs/TRAINING_PLAN.md`, `training/adapt/README.md`,
`training/kaggle/README.md` and the owner steps in
`training/kaggle/KAGGLE_SETUP.md`. Training needs a CUDA GPU; this laptop has
none, so v0.0.4 is prepared to train on Kaggle's free T4
(`training/kaggle/kiln_sft_dpo.ipynb`, not run on Kaggle yet). The training loop
and 0.6B export path were smoke-tested on CPU with `Qwen/Qwen3-0.6B-Base`
(`training/kaggle/smoke_cpu.py`); real 14B training, merge and evaluation are
still open. Without a GPU you can run the dry-run plans and the unit tests,
including `node --test tests/identity.test.mjs` and
`python -m unittest discover -s training/kaggle/tests -t .`.

## Documentation

- `docs/ARCHITECTURE.md` — how the pieces fit.
- `docs/MODEL_SELECTION.md` — candidates, ranking, recommendation.
- `docs/MODEL_LICENSE_AUDIT.md` — licence and provenance audit per candidate.
- `docs/TRAINING_PLAN.md` — CPT, SFT, preference optimisation, data gates.
- `docs/KILN_PERSONALITY.md` — personality and behaviour specification.
- `docs/BASELINE_FINDINGS.md` — measured base-model results, failed tasks, weaknesses and next actions.
- `docs/PERFORMANCE.md` — hardware profiles, measured CPU-only numbers and the 16 GB verdict.
- `docs/ROADMAP.md` — implementation sequence.
- `docs/MILESTONE_v0.0.3.md` — v0.0.3 plan and gate status: real runtime, measured baseline, performance and voice.
- `docs/STATUS.md` — what is implemented, tested, measured and not run.
- `docs/SECURITY_REVIEW.md`, `docs/TEST_REPORT.md`, `TEST-PLAN.md` — test and security gate records.
- `docs/production.md` — deploy, secrets, accounts, rollback, backups and monitoring.
- `docs/LAUNCH_CHECKLIST.md` — launch checklist with done / not applicable / open items.

## Licence

Kiln is proprietary: all rights reserved (see `LICENSE`). The adopted base model
and its notices keep their own licence (`model/LICENSE`, `model/NOTICE`).
Third-party components such as vendored skills and fonts keep their licences.
