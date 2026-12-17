# Training Kiln on your laptop

For an AMD Ryzen AI laptop with Radeon 860M graphics (gfx1152) and 32 GB RAM, on Windows 11.
Claude writes and maintains these scripts. You run them and push the small report they produce.

## Once

1. Update the **AMD Software: Adrenalin Edition** driver and restart.
2. In AMD Software, go to **Performance → Tuning → Variable Graphics Memory** and set **16 GB**, then restart. Your GPU uses system RAM, and this is how much it may take.
3. Install Git and Python 3.12 if you don't have them:
   ```powershell
   winget install Git.Git
   winget install Python.Python.3.12
   ```
4. From the Kiln folder, run setup. It ends with a real GPU training check and prints **PASS** or what to fix.
   ```powershell
   powershell -ExecutionPolicy Bypass -File training\windows\setup.ps1
   ```

## Each stage

```powershell
training\windows\kiln.ps1 benchmark        # ~10 min: measures real speed, estimates training time
training\windows\kiln.ps1 report benchmark # pushes the numbers so Claude can plan the run
training\windows\kiln.ps1 train            # builds the corpus if needed, then trains
training\windows\kiln.ps1 report           # pushes report.json when training is done
training\windows\kiln.ps1 sft              # stage 2, after stage 1 is accepted
training\windows\kiln.ps1 report sft-360m-001
```

- **Stop any time** with Ctrl+C. Run `kiln.ps1 train` again to resume from the last checkpoint (saved every 50 steps).
- **Keep it plugged in.** Training asks Windows not to sleep while it runs; the screen can still turn off.
- Heavy checkpoints stay in `training\runs\` and are never committed. Only the small result files in `training\results\` are pushed.

## What stage 1 does

`train` continues pretraining **SmolLM2-360M** (Apache-2.0) on React, TypeScript, Vue and Svelte docs and source, plus the HTML Living Standard. All of it is permissively licensed, pinned to exact commits in `training/kiln_cpt/sources.yaml`, and recorded in `ATTRIBUTION.md`. 40% of each batch is general text from FineWeb-Edu, part of SmolLM2's own training data, so the model keeps what it already knows.

The run measures web-dev perplexity and general perplexity before and after. `report.json` says **accept** only if web-dev perplexity improved by at least 2% and general perplexity rose by no more than 5%.

## What stage 2 does

`sft` fine-tunes the stage 1 model to chat and answer building questions, in ChatML. The data is built by `training/kiln_sft/build_sft_data.py`, and none of it was written by another model:

- **Doc Q&A (~1,100 examples).** A question formed from each section heading of the React, TypeScript, Vue and Svelte docs, answered with that human-written section.
- **Abstention (~140 examples).** Real React APIs answered from their reference pages; made-up names that look real answered with "I don't know of a React API called…".
- **OpenAssistant.** Human-written conversations (Apache-2.0), English and Arabic, following the best-ranked reply at each turn.

`report.json` accepts the run if held-out loss falls, made-up APIs (never seen in training) are refused at least as often as before, and real APIs are still answered.

## If something fails

| Symptom | Fix |
|---|---|
| `invalid device function` | The PyTorch wheel has no gfx1152 kernels. Re-run `setup.ps1`; don't `pip install torch` by hand. |
| `no GPU visible to PyTorch` | Update the AMD driver; check Variable Graphics Memory; restart. |
| Out of memory | `kiln.ps1 train cpt-360m-001 --micro-batch 1 --grad-accum 32` |
| Setup can't install PyTorch | AMD moved versions. Tell Claude; the pins are at the top of `setup.ps1`. |
