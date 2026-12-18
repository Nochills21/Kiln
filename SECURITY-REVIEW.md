# Security review — kiln_model stack

Date: 2026-12-18
Scope: the new `kiln_model/` Python package and its artifacts (the AI core
built in this mission). The existing Kiln Worker/agent/browser runtime is
unchanged and was not re-audited here. Follow-up section 6 covers the
subprocess bridge added to the Node runtime afterwards.

## 1. Attack surface

- **Entry points:** local Python CLIs — `python -m kiln_model.train tokenize|train`,
  `kiln_model.infer`, `kiln_model.eval`, `kiln_model.bench`. No HTTP server, no
  routes, no accounts, no payments, no uploads, no webhooks in the new stack.
- **Inputs:** prompt strings; local file paths (`--corpus`, `--tokenizer`,
  `--checkpoint`, `--eval-set`, `--out`); tensor names in `ResidentWeightStore`.
- **Assets:** local files; checkpoints loaded with PyTorch; generated artifacts
  under `kiln_model/artifacts/`.
- **Trust boundary:** all inputs are local operator inputs. No untrusted
  network input exists in this package.

## 2. Scanners and commands run

| Check | Command | Result |
|---|---|---|
| Secrets in working tree | `gitleaks dir kiln_model --no-banner` | **no leaks found** (444.77 KB scanned) |
| Secrets in new git commits | `gitleaks git --no-banner --log-opts="f51242b..HEAD"` | **no leaks found** (2 commits, 299.33 KB) |
| npm dependencies | `npm audit --omit=dev` | **0 vulnerabilities** |
| Network / shell / eval imports | grep for `urllib`, `requests.`, `http.client`, `socket.`, `subprocess`, `os.system`, `eval(`, `exec(` in `kiln_model/*.py` | only `model.eval()` (PyTorch eval mode) — no matches |
| Secret-shaped strings in new docs/code | grep for key prefixes and `BEGIN … PRIVATE KEY` | no matches |
| Torch load sites | grep for `torch.load` | 3 sites, all `weights_only=True` |
| OSV-Scanner / Semgrep / pip-audit | `which osv-scanner semgrep pip-audit` | not installed on this machine — **not run** |

## 3. Findings

| # | Finding | Severity | Where | Fix | Status |
|---|---|---|---|---|---|
| 1 | Checkpoint or tensor files could execute arbitrary code if loaded as untrusted pickle | High (if unfixed) | `train.py:129`, `residency.py:92,94` | Every `torch.load` uses `weights_only=True`; `load_checkpoint` rejects payloads whose `format` is not `kiln-checkpoint-v1` (tested) | **Fixed / verified** |
| 2 | A malicious or corrupt checkpoint config could force huge allocations (memory DoS) | Medium | `model.py` `KilnModel.__init__`, `train.py` `load_checkpoint` | Added `validate_config`: bounded `vocab_size`, `dim`, `n_layers`, `n_heads`, `ffn_dim`, `max_seq_len`, experts; divisibility and layer bounds; test `test_oversized_checkpoint_config_rejected` | **Fixed** |
| 3 | Bench deleted `residency_store` next to a caller-supplied `--out` path (could delete an unrelated directory) | Medium | `bench.py` residency block | Switched to a private `tempfile.mkdtemp("kiln_residency_*")` directory removed after the run; leftover scratch store deleted | **Fixed** |
| 4 | Weight names could escape the store directory (path traversal) | Low | `residency.py` `_path()` | `_SAFE` regex replaces every path separator and non-safe character; regression test `test_path_traversal_names_stay_inside_store` confirms files stay inside the store | **Verified** |
| 5 | No network calls, no hidden hosted-model fallback, no subprocess execution in the Python package | — | `kiln_model/*.py` | Verified by grep and code review: imports are stdlib + `torch` only; data stays local. (The Node runtime bridge added later intentionally spawns a local Python child process — see section 6.) | **Verified** |
| 6 | Prompt injection from user or retrieved content | Low | `infer.py`, model | The model has no tools, no shell, no filesystem access; prompts are only tokenised; output is printed as text. It is not wired into the Kiln agent runtime yet | **Not applicable (verified)** |
| 7 | Keys staying on server / data leaking between users | — | whole package | No accounts, no server, no multi-user state; nothing leaves the machine | **Not applicable (verified)** |
| 8 | Input limits (oversized prompt / generation) | Low | `infer.py` `generate_text`, `model.py` `generate` | `prompt + max_new_tokens` bounded by `max_seq_len`; empty prompt, bad args, bad top_k rejected with `ValueError`; CLI prints error and exits 2; tests cover these | **Fixed / verified** |
| 9 | Python dependency vulnerability scan not run | Low | environment | `osv-scanner`, `semgrep`, `pip-audit` are absent; `torch` is the only new dependency (2.15.0+cpu, already installed). Run `pip-audit` / `osv-scanner` on a machine that has them | **Open (tooling missing)** |
| 10 | Corpus / eval-set PII review | Low | `model/corpus.json`, `kiln_model/eval_set.json` | Items are from the existing local Kiln corpus; no secret-shaped strings found by gitleaks. Full PII audit of the corpus is outside this package's scope | **Open (out of scope)** |

No critical or high finding is open.

## 4. Controls in the new stack

- **Local-first:** all reads are local files; no hosted API, no telemetry, no
  network downloads. Confirmed by import/usage grep.
- **Safe deserialisation:** `torch.load(..., weights_only=True)` everywhere;
  format checked before use; config bounds validated before model allocation.
- **Path safety:** residency store sanitises tensor names; benchmark scratch
  directory is private and temporary.
- **Input validation:** prompts and generation parameters validated with clear
  `ValueError` messages; CLI converts errors to exit code 2.
- **Least privilege:** the package runs as the local user with no elevated
  permissions, no credentials and no external accounts.
- **Secrets:** no keys or credentials in the new code, docs or commits
  (gitleaks clean). `kiln_model/artifacts/residency_store/` is gitignored.

## 5. Residual notes

- The package is not yet exposed through the Kiln Worker or agent; before it is,
  add request-size limits and output rendering rules in that runtime as well.
- Re-run the dependency scanners in CI when Python tooling is available.

## 6. Runtime integration — subprocess surface (follow-up)

The Node runtime now has an opt-in bridge (`worker/local-model.js` →
`python -X utf8 -m kiln_model.bridge`). New surface and controls:

| Area | Control |
|---|---|
| Process launch | `child_process.spawn(python, args, { shell: false })` with an argument array. No shell, no string concatenation, no `exec`/`execSync`. The prompt is never placed in argv: it goes as one JSON object on stdin, so shell metacharacters, quotes and length are not interpreted by a shell |
| Argument injection | `KILN_MODEL_BRIDGE` is an operator-only override (default `kiln_model.bridge`); a value ending in `.py`/path separators is passed as a script path, otherwise as `-m <module>` with fixed `-X utf8` args. Request fields (`prompt`, `max_new_tokens`, `temperature`, `top_k`, `seed`) are type- and range-validated in both Node and Python |
| Input bounds | Prompt trimmed to 2000 chars in Node (4000 in bridge); `max_new_tokens` default 48, capped 128; temperature fixed 0.4, top_k 40, seed 7; `generate_text` also enforces `prompt + max_new_tokens <= max_seq_len` |
| Timeout / kill | `KILN_LOCAL_MODEL_TIMEOUT_MS` default 45000 ms; timer calls `child.kill('SIGKILL')` and settles with `reason: timeout`. Slow CPU cannot hang a chat request beyond the bound |
| Output / memory bounds | stdout capped at 512 KiB and stderr at 16 KiB; only one JSON object is parsed; bridge text is trimmed, stripped of special tokens, length 300-char message cap |
| Network / telemetry | The bridge makes no network calls; the real-generation test replaces `globalThis.fetch` with a throwing stub and asserts 0 calls. No hosted/external model fallback exists on this path |
| Hosted Worker | Module never statically imports a Node built-in; `node:child_process` is loaded by computed dynamic import after `process.versions.node` check. A Worker or other runtime without process spawning returns `platform_unsupported` and keeps Kiln-1 retrieval; the dry-run Worker bundle still builds |
| Fail-safe fallback | Any bridge failure returns `{ok: false, reason, message}`; the runtime returns the existing Kiln-1 retrieval reply and puts the structured reason in `meta.localModel` — it never silently claims the local model answered |
| Checkpoint safety | Same `load_checkpoint` path as the stack: `torch.load(..., weights_only=True)`, `kiln-checkpoint-v1` format check, `validate_config` bounds |
| Output rendering | Generated text is streamed through the existing JSON SSE channel and rendered as untrusted model text by the app (escaped); it is not learned into local/shared training pairs (`via: local-model` skipped) |

### How it was checked

- `tests/local-model.test.mjs` (9 tests): real local generation through
  `worker.fetch` with network stubbed; disabled-by-default; fallback for
  `python_missing`, `torch_missing` (fixture bridge), `checkpoint_missing`,
  `timeout` (50 ms), `platform_unsupported` (process hidden); `/api/status`.
- `kiln_model/tests/test_bridge.py` (5 tests): request validation, special-token
  cleaning, missing checkpoint/tokenizer before torch import, real generation,
  stdio JSON protocol including invalid JSON.
- `npm test` → 612/612 pass; `npm run model:selftest` → 56 tests OK;
  `npm run model:eval` → `passed: true`; `npm run typecheck` → exit 0;
  `npm run build` → Worker dry-run build passes.
- `gitleaks dir worker`, `gitleaks dir kiln_model`, and gitleaks on the two new
  test files → no leaks in new files (pre-existing fake token fixtures in
  `tests/learning.test.mjs` are untouched); no network usage added.

### Residual notes for the bridge

- `KILN_MODEL_PYTHON`, `KILN_MODEL_BRIDGE`, `KILN_MODEL_CHECKPOINT`,
  `KILN_MODEL_TOKENIZER`, `KILN_MODEL_CWD` are operator/deployment settings;
  they must not be exposed to end users. In particular `KILN_MODEL_BRIDGE` can
  run an arbitrary local script the operator points it at.
- The bridge is a per-request child process (~14 s cold start on the dev
  machine); it is opt-in and off by default.
- `pip-audit` / `osv-scanner` / `semgrep` remain unavailable on this machine
  (open item 9).
