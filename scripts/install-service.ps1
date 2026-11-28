param(
  [switch]$Uninstall,
  [switch]$NoStart
)

# User-level persistence only: writes a Startup-folder entry that launches the
# server at logon, and starts it right now. No admin / Task Scheduler required.
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
$target = Join-Path $startup "AlwaysOn.cmd"

if ($Uninstall) {
  if (Test-Path $target) { Remove-Item $target -Force }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like "*dist\server\index.js*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Write-Output "uninstalled: startup entry removed and server stopped"
  exit 0
}

if (-not (Test-Path $startup)) { New-Item -ItemType Directory -Force -Path $startup | Out-Null }
$content = @(
  "@echo off",
  "rem AlwaysOn: start the local server at logon (no admin required).",
  "start `"AlwaysOn`" /min cmd /c `"`"$repo\scripts\run-server.cmd`"`""
) -join "`r`n"
[System.IO.File]::WriteAllText($target, $content + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Output "installed startup entry: $target"

if (-not $NoStart) {
  Start-Process cmd.exe -ArgumentList "/c start `"`" /min cmd /c `"`"$repo\scripts\run-server.cmd`"`"" -WindowStyle Hidden | Out-Null
  Write-Output "server start requested: http://127.0.0.1:8787/"
}
