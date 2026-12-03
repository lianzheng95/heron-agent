param(
  [int]$Port = 0,
  [switch]$SelfTest
)

# Minimal Windows tray icon for the local Heron server. No dependencies: it
# uses the .NET NotifyIcon available in Windows PowerShell.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if ($Port -le 0) { $Port = if ($env:PORT) { [int]$env:PORT } else { 8787 } }
$url = "http://127.0.0.1:$Port"
$icon = New-Object System.Windows.Forms.NotifyIcon
$appIcon = Join-Path $PSScriptRoot "..\assets\brand\heron.ico"
if (Test-Path $appIcon) {
  $icon.Icon = New-Object System.Drawing.Icon((Resolve-Path $appIcon))
} else {
  $icon.Icon = [System.Drawing.SystemIcons]::Application
}
$icon.Text = "Heron - $url"
$icon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add("打开 Heron")
$open.add_Click({ Start-Process $url })
$logs = $menu.Items.Add("打开日志目录")
$logs.add_Click({ Start-Process explorer.exe (Join-Path $PSScriptRoot "..\logs") })
$menu.Items.Add("-") | Out-Null
$quit = $menu.Items.Add("退出托盘（服务继续运行）")
$quit.add_Click({ $icon.Visible = $false; $icon.Dispose(); [System.Windows.Forms.Application]::Exit() })
$icon.ContextMenuStrip = $menu
$icon.add_DoubleClick({ Start-Process $url })

if ($SelfTest) {
  Start-Sleep -Milliseconds 800
  $icon.Visible = $false
  $icon.Dispose()
  Write-Output "tray self-test ok"
  exit 0
}

[System.Windows.Forms.Application]::Run()
