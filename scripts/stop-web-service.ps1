# ===========================================================================
#  Stop the always-on TransitSync web service (and its orphaned children).
#
#  The desktop STOP button calls this directly. It self-elevates if needed,
#  disables BOTH scheduled tasks so the watchdog cannot restart the site, writes
#  a maintenance stop flag, then stops every process. The site stays offline
#  until the START button clears the flag and starts the service again.
# ===========================================================================
param([switch] $ForRestart)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

# Desktop shortcuts may be launched unelevated; the task operations need admin.
$identity  = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $self = $PSCommandPath.Replace('"', '\"')
  $restartArg = if ($ForRestart) { ' -ForRestart' } else { '' }
  Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
    -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$self`"$restartArg" -Verb RunAs
  exit
}

$root     = 'C:\SYP'
$name     = 'TransitSync-Web'
$watchdog = 'TransitSync-Web-Watchdog'
$flag     = Join-Path $root 'logs\transitsync-service.stopped'
$stamp    = Join-Path $root 'logs\transitsync-service.active'
$health   = 'http://127.0.0.1:8080/api/health'

if (-not (Test-Path (Split-Path -Parent $flag))) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $flag) -Force | Out-Null
}
Set-Content -LiteralPath $flag -Value (Get-Date -Format o) -Encoding ASCII

Write-Host ''
if ($ForRestart) {
  Write-Host '  TransitSync - stopping the previous stack for a clean restart'
  Write-Host '  ------------------------------------------------------------'
} else {
  Write-Host '  TransitSync STOP - taking the website offline'
  Write-Host '  ---------------------------------------------'
}
Write-Host ''

# Disable the watchdog FIRST. Otherwise it can see the health probe fail during
# shutdown and immediately start the service again.
Disable-ScheduledTask -TaskName $watchdog -ErrorAction SilentlyContinue | Out-Null
Disable-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Out-Null

Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*console-supervisor.mjs*') -or
  ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'src[\\/]index\.js') -or
  ($_.Name -eq 'caddy.exe') -or
  ($_.Name -eq 'cloudflared.exe' -and $_.CommandLine -like '*tunnel run*')
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

Remove-Item -LiteralPath $stamp -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

$stillUp = $false
try {
  $response = Invoke-WebRequest -Uri $health -UseBasicParsing -TimeoutSec 3
  $stillUp = ($response.StatusCode -eq 200)
} catch { $stillUp = $false }

if ($stillUp) {
  Write-Warning 'A process is still answering on the local health port. Check Task Manager if the site remains reachable.'
} elseif ($ForRestart) {
  Write-Host '  [OK] Previous stack stopped. Starting the clean reload now.'
} else {
  Write-Host '  [OK] TransitSync is OFFLINE. It will stay off until you click START.'
}
Write-Host ''
