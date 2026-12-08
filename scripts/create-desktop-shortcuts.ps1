# ---------------------------------------------------------------------------
# TransitSync - put START / STOP controls, the LIVE CONSOLE and LOGS on desktop.
#
#   Creates four shortcuts for the signed-in user:
#
#     * TransitSync START          ->  scripts\start-web-service.ps1
#                                      clean restart through the full audit path
#     * TransitSync STOP           ->  scripts\stop-web-service.ps1
#                                      stops the stack and parks the watchdog
#     * TransitSync Live Console   ->  cmd /c start-transitsync-console.bat
#     * TransitSync Logs           ->  opens  C:\SYP\logs
#
#   Idempotent: safe to re-run to repair a moved/renamed shortcut. It also
#   retires the older "TransitSync Server" shortcut, which launched the very
#   same console under a less clear name.
#
#   Run as the user whose desktop you want (the control scripts self-elevate):
#       powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcuts.ps1
# ---------------------------------------------------------------------------
$ErrorActionPreference = 'Stop'

$root       = Split-Path -Parent $PSScriptRoot          # C:\SYP
$launcher   = Join-Path $root 'start-transitsync-console.bat'
$startPs    = Join-Path $PSScriptRoot 'start-web-service.ps1'
$stopPs     = Join-Path $PSScriptRoot 'stop-web-service.ps1'
$logsDir    = Join-Path $root 'logs'
$desktop    = [Environment]::GetFolderPath('Desktop')
$psExe      = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

foreach ($required in @($launcher, $startPs, $stopPs)) {
  if (-not (Test-Path $required)) { throw "Required file not found: $required" }
}
if (-not (Test-Path $logsDir)) { New-Item -ItemType Directory -Path $logsDir -Force | Out-Null }

# Build the green play / red stop icons if they are missing or need repair.
& (Join-Path $PSScriptRoot 'create-service-icons.ps1') | Out-Null
$startIcon  = Join-Path $root 'assets\transitsync-start.ico'
$stopIcon   = Join-Path $root 'assets\transitsync-stop.ico'

$ws = New-Object -ComObject WScript.Shell
$made = @()

function New-ControlShortcut {
  param(
    [string] $Name,
    [string] $Script,
    [string] $Icon,
    [string] $Description
  )
  $path = Join-Path ([Environment]::GetFolderPath('Desktop')) $Name
  $s = $ws.CreateShortcut($path)
  $s.TargetPath       = $psExe
  $s.Arguments        = "-NoProfile -ExecutionPolicy Bypass -File `"$Script`""
  $s.WorkingDirectory = $root
  $s.Description      = $Description
  $s.WindowStyle      = 1
  if (Test-Path $Icon) { $s.IconLocation = "$Icon,0" }
  $s.Save()
}

# --- START -----------------------------------------------------------------
New-ControlShortcut -Name 'TransitSync START.lnk' -Script $startPs -Icon $startIcon `
  -Description 'Start or clean-restart TransitSync. Reloads every asset and verifies data before going live.'
$made += 'TransitSync START.lnk'

# --- STOP ------------------------------------------------------------------
New-ControlShortcut -Name 'TransitSync STOP.lnk' -Script $stopPs -Icon $stopIcon `
  -Description 'Stop TransitSync and keep it offline until START is clicked.'
$made += 'TransitSync STOP.lnk'

# --- live console ----------------------------------------------------------
$consoleLnk = Join-Path $desktop 'TransitSync Live Console.lnk'
$s = $ws.CreateShortcut($consoleLnk)
$s.TargetPath       = "$env:SystemRoot\System32\cmd.exe"
$s.Arguments        = "/c `"$launcher`""
$s.WorkingDirectory = $root
$s.Description      = 'Start TransitSync in a live console. Closing the window takes the web panel offline.'
$s.WindowStyle      = 1
if (Test-Path (Join-Path $root 'assets\transitsync.ico')) {
  $s.IconLocation = "$(Join-Path $root 'assets\transitsync.ico'),0"
}
$s.Save()
$made += 'TransitSync Live Console.lnk'

# --- logs ------------------------------------------------------------------
$logsLnk = Join-Path $desktop 'TransitSync Logs.lnk'
$l = $ws.CreateShortcut($logsLnk)
$l.TargetPath       = $logsDir
$l.WorkingDirectory = $root
$l.Description      = 'TransitSync logs: transitsync-console.log (live console) and server_activity.log.'
$l.WindowStyle      = 1
$l.Save()
$made += 'TransitSync Logs.lnk'

# --- retire the old name ---------------------------------------------------
$legacy = Join-Path $desktop 'TransitSync Server.lnk'
if (Test-Path $legacy) {
  Remove-Item -LiteralPath $legacy -Force
  Write-Output ('  [i] Retired old shortcut "TransitSync Server.lnk".')
}

Write-Output ''
Write-Output ("  [OK] Desktop shortcuts in {0}:" -f $desktop)
foreach ($n in $made) { Write-Output ("       - {0}" -f $n) }
