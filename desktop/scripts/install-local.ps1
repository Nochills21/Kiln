# Install Kiln's own model and llama.cpp so the desktop app runs Kiln offline.
#
#   powershell -ExecutionPolicy Bypass -File desktop\scripts\install-local.ps1 -Model C:\path\to\kiln-360m-q8_0.gguf
#
# - Downloads llama.cpp's Windows Vulkan build (MIT) from its official GitHub
#   release, checks the SHA-256 GitHub publishes for it, and unpacks it to
#   %APPDATA%\Kiln\runtime. Vulkan works on AMD Radeon iGPUs without ROCm.
# - Copies the model into %APPDATA%\Kiln\models (the newest .gguf is used).
# - Lists the GPUs llama.cpp can see, so you know it will use the Radeon.
# Re-run with -Model to add a newer model; add -SkipRuntime to keep the runtime.

param(
    [string]$Model = "",
    [string]$Tag = "latest",
    [switch]$SkipRuntime
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Kiln = Join-Path $env:APPDATA "Kiln"
$Runtime = Join-Path $Kiln "runtime"
$Models = Join-Path $Kiln "models"
New-Item -ItemType Directory -Force -Path $Runtime, $Models | Out-Null

function Step($message) { Write-Host "`n==> $message" -ForegroundColor Cyan }

if (-not $SkipRuntime) {
    Step "Finding llama.cpp's Windows Vulkan build ($Tag)"
    $api = if ($Tag -eq "latest") { "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest" } else { "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/$Tag" }
    $release = Invoke-RestMethod -Uri $api -Headers @{ "User-Agent" = "kiln-installer" }
    $asset = $release.assets | Where-Object { $_.name -match "bin-win-vulkan-x64\.zip$" } | Select-Object -First 1
    if (-not $asset) { throw "Release $($release.tag_name) has no Windows Vulkan x64 build. Try -Tag with an older build number." }
    Write-Host "$($release.tag_name): $($asset.name)"

    $zip = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
    $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower()
    if ($asset.digest) {
        $expected = ($asset.digest -replace "^sha256:", "").ToLower()
        if ($hash -ne $expected) { Remove-Item $zip; throw "Checksum mismatch for $($asset.name); not installing." }
        Write-Host "checksum ok ($hash)"
    } else {
        Write-Host "GitHub published no checksum for this file; recorded sha256 $hash" -ForegroundColor Yellow
    }

    $target = Join-Path $Runtime "llama-$($release.tag_name)"
    if (Test-Path $target) { Remove-Item -Recurse -Force $target }
    Expand-Archive -Path $zip -DestinationPath $target
    Remove-Item $zip
    # Keep only the newest runtime.
    Get-ChildItem $Runtime -Directory | Where-Object { $_.FullName -ne $target } | Remove-Item -Recurse -Force
    @{ tag = $release.tag_name; asset = $asset.name; sha256 = $hash; installed = (Get-Date).ToString("s") } |
        ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $Runtime "runtime.json")
}

if ($Model) {
    Step "Installing the model"
    if (-not (Test-Path $Model)) { throw "Model file not found: $Model" }
    if (-not $Model.ToLower().EndsWith(".gguf")) { throw "The model must be a .gguf file (it is in kiln-results.zip)." }
    Copy-Item $Model $Models -Force
    Write-Host "copied to $Models"
    # The docs passages ship next to the model in kiln-results.
    $docs = Join-Path (Split-Path $Model -Parent) "kiln-docs.jsonl"
    if (Test-Path $docs) {
        Copy-Item $docs $Models -Force
        Write-Host "docs passages installed: Kiln will look things up before answering"
    }
}

$server = Get-ChildItem $Runtime -Recurse -Filter "llama-server.exe" | Select-Object -First 1
if (-not $server) { throw "llama-server.exe was not found under $Runtime" }
Step "GPUs llama.cpp can use"
& $server.FullName --list-devices

$installed = Get-ChildItem $Models -Filter "*.gguf" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($installed) {
    Step "Done. Start Kiln from the desktop app; it will run $($installed.Name) on this computer."
} else {
    Step "Runtime installed. Re-run with -Model <file.gguf> to add Kiln's model."
}
