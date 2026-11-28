param(
  [string]$TargetDir = "",
  [string]$AppDir = "",
  [int]$Port = 8787,
  [switch]$Uninstall,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if (-not $AppDir) { $AppDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path }
if (-not $TargetDir) {
  $TargetDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
}

$target = Join-Path $TargetDir "AlwaysOn.cmd"

if ($Uninstall) {
  if (Test-Path $target) {
    if (-not $DryRun) { Remove-Item $target -Force }
    Write-Output "removed: $target"
  } else {
    Write-Output "not installed: $target"
  }
  exit 0
}

$content = @(
  "@echo off",
  "rem AlwaysOn autostart - starts the local server supervisor minimized.",
  "cd /d `"$AppDir`"",
  "set PORT=$Port",
  "start `"AlwaysOn`" /min cmd /c `"node scripts\daemon.mjs >> logs\daemon.out.log 2>&1`""
) -join "`r`n"

if ($DryRun) {
  Write-Output "would write: $target"
  Write-Output "---"
  Write-Output $content
  exit 0
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Set-Content -Path $target -Value $content -Encoding ASCII
Write-Output "installed: $target"
Write-Output "AlwaysOn 会在登录时以最小化窗口启动；端口 $Port。"
