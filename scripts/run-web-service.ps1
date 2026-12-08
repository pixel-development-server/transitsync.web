# ===========================================================================
#  TransitSync — always-on web service body.
#
#  Invoked by the TransitSync-Web scheduled task (SYSTEM, session 0), so it
#  survives RDP logoffs and reboots. It applies no port-killing preflight: it
#  is the single owner of the stack. The desktop launcher detects the stamp
#  file written by the supervisor and attaches as a viewer instead.
# ===========================================================================
$ErrorActionPreference = 'Stop'
$root = 'C:\SYP'
Set-Location $root

# Desktop STOP parks the service with this flag. If the Task Scheduler ever
# fires while it is present, do not rebuild or reopen the tunnel.
$stopFlag = Join-Path $root 'logs\transitsync-service.stopped'
if (Test-Path -LiteralPath $stopFlag) {
  Write-Output 'TransitSync is parked by the desktop STOP button. No services started.'
  exit 0
}

$env:TRANSITSYNC_CADDY          = 'C:\Caddy\caddy.exe'
$env:TRANSITSYNC_CLOUDFLARED    = 'C:\Program Files\cloudflared\cloudflared.exe'
$env:TRANSITSYNC_TUNNEL_CONFIG  = 'C:\Users\Administrator\.cloudflared\config.yml'
$env:TRANSITSYNC_API_PORT       = '3100'
$env:TRANSITSYNC_PROXY_PORT     = '8080'

# Every start/restart is a clean reload: rebuild the console from scratch, then
# audit every local/built asset byte and verify the read-only data contract
# before any service (and therefore the public tunnel) is allowed to start.
& node "$root\scripts\prepare-client.mjs"
if ($LASTEXITCODE -ne 0) { throw 'TransitSync clean client rebuild failed' }

& node "$root\scripts\full-check.mjs" --local
if ($LASTEXITCODE -ne 0) { throw 'TransitSync asset/data verification failed' }

# This foreground connector must be the ONLY one attached to the tunnel.
$svc = Get-Service cloudflared -ErrorAction SilentlyContinue
if ($svc -and $svc.Status -eq 'Running') { Stop-Service cloudflared -Force }

& node "$root\scripts\console-supervisor.mjs" --service
exit $LASTEXITCODE
