@echo off
rem ===========================================================================
rem  TransitSync - Windows home-server deploy (API only)
rem
rem  Run this from a Git checkout of pixel-development-server/transitsync.web.
rem  It pulls main, installs backend dependencies, restarts the Node API under
rem  PM2, waits for health, then reloads Caddy. The frontend is built and
rem  published by GitHub Actions to GitHub Pages, so it is NEVER built here.
rem
rem  Usage:  deploy.bat
rem ===========================================================================
setlocal enableextensions
set "ROOT=%~dp0"
set "CADDY_CONFIG=%TRANSITSYNC_CADDY_CONFIG%"
if "%CADDY_CONFIG%"=="" set "CADDY_CONFIG=Caddyfile"

cd /d "%ROOT%" || (echo [x] Could not enter "%ROOT%" & exit /b 1)

echo.
echo ==^> [1/5] Verifying this is a Git checkout
git -C "%ROOT%" rev-parse --is-inside-work-tree >nul 2>&1
if errorlevel 1 (
  echo [x] "%ROOT%" is not a Git checkout. Clone the repo and run deploy.bat there.
  echo     Do NOT initialize Git inside the production C:\SYP directory.
  goto :fail
)

echo ==^> [2/5] Pulling latest main
git -C "%ROOT%" pull --ff-only origin main
if errorlevel 1 (
  echo [x] git pull failed. Resolve local changes, then run deploy.bat again.
  goto :fail
)

echo.
echo ==^> [3/5] Updating backend dependencies
pushd "%ROOT%server" || (echo [x] Missing server directory & goto :fail)
call npm install || (popd & goto :fail)
popd

echo.
echo ==^> [4/5] Restarting the API under PM2
where pm2 >nul 2>&1
if errorlevel 1 (
  echo [x] PM2 is not on PATH. Install it once with:  npm install -g pm2
  goto :fail
)
rem `call` is required: pm2 is a .cmd shim and batch would otherwise stop here.
call pm2 describe transitsync-api >nul 2>&1
if errorlevel 1 (
  echo     process not running - starting it
  call pm2 start ecosystem.config.js || goto :fail
) else (
  echo     process running - reloading
  call pm2 reload ecosystem.config.js --update-env || goto :fail
)

rem GATE: never reload Caddy before the API actually answers.
echo ==^> [4b/5] Waiting for the API on 127.0.0.1:3100
node "%ROOT%scripts\wait-for-server.mjs" "http://127.0.0.1:3100/api/health" 60000
if errorlevel 1 (
  echo [x] The API did not answer /api/health within 60s - not reloading Caddy.
  goto :fail
)

echo.
echo ==^> [5/5] Reloading the API-only Caddy config
where caddy >nul 2>&1
if errorlevel 1 (
  echo [!] Caddy is not on PATH - skipping.
  echo     Install it once, then run:  caddy start --config %CADDY_CONFIG%
) else (
  call caddy validate --config "%ROOT%%CADDY_CONFIG%"
  if errorlevel 1 (
    echo [x] Caddy config validation failed.
    goto :fail
  )
  call caddy reload --config "%ROOT%%CADDY_CONFIG%" >nul 2>&1
  if errorlevel 1 (
    echo     not running - starting Caddy
    call caddy start --config "%ROOT%%CADDY_CONFIG%" || goto :fail
  ) else (
    echo     Caddy reloaded
  )
)

echo.
echo  Deployment complete.
echo    Frontend : https://transitsync.me  (GitHub Pages)
echo    API      : https://api.transitsync.me/api/health
exit /b 0

:fail
echo.
echo  [x] Deployment failed - see the output above.
exit /b 1
