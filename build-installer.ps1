# Build bộ cài Windows (.exe, NSIS) cho VHS DevBox.
#
#   powershell -ExecutionPolicy Bypass -File build-installer.ps1 [-SkipWebBuild]
#
# Kết quả: src-tauri\target\release\bundle\nsis\VHS DevBox_<version>_x64-setup.exe
#
# Bộ cài cài theo user (%LOCALAPPDATA%\Programs\VHS DevBox, không cần quyền admin)
# vì app ghi cấu hình vào web\configs, web\data… ngay cạnh nó. Bộ cài mang theo:
#   web\   Next app đã build + node_modules production
#   node\  node.exe (sidecar.rs ưu tiên bản này nếu không đặt DEVBOX_NODE)
# Không bao giờ đóng gói web\.env.local, web\configs\* (trừ *.shared.json), web\data.

param([switch]$SkipWebBuild)
$ErrorActionPreference = 'Stop'

$root  = $PSScriptRoot
$web   = Join-Path $root 'web'
$out   = Join-Path $root 'dist-installer'
$stage = Join-Path $out 'stage'
$sweb  = Join-Path $stage 'web'
$snode = Join-Path $stage 'node'

function Run($exe, [string[]]$a, $cwd) {
    Push-Location $cwd
    try {
        & $exe @a
        if ($LASTEXITCODE -ne 0) { throw "$exe $($a -join ' ') thất bại (mã $LASTEXITCODE)" }
    } finally { Pop-Location }
}

# 1. Build giao diện Next
if (-not $SkipWebBuild) {
    if (-not (Test-Path (Join-Path $web 'node_modules'))) { Run 'npm' @('ci') $web }
    Run 'npm' @('run', 'build') $web
}
if (-not (Test-Path (Join-Path $web '.next\BUILD_ID'))) { throw 'Chưa có web\.next — chạy lại không kèm -SkipWebBuild' }

# 2. Dựng thư mục stage
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $sweb, $snode | Out-Null

# Mã nguồn web (code đọc file theo process.cwd(), script stt-worker/image-engine…)
# Bỏ: node_modules (cài lại bản production), build dev, dữ liệu & bí mật theo máy.
& robocopy $web $sweb /E /NFL /NDL /NJH /NJS /NP `
    /XD (Join-Path $web 'node_modules') (Join-Path $web '.next') (Join-Path $web '.next-dev') `
        (Join-Path $web '.next-verify') (Join-Path $web 'data') (Join-Path $web 'configs') `
    /XF '.env.local' '.env.*.local' '*.log' '*.tsbuildinfo' | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy web thất bại ($LASTEXITCODE)" }

# .next không kèm cache webpack (hàng trăm MB, chỉ dùng khi build lại)
& robocopy (Join-Path $web '.next') (Join-Path $sweb '.next') /E /NFL /NDL /NJH /NJS /NP `
    /XD (Join-Path $web '.next\cache') | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy .next thất bại ($LASTEXITCODE)" }

# configs: chỉ manifest dùng chung
New-Item -ItemType Directory -Force (Join-Path $sweb 'configs') | Out-Null
Copy-Item (Join-Path $web 'configs\*.shared.json') (Join-Path $sweb 'configs')

# node_modules production
Run 'npm' @('ci', '--omit=dev', '--no-audit', '--no-fund') $sweb

# Bỏ binary native của nền tảng khác (bộ cài chỉ cho Windows x64): ~300 MB
$nm = Join-Path $sweb 'node_modules'
foreach ($p in @('onnxruntime-node\bin\napi-v6\darwin', 'onnxruntime-node\bin\napi-v6\linux',
                 'onnxruntime-node\bin\napi-v6\win32\arm64', 'node-pty\prebuilds\darwin-arm64',
                 'node-pty\prebuilds\darwin-x64', 'node-pty\prebuilds\win32-arm64', '@img\sharp-wasm32')) {
    $full = Join-Path $nm $p
    if (Test-Path $full) { Remove-Item $full -Recurse -Force }
}

# 3. node.exe
$nodeExe = (Get-Command node).Source
Copy-Item $nodeExe (Join-Path $snode 'node.exe')
Write-Host "node: $nodeExe ($(& node --version))"

# 4. Build Rust + đóng gói NSIS
Run 'npx' @('--yes', '@tauri-apps/cli@^2', 'build', '--config', 'tauri.installer.conf.json') (Join-Path $root 'src-tauri')

$setup = Get-ChildItem (Join-Path $root 'src-tauri\target\release\bundle\nsis\*-setup.exe') |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
Write-Host ""
Write-Host "Bộ cài: $($setup.FullName) ($([math]::Round($setup.Length / 1MB)) MB)"
