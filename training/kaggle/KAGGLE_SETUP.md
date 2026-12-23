# Kaggle setup — what the owner must do

Two jobs belong only to the owner: make a phone-verified Kaggle account with GPU and Internet, and upload the dataset zip. Everything else runs from this repository or from the notebook.

Run history: kernel `nobills21/kiln-sft-dpo` version 2 failed on 2026-12-22 with CUDA out of memory on the first SFT step. Version 3 (2026-12-23) trained SFT and DPO with the memory caps held, then failed in the smoke generation cell (`expected scalar type Float but found Half`) before the adapter zip was written. Version 4 (2026-12-23) completed at 12:08:03 UTC: SFT 6 steps (final logged loss 1.9716), DPO 2 steps (final logged loss 0.6484), 3 smoke replies printed, and `kiln-v0.0.4-adapter.zip` written (720,110,025 B). The run Output is saved as the private dataset `nobills21/kiln-v004-adapter`. The DPO adapter is unzipped in `training/adapt/outputs/runs/kiln-dpo` and the main-14b GGUFs are exported locally as candidates; frozen evaluation is not run yet. The private dataset attached to the run is `nobills21/kiln-dataset`. These steps remain the checklist for a new dataset build or a new run.

## 1. Build the one file to upload

Run this on the laptop:

```bash
python training/kaggle/prepare_kaggle_data.py --kaggle-user <your-kaggle-username>
```

It writes **`training/kaggle/dist/kiln-v004-data.zip`**. That is the only file you upload to Kaggle. It holds text, JSON, scripts, the two eval suites and the pinned model manifest. It holds no model weights and no adapters. The command also prints the file size and its sha256.

## 2. Make and verify the Kaggle account

1. Go to https://www.kaggle.com and sign in or register.
2. Open **Settings → Phone verification** and verify a phone number. Kaggle requires this before a notebook can use a GPU or the Internet.
3. Check that GPU appears as a notebook option (step 4 below). If it does not appear, phone verification is not complete.

## 3. Upload the dataset zip (keep it private)

1. Go to https://www.kaggle.com/datasets/new (or **Datasets → New Dataset**).
2. Upload **`kiln-v004-data.zip`**.
3. Title: `kiln-v004-data`. Visibility: **Private**.
4. Click **Create**.
5. Open the dataset and check the files list. You should see `dataset-metadata.json`, `data-index.json`, `training/kaggle/kiln_sft_dpo.ipynb`, `training/adapt/data/identity/...` and `eval/...`. There must be no `.gguf` or `.safetensors` files.

## 4. Open the notebook with the right settings

1. Go to https://www.kaggle.com/code and click **New Notebook**.
2. **File → Import Notebook** and upload `training/kaggle/kiln_sft_dpo.ipynb`.
3. In the right sidebar:
   - **Accelerator:** `GPU T4 x2` (the notebook uses one 16 GB T4).
   - **Internet:** `ON`.
   - **Input → Add Input → Datasets:** add your private `kiln-v004-data`.
4. Optional: the pinned `Qwen/Qwen3-14B-Base` model is public Apache-2.0, so no Hugging Face token is needed. If the download is rate-limited, add **Add-ons → Secrets → `HF_TOKEN`** (a read token) and attach the secret to the notebook. The notebook logs in only when a token is present.
5. Keep the notebook settings as Accelerator `GPU T4 x2` and Internet `ON`. Do not pick P100; Kaggle retired it on 2026-09-15.

The notebook uses tier `main-14b` by default. To train a small tier adapter later, set `KILN_TIER` to `minimal-0.6b` or `small-1.7b` in the first code cell (see `training/kaggle/README.md`).

## 5. Start the run

1. Click **Run → Run all**. For a run you do not want to watch, use **Save Version → Save output & run** instead; it keeps training when the browser closes.
2. Expected time for the main tier on one T4 (estimates; the notebook records the real times and peak memory in `training-summary.json`):
   - pip install: 2–5 min
   - base model download (about 28 GB, first time in a session): 10–30 min
   - SFT (44 conversations, 2 epochs): 15–45 min
   - DPO (28 pairs, 1 epoch): 10–30 min
   - validation, smoke replies and zip: 2–5 min
   - **total: about 40 minutes to 2 hours.** The session limit is 12 hours and the free quota is about 30 GPU hours per week, so the run should fit in one session.
3. Do not start other GPU notebooks in the same week if the quota is low. If a session stops early, attach the saved notebook output as an input dataset and run the notebook again; it resumes from the newest checkpoint automatically (set `KILN_RESUME_ROOT` only if auto-detection misses it).
4. The notebook caps max sequence at 512 with batch 2 x accumulation 8 (effective 16) for one 15 GB T4 and shrinks to max sequence 256 / batch 1 if its pre-step memory probe would exceed 13 GiB. If CUDA still runs out of memory, use a private copy of `training/kaggle/tiers.json` with `maxSeqLength` 256 and `perDeviceBatchSize` 1, then rebuild and re-upload the dataset.

## 6. Download the adapter back

The notebook saves the result in the Output panel (`/kaggle/working`):

- **`kiln-v0.0.4-adapter.zip`** — final DPO adapter, SFT adapter snapshot, loss logs and `training-summary.json` (no multi-GB checkpoints). Download this.
- Or use **Output → New Dataset** to save it as a private Kaggle dataset (for example `<user>/kiln-v004-adapter`) and download it with `kaggle datasets download -d <user>/kiln-v004-adapter`.

Unzip the adapter into `training/adapt/outputs/runs/kiln-dpo` on this laptop. Then follow `training/kaggle/README.md` sections 5 and 6 to merge, export Q4_K_M / Q5_K_M / Q6_K, and run the frozen evaluations locally. Never commit weights, adapters or GGUFs to Git.

## Rules

- Keep both Kaggle items private: the dataset and the adapter output.
- Do not share your Kaggle password, phone code or API token here or in Git.
- The notebook produces a **candidate** adapter. Quality is decided only by the local frozen-suite evaluation and the owner's approval. The owner decides when to start a new run, one run at a time.
