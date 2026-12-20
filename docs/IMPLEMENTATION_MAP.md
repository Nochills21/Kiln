# Kiln implementation map (audit, 2026-12-20)

Legend for each feature: **Code** (implemented), **Test** (automated test
passes), **Model** (exercised with a real model), **Hardware** (measured on
real hardware), **Users** (ready for a normal user). `no` means not done or not
verified on this machine.

| Area | Code | Test | Model | Hardware | Users | Real status and gap |
|---|---|---|---|---|---|---|
| Base checkpoint | yes | yes | no | no | no | Manifest pinned `Qwen/Qwen3-14B` at `40c0698…`, which is the instruct/thinking checkpoint. The directive requires a base checkpoint: `Qwen/Qwen3-14B-Base` at `0b0bd37…` exists, Apache-2.0. No weights are downloaded. |
| Model manager | yes | yes | no | no | no | Resumable download, SHA-256 verification, safe formats and working copy exist. Never fetched a real checkpoint here. |
| Local runtime | yes | yes | no | no | no | Loopback llama.cpp client, launcher, doctor and budgets exist. No `llama-server` binary and no GGUF on this machine; no real reply has ever streamed. |
| Training pipeline | partial | partial | no | no | no | Gates, prepare, dry-run plans and checkpoint registry exist. Base is wrong (instruct), there is no merge step, no identity dataset and no GPU. |
| Kiln identity | partial | partial | no | no | no | Runtime prompt v1 only. No identity dataset, no preference pairs, no trained behaviour, no identity eval suite. |
| Chat UI | partial | partial | no | no | no | Single chat per persona in localStorage with streaming, stop, history archive and markdown. Missing: multiple named conversations, rename/delete chat, regenerate, edit/resend, copy code button, first-run setup, voice controls. |
| Memory and privacy | yes | yes | no | no | partial | Device memory (localStorage) and opt-in shared learning exist with tests. No memory editing UI verified. |
| Voice | no | no | no | no | no | No audio code, no STT/TTS manifest, no microphone UI, no voice settings. |
| Visual brand | partial | yes | n/a | n/a | partial | Warm paper/ink design, kiln mark, fonts, dark mode and a11y fixes exist. No avatar/identity asset, no audio/offline design, no first-run screen. |
| Builder / agent | yes | yes | no | no | no | Node agent, DAG planner, patch, verify, snapshots, QA client and local adapter exist and are unit tested. All runs use `dry-run`; no real model drives the agent. |
| Evaluation | partial | yes | no | no | no | Frozen 24-task baseline suite and runner exist; latest result is `not_run` (`runtime_unreachable`). No identity suite, no audio checks. |
| Benchmarks | yes | yes | no | no | no | Runtime and local-agent benchmark scripts exist; no measurement has been recorded. |
| Worker / deploy | yes | yes | no | n/a | partial | Live at `kiln.zaidthaersaadeh.workers.dev`; signed-out checks pass. Hosted chat correctly reports the runtime is unreachable (503/401). |
| Security | yes | yes | n/a | n/a | partial | `npm audit` clean, CSP tightened, gitleaks clean. Local legacy keys still need rotation (user action). |
