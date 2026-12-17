# Kiln laptop training commands. Run setup.ps1 once first.
#
#   training\windows\kiln.ps1 check                 # is the GPU usable for training?
#   training\windows\kiln.ps1 benchmark             # ~10 min: real speed and time estimates
#   training\windows\kiln.ps1 data                  # build the licensed web-dev corpus
#   training\windows\kiln.ps1 train [name]          # stage 1: continued pretraining; resumes if stopped
#   training\windows\kiln.ps1 sft [name] [base]     # stage 2: chat, building answers, "I don't know"
#   training\windows\kiln.ps1 report [name]         # commit and push the small result files
#
# Training can be stopped with Ctrl+C at any time. Run the same command again
# to continue from the last checkpoint.

param(
    [Parameter(Position = 0)][ValidateSet("check", "benchmark", "data", "train", "sft", "report")][string]$Command = "check",
    [Parameter(Position = 1)][string]$Name = "cpt-360m-001",
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Extra = @()
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$Training = Join-Path $Root "training"
$Python = Join-Path $Training ".venv-rocm\Scripts\python.exe"
$Cpt = Join-Path $Training "kiln_cpt"
$Runs = Join-Path $Training "runs"
$Results = Join-Path $Training "results"

if (-not (Test-Path $Python)) { throw "Run training\windows\setup.ps1 first." }
# Faster attention kernels on RDNA 3.5 (harmless elsewhere).
$env:TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL = "1"
$env:PYTHONUNBUFFERED = "1"

function Run($script, $arguments) {
    & $Python (Join-Path $Cpt $script) @arguments
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

switch ($Command) {
    "check" { Run "check_gpu.py" $Extra }
    "benchmark" { Run "benchmark.py" (@("--out", (Join-Path $Runs "benchmark.json")) + $Extra) }
    "data" { Run "build_domain_corpus.py" $Extra }
    "train" {
        if (-not (Test-Path (Join-Path $Training "data\domain\domain_train.jsonl"))) { Run "build_domain_corpus.py" @() }
        # train_cpt.py asks Windows not to sleep while it runs (released on exit).
        Run "train_cpt.py" (@("--out", (Join-Path $Runs $Name)) + $Extra)
    }
    "sft" {
        # $Name is the stage 2 run; the base defaults to the stage 1 result.
        if ($Name -eq "cpt-360m-001") { $Name = "sft-360m-001" }
        $base = if ($Extra.Count -gt 0 -and -not $Extra[0].StartsWith("--")) { $Extra[0] } else { "cpt-360m-001" }
        $rest = @($Extra | Where-Object { $_ -ne $base })
        $sftData = Join-Path $Training "data\sft\sft_train.jsonl"
        if (-not (Test-Path $sftData)) {
            & $Python (Join-Path $Training "kiln_sft\build_sft_data.py")
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        & $Python (Join-Path $Training "kiln_sft\train_sft.py") --model (Join-Path $Runs "$base\final") --out (Join-Path $Runs $Name) @rest
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    "report" {
        $target = Join-Path $Results $Name
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        foreach ($file in @("report.json", "metrics.jsonl", "progress.json")) {
            $source = Join-Path (Join-Path $Runs $Name) $file
            if (Test-Path $source) { Copy-Item $source $target -Force }
        }
        $bench = Join-Path $Runs "benchmark.json"
        if (Test-Path $bench) { Copy-Item $bench $target -Force }
        Push-Location $Root
        try {
            git add -- "training/results/$Name"
            git commit -m "Training results: $Name" -- "training/results/$Name"
            git push
        } finally { Pop-Location }
        Write-Host "Pushed training/results/$Name. Tell Claude it's there."
    }
}
