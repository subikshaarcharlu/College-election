@echo off
setlocal
cd /d "%~dp0"
title Sankara Election v13 Server - DO NOT CLOSE
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 LTS or Node.js 24 LTS is required.
  echo Install Node.js, close this window and run again.
  pause
  exit /b 1
)
for /f "tokens=1 delims=." %%M in ('node -p "process.versions.node"') do set "NODEMAJOR=%%M"
if not "%NODEMAJOR%"=="22" if not "%NODEMAJOR%"=="24" (
  echo Unsupported Node.js version:
  node -v
  echo Use Node.js 22 LTS or Node.js 24 LTS.
  pause
  exit /b 1
)
if not exist config.local.json (
  call FIRST_TIME_SETUP.bat
  if not exist config.local.json exit /b 1
)
set "RUNNING=NONE"
for /f %%S in ('powershell -NoProfile -Command "try{$r=Invoke-RestMethod -UseBasicParsing -TimeoutSec 2 http://localhost:3000/api/public/health;if($r.appVersion -eq '1.13.0'){'CURRENT'}else{'OTHER'}}catch{'NONE'}"') do set "RUNNING=%%S"
if /i "%RUNNING%"=="CURRENT" (
  echo Sankara Election v13 is already running.
  start "" http://localhost:3000/admin.html
  exit /b 0
)
if /i "%RUNNING%"=="OTHER" (
  echo An older or different server is using port 3000.
  echo Close that server window before starting v13.
  echo Use: netstat -ano ^| findstr :3000
  pause
  exit /b 1
)
set "PORTPID="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":3000 .*LISTENING"') do set "PORTPID=%%P"
if defined PORTPID (
  echo Port 3000 is already used by PID %PORTPID%.
  echo Confirm the process before using: taskkill /PID %PORTPID% /F
  pause
  exit /b 1
)
set NODE_NO_WARNINGS=1
node server.js
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo The election server stopped with error code %RC%.
pause
exit /b %RC%
