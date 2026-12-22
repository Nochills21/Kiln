# Kiln implementation map (audit and status, 2026-12-22, v0.0.3)

Legend for each feature: **Code** (implemented), **Test** (automated test
passes), **Model** (exercised with a real model), **Hardware** (measured on
real hardware), **Users** (ready for a normal user). `no` means not done or not
verified on this machine.

| Area | Code | Test | Model | Hardware | Users | Real status and gap |
|---|---|---|---|---|---|---|
| Base checkpoint | yes | yes | yes | yes | no | Manifest pins `Qwen/Qwen3-14B-Base` rev `0b0bd37…`, Apache-2.0, 18 file hashes. Pinned `Qwen3-14B-Base.Q4_K_M.gguf` downloaded to `~/.kiln/models/gguf/` (9,001,753,408 bytes, sha256 `30d27f52…` matches manifest) and loaded by llama.cpp build 13549. |
| Model manager | yes | yes | yes | yes | partial | Resumable download, SHA-256 verification, safe formats and working copy exist. Real GGUF fetch + verify passed. |
| Local runtime | yes | yes | yes | yes | partial | Loopback llama.cpp client, launcher, doctor and budgets. Real `llama-server` serves `kiln-local` on 127.0.0.1:18080 (ctx 4096/8192/16384 measured). Worker chat streams real replies after the `runtime/client.mjs` redirect fix. Limit: CPU-only, 3–5 tok/s generation, ~45 s prefill for the ~500-token system prompt. |
| Training pipeline | yes | yes | no | no | no | Gates, prepare, dry-run plans, checkpoint registry, merge/export scripts. Identity data 40 SFT (36 train / 4 val), 20 DPO. Real training/merge/export not run (no CUDA GPU; v0.0.4). |
| Kiln identity | yes | yes | yes | no | partial | Identity spec v2, runtime prompt `kiln-persona-v2`, 40 multi-turn SFT conversations EN+AR, 20 DPO pairs, 12-task identity suite. Base model with the prompt answered identity tasks; measured identity score in `docs/BASELINE_FINDINGS.md`; no trained behaviour yet. |
| Chat UI | yes | yes | yes | no | partial | Rename/delete, regenerate, edit/resend, copy-code, mode selector, setup card, avatar, streaming, stop, history. Real-browser full phase 22/22 checks pass against the live runtime (`docs/evidence/v0.0.3/browser-report-full.json`); offline phase 8/8. Base-model weaknesses recorded (repetition tail in one regenerate). |
| Memory and privacy | yes | yes | yes | no | partial | Device memory and opt-in shared learning have tests; private-by-default localStorage. Multi-turn recall worked in browser ("Sam") and API ("17"). |
| Voice | yes | partial | yes | yes | no | Local whisper.cpp + Piper service, loopback HTTP, worker proxy, mic + transcript + Listen/pause/stop UI, settings, text-only fallback. Real run 16/16 checks pass with real STT/TTS models; **virtual microphone only** (no physical mic); Arabic voice approximate; no trained/cloned voice. |
| Visual brand | partial | yes | n/a | n/a | partial | Warm paper/ink design, kiln mark, avatar, setup card, edit banner, code blocks, dark mode. Screenshots captured for new states, not all visually reviewed. |
| Builder / agent | yes | yes | partial | no | no | Node agent, DAG planner, patch, verify, snapshots, QA client and dry-run adapter tested. Deterministic page builder works in the real browser (generate + revise). Real model fixed a deliberately broken HTML example and its 3 fixture tests passed (`docs/evidence/v0.0.3/builder-debug-report.json`); the agent itself still runs dry-run. |
| Evaluation | yes | yes | yes | yes | no | Frozen 24-task baseline and 12-task identity suites run on the real base model; measured reports copied to `base-qwen3-14b.json`; measured gate passes (see `docs/BASELINE_FINDINGS.md`). CPU run used a 128-token cap. |
| Benchmarks | yes | yes | yes | yes | no | Runtime measured at 4K/8K/16K ctx on AMD Ryzen AI 7 445, 30 GB RAM, Windows 11, CPU-only: load 14.4–20.5 s, peak working set 14.8–15.5 GB, 3.2–5.4 tok/s generation, 12.8–13.6 tok/s prompt. No CUDA GPU, no VRAM. 16 GB RAM verdict: not comfortable. See `docs/PERFORMANCE.md`. |
| Worker / deploy | yes | yes | yes | n/a | partial | Live at `kiln.zaidthaersaadeh.workers.dev`; Worker reports `Qwen3-14B-Base`, `kiln-persona-v2`, proxies audio only to loopback, `Permissions-Policy` without `usb`. Hosted chat still 503 (cannot reach loopback); local dev Worker verified with real runtime. |
| Security | yes | yes | partial | n/a | partial | CSP, origin checks, auth gates, audio loopback restriction + limits, microphone restricted to self, redirects refused. Real-model prompt risks: base model echoed the system prompt once and produced mixed-language output. See `docs/SECURITY_REVIEW.md`. |
| Release docs | yes | yes | n/a | n/a | partial | BASELINE_FINDINGS, PERFORMANCE, STATUS, NEXT_STEPS, TEST_REPORT, MILESTONE, GATES, ROADMAP, README, IMPLEMENTATION_MAP and brain updated with measured evidence. No release claimed. |
