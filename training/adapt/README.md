# Kiln adaptation pipeline

Kiln starts from a pinned open-weight base (Qwen3-14B, Apache-2.0, revision
`0b0bd3732e2c374d483664439ea334928b65f304`) and adapts it in stages. Nothing
here is random initialisation.

| Stage | Script | Output |
|---|---|---|
| Data gates | `python -m training.adapt.gates` | accepted JSONL + manifest with rejects |
| SFT data | `python -m training.adapt.prepare_sft` | chat JSONL with `train_on: ["assistant"]` |
| Preference data | `python -m training.adapt.prepare_dpo` | pairs with human or verified-test evidence only |
| Continued pretraining | `python -m training.adapt.train_cpt` | LoRA/CPT checkpoint |
| SFT | `python -m training.adapt.train_sft` | QLoRA adapter on the pinned base |
| Preference optimisation | `python -m training.adapt.train_dpo` | DPO adapter from an SFT checkpoint |
| Checkpoints | `python -m training.adapt.checkpoints` | registry with approval gate and rollback |

Every trainer accepts `--dry-run`, which prints the resolved plan from
`configs/qwen3-14b-lora.json` and checks the pin against `model/manifest.json`
without loading weights. Real training needs a CUDA GPU; this laptop has none,
so v0.0.4 training is prepared for Kaggle's free T4 in
`training/kaggle/kiln_sft_dpo.ipynb` (plan: `training/kaggle/README.md`). That
notebook has not been run yet; no adapter exists.

Guards under `guards/` were salvaged from the retired random-init scratch track:
`runtime_policy.py`, `tool_plan_eval.py`, `builder_eval.py`, `builder_gate.py`.
They are host-side validation tools, not a sandbox: untrusted generated code
must still run in a disposable, network-restricted environment.

Rules:
- Dataset sources live in `manifests/datasets.json`; licence, provenance, dedup,
  secret/PII and eval-contamination gates run before any record is accepted.
- Teacher-generated rows require `provenance: reviewed_teacher` plus a human
  review record and an output-rights check of the generating model.
- Private user memory never enters training without explicit per-record consent.
- Checkpoint approval needs a measured evaluation report that passes the gate
  and does not regress against the frozen baseline (`eval/baseline-suite.json`).
