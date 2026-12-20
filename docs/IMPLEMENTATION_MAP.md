# Kiln implementation map (audit and status, 2026-12-20)

Legend for each feature: **Code** (implemented), **Test** (automated test
passes), **Model** (exercised with a real model), **Hardware** (measured on
real hardware), **Users** (ready for a normal user). `no` means not done or not
verified on this machine.

| Area | Code | Test | Model | Hardware | Users | Real status and gap |
|---|---|---|---|---|---|---|
| Base checkpoint | yes | yes | no | no | no | Manifest corrected to `Qwen/Qwen3-14B-Base` rev `0b0bd37…`, Apache-2.0, 18 file hashes, base model card and notice. No weights downloaded. |
| Model manager | yes | yes | no | no | no | Resumable download, SHA-256 verification, safe formats and working copy exist; GGUF variants pinned. Never fetched a real checkpoint here. |
| Local runtime | yes | yes | no | no | no | Loopback llama.cpp client, launcher, doctor and budgets exist. No `llama-server` binary and no GGUF on this machine; no real reply has ever streamed. |
| Training pipeline | yes | yes | no | no | no | Gates, prepare, dry-run plans, checkpoint registry, plus new merge/export scripts with provenance. Identity data prepared (14 SFT, 10 DPO). Real training/merge/export not run (no GPU, no llama.cpp). |
| Kiln identity | yes | yes | no | no | partial | Identity spec v2, runtime prompt `kiln-persona-v2`, 14 multi-turn SFT examples EN+AR, 10 DPO pairs, 12-task identity suite. Prompt-only consistency untested with a real model; trained behaviour does not exist yet. |
| Chat UI | yes | partial | no | no | partial | New: rename/delete chats, regenerate, edit/resend, copy-code button, mode selector, first-run setup card, avatar. Existing streaming, stop, history, markdown. UI flows covered by source contracts, not a real browser run with a live runtime here. |
| Memory and privacy | yes | yes | no | no | partial | Device memory and opt-in shared learning exist with tests; private-by-default localStorage. Real multi-turn memory with a model unverified. |
| Voice | yes | partial | no | no | no | Local manifest, whisper.cpp/Piper service, loopback HTTP, worker proxy with auth/limits, mic + transcript + Listen/pause/stop UI, settings section, text-only fallback. Tested with mocked runners/HTTP; no binary/model/microphone run. Default voice is not unique or trained. |
| Visual brand | partial | yes | n/a | n/a | partial | Warm paper/ink design, kiln mark, avatar SVG, setup card, edit banner, code blocks, dark mode and a11y fixes exist. No full visual inspection of the new states was done. |
| Builder / agent | yes | yes | no | no | no | Node agent, DAG planner, patch, verify, snapshots, QA client and local adapter exist and are unit tested. All runs use `dry-run`; no real model drives the agent. |
| Evaluation | yes | yes | no | no | no | Frozen 24-task baseline suite and 12-task identity suite with runner; both latest results are `not_run` (`runtime_unreachable`). No scores. |
| Benchmarks | yes | yes | no | no | no | Runtime and local-agent benchmark scripts exist; no measurement recorded. |
| Worker / deploy | yes | yes | no | n/a | partial | Live at `kiln.zaidthaersaadeh.workers.dev`; Worker now reports `Qwen3-14B-Base`, `kiln-persona-v2`, and proxies audio only to loopback. |
| Security | yes | yes | n/a | n/a | partial | CSP, origin checks, auth gates, audio loopback restriction + limits, microphone restricted to self. See `docs/SECURITY_REVIEW.md`. Real-model prompt risks untested. |
| Release docs | yes | yes | n/a | n/a | partial | STATUS, NEXT_STEPS, TRAINING_PLAN, MODEL_SELECTION, MODEL_LICENSE_AUDIT, KILN_PERSONALITY, IMPLEMENTATION_MAP, GATES updated honestly. No release claimed. |
