# training/

Kiln's adaptation pipeline lives in `training/adapt/`. It adapts the adopted
Qwen3-14B base (Apache-2.0, see `model/manifest.json`) through gated data
preparation, continued pretraining, supervised fine-tuning and preference
optimisation. The old random-init `scratch/`, `kiln_cpt/`, `kiln_sft/`,
`kiln_code/`, `kacf/` and `train/` experiments were removed in the v0.0.1 reset.

- `training/adapt/README.md` — pipeline usage.
- `docs/TRAINING_PLAN.md` — staged plan, data gates, promotion and rollback.
- `requirements.txt` — CPU requirements for gates and guard tests.
- `requirements-training.txt` — GPU stack for real QLoRA/DPO runs.
- `schemas/tool_trajectory.py` — tool trajectory schema used by data guards.

No training run has been executed on CPU-only hardware. Validate with:

```bash
python -m unittest training.adapt.tests.test_adapt
python -m training.adapt.train_sft --dry-run
```
