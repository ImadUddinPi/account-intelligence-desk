# Starts the whole system hidden at every Windows logon (no admin needed: a shortcut in your Startup folder): the system
# process and a worker for each login, through scripts/start.js. Each worker starts its browser connection (and browser) if
# needed and resumes whatever is still pending; a login that was paused stays paused (docs/design/control-plane.md).
#   powershell -File scripts\autostart.ps1 install     |  ... remove
param([Parameter(Mandatory)][ValidateSet('install', 'remove')]$Action)
$root = Split-Path $PSScriptRoot -Parent
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'LinkedIn conductor.lnk'
Remove-Item (Join-Path $startup 'LinkedIn Jobs Runner bridge.lnk'), (Join-Path $startup 'LinkedIn research runner.lnk') -ErrorAction SilentlyContinue # older shortcuts
if ($Action -eq 'remove') { Remove-Item $lnk -ErrorAction SilentlyContinue; "removed $lnk"; return }
$node = (Get-Command node).Source
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
$s.TargetPath = 'powershell.exe'
# wait a minute after logon so Edge and the network are up first
$s.Arguments = "-NoProfile -WindowStyle Hidden -Command `"Start-Sleep 60; & '$node' scripts\start.js`""
$s.WorkingDirectory = $root
$s.WindowStyle = 7
$s.Save()
"installed $lnk"
