@echo off
setlocal
cd /d "%~dp0"
title Sankara Election v13 - First Time Setup
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 LTS or Node.js 24 LTS is required.
  echo Install the official Windows x64 LTS version, close this window, and run again.
  pause
  exit /b 1
)
for /f "tokens=1 delims=." %%M in ('node -p "process.versions.node"') do set "NODEMAJOR=%%M"
if not "%NODEMAJOR%"=="22" if not "%NODEMAJOR%"=="24" (
  echo Unsupported Node.js version detected: 
  node -v
  echo Use Node.js 22 LTS or Node.js 24 LTS.
  pause
  exit /b 1
)
if exist config.local.json (
  echo Security setup already exists.
  echo To protect the election, this file will not overwrite existing credentials.
  echo Use START_SERVER.bat to continue.
  pause
  exit /b 0
)
node setup.js
if errorlevel 1 (
  echo Setup failed. Review the message above.
  pause
  exit /b 1
)
echo.
echo First-time setup completed successfully.
echo Next: run START_SERVER.bat, sign in, replace demo candidates, and test B01-B08.
pause
