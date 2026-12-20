# One-time setup for training Kiln on an AMD Ryzen AI laptop (Radeon 860M, gfx1152).
#
#   powershell -ExecutionPolicy Bypass -File training\windows\setup.ps1
#
# Creates training\.venv-rocm, installs AMD's PyTorch build for gfx1152, pins
# it, installs the rest, and runs a real GPU training check. Safe to re-run.
#
# AMD ships a new ROCm release about every six weeks. If the pinned versions
# below stop resolving, update them from AMD's PyTorch install page:
# https://rocm.docs.amd.com/projects/ai-ecosystem/en/latest/frameworks/pytorch/install.html

$ErrorActionPreference = "Stop"

$GpuTarget = "gfx1152"   # Radeon 860M / 840M (Krackan Point)
$AmdIndex  = "https://stable.repo.amd.com/rocm/whl-next/"
# Preferred pins, then a fallback (ROCm 10.1) if the first set fails to install.
$TorchPinSets = @(
    @("torch[device-$GpuTarget]==2.15.0+rocm10.2.0"),
    @("torch[device-$GpuTarget]==2.12.0+rocm10.1.0")
)

$Root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$Training = Join-Path $Root "training"
$Venv = Join-Path $Training ".venv-rocm"
$Python = Join-Path $Venv "Scripts\python.exe"

function Step($message) { Write-Host "`n==> $message" -ForegroundColor Cyan }

Step "Checking prerequisites"
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git is not installed. Install it with: winget install Git.Git"
}
$py = Get-Command py -ErrorAction SilentlyContinue
if (-not $py) { throw "Python launcher not found. Install Python 3.12 with: winget install Python.Python.3.12" }
& py -3.12 --version
if ($LASTEXITCODE -ne 0) { throw "Python 3.12 is required. Install it with: winget install Python.Python.3.12" }

Step "Creating $Venv"
if (-not (Test-Path $Python)) { & py -3.12 -m venv $Venv }
& $Python -m pip install --upgrade pip --quiet

Step "Installing AMD PyTorch for $GpuTarget"
$installed = $false
foreach ($pins in $TorchPinSets) {
    Write-Host "trying $($pins -join ' ')"
    & $Python -m pip install --index-url $AmdIndex @pins
    if ($LASTEXITCODE -eq 0) { $installed = $true; break }
}
if (-not $installed) {
    throw "Could not install an AMD PyTorch wheel for $GpuTarget. Update `$TorchPinSets from AMD's install page."
}

# Pin exactly what was installed so later installs cannot replace it.
$Pins = Join-Path $Venv "torch-pins.txt"
& $Python -c "import torch, importlib.metadata as m; print('torch==' + m.version('torch'))" | Set-Content -Encoding ascii $Pins
Get-Content $Pins

Step "Installing training libraries"
& $Python -m pip install -r (Join-Path $Training "requirements-laptop.txt") -c $Pins
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }

Step "Checking that training really runs on the GPU"
& $Python (Join-Path $Training "kiln_cpt\check_gpu.py")
if ($LASTEXITCODE -ne 0) {
    Write-Host @"

The GPU check failed. Things to try, in order:
  1. Update the AMD Adrenalin driver and restart.
  2. In AMD Software: Performance > Tuning > Variable Graphics Memory, set 16 GB and restart.
  3. Turn off Smart App Control (Windows Security > App & browser control).
  4. Re-run this script; it tries a second set of versions automatically.
"@ -ForegroundColor Yellow
    exit 1
}

Step "Done. Next: training\windows\kiln.ps1 benchmark"
