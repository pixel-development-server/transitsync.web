# ===========================================================================
#  TransitSync - desktop START button.
#
#  Restarts the always-on web service through the SAME gated path as Windows
#  startup: stop the previous stack, clear the maintenance stop flag, enable the
#  watchdog, then start TransitSync-Web. That task runs run-web-service.ps1,
#  which does a clean client rebuild, full asset/data audit and live asset gate
#  before the tunnel opens.
#
#  Safe to click while the site is already running: it performs a clean restart
#  so every local change is reloaded, and never wipes or reseeds data.
# ===========================================================================
$ErrorActionPreference = 'Stop'

# Desktop shortcuts may be launched unelevated; the task operations need admin.
$identity  = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $self = $PSCommandPath.Replace('"', '\"')
  Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
    -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$self`"" -Verb RunAs
  exit
}

$root       = 'C:\SYP'
$name       = 'TransitSync-Web'
$watchdog   = 'TransitSync-Web-Watchdog'
$flag       = Join-Path $root 'logs\transitsync-service.stopped'
$healthUrl  = 'http://127.0.0.1:8080/api/health'
$publicUrl  = 'https://transitsync.me'

if (-not (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue)) {
  throw "Scheduled task '$name' is missing. Run scripts\install-web-service.ps1 as Administrator first."
}

Write-Host ''
Write-Host '  TransitSync START - clean reload of assets and data'
Write-Host '  ---------------------------------------------------'
Write-Host ''

# Always stop first, even if healthy, so the start path is a true clean reload.
& (Join-Path $PSScriptRoot 'stop-web-service.ps1') -ForRestart

# Clear the stop flag before re-enabling anything; otherwise the watchdog and
# run-web-service.ps1 would correctly refuse to bring the site back up.
Remove-Item -LiteralPath $flag -Force -ErrorAction SilentlyContinue

Enable-ScheduledTask -TaskName $watchdog -ErrorAction SilentlyContinue | Out-Null
Enable-ScheduledTask -TaskName $name -ErrorAction Stop | Out-Null

Write-Host '  [1/3] Starting TransitSync-Web (clean rebuild + full-check)...'
Start-ScheduledTask -TaskName $name
Start-Sleep -Seconds 2

Write-Host '  [2/3] Waiting for API/MySQL, proxy, live asset gate and tunnel...'
& node (Join-Path $root 'scripts\wait-for-server.mjs') $healthUrl 240000
if ($LASTEXITCODE -ne 0) {
  throw 'TransitSync did not become healthy. Check logs\transitsync-console.log.'
}

Write-Host '  [3/3] Checking the public edge...'
try {
  $edge = Invoke-RestMethod -Uri "$publicUrl/__edge/health" -TimeoutSec 20
  Write-Host ("        mode={0} primary={1} origin={2}" -f $edge.mode, $edge.primary, $edge.origin)
  if ($edge.mode -ne 'primary' -or $edge.primary -ne 'up') {
    Write-Warning 'The public edge is not reporting the primary origin as UP.'
  }
} catch {
  Write-Warning 'Local site is healthy, but the public edge check could not be reached.'
}

Start-Process $publicUrl
Write-Host ''
Write-Host '  [OK] TransitSync is LIVE. The website opened in your browser.'
Write-Host ''
