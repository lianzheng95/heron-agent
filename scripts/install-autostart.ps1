param(
  [string]$TargetDir = "",
  [string]$AppDir = "",
  [switch]$Uninstall,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if (-not $AppDir) { $AppDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path }
if (-not $TargetDir) {
  $TargetDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
}

$target = Join-Path $TargetDir "Heron.cmd"
$legacy = Join-Path $TargetDir "AlwaysOn.cmd"

if ($Uninstall) {
  foreach ($file in @($target, $legacy)) {
    if (Test-Path $file) {
      if (-not $DryRun) { Remove-Item $file -Force }
      Write-Output "removed: $file"
    } else {
      Write-Output "not installed: $file"
    }
  }
  exit 0
}

# Migrate the pre-0.7 startup entry so a login never starts two copies.
if (Test-Path $legacy) {
  if ($DryRun) {
    Write-Output "would remove legacy startup entry: $legacy"
  } else {
    Remove-Item $legacy -Force
    Write-Output "removed legacy startup entry: $legacy"
  }
}

# The supervisor is imported from dist at login; build it now if it is missing.
$supervisor = Join-Path $AppDir "dist\server\supervisor.js"
if (-not (Test-Path $supervisor)) {
  if ($DryRun) {
    Write-Output "would run: npm run build (dist/server/supervisor.js missing)"
  } else {
    Write-Output "dist/server/supervisor.js 不存在，先运行 npm run build"
    Push-Location $AppDir
    & npm run build
    $buildExit = $LASTEXITCODE
    Pop-Location
    if ($buildExit -ne 0) {
      Write-Error "npm run build 失败，未安装开机自启"
      exit 1
    }
  }
}

# PORT and DATA_DIR come from .env (loaded by daemon.mjs), so the entry only
# has to cd into the app and start the supervisor.
$content = @(
  "@echo off",
  "rem Heron autostart - starts the local server supervisor minimized.",
  "cd /d `"$AppDir`"",
  "if not exist logs mkdir logs",
  "start `"Heron`" /min cmd /c `"node scripts\daemon.mjs >> logs\daemon.out.log 2>&1`""
) -join "`r`n"

if ($DryRun) {
  Write-Output "would write: $target"
  Write-Output "---"
  Write-Output $content
  exit 0
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Set-Content -Path $target -Value $content -Encoding Default
Write-Output "installed: $target"
Write-Output "Heron 会在登录时以最小化窗口启动（端口与数据目录取自 .env）。"
