@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0"
title Sankara Election - Launch Booth Kiosk
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" (
  echo Microsoft Edge was not found.
  pause
  exit /b 1
)
set /p "BOOTH=Enter booth code, for example B01: "
if "%BOOTH%"=="" exit /b 1
set /p "URL=Paste the complete secure booth URL from Admin - Booth Operations: "
if "%URL%"=="" exit /b 1
set "PROFILE=%LOCALAPPDATA%\SankaraElectionKiosk\%BOOTH%"
if not exist "%PROFILE%" mkdir "%PROFILE%"
echo.
echo Launching %BOOTH% in full-screen Edge kiosk mode...
start "Sankara %BOOTH%" "%EDGE%" --kiosk "%URL%" --edge-kiosk-type=fullscreen --kiosk-idle-timeout-minutes=0 --no-first-run --disable-session-crashed-bubble --autoplay-policy=no-user-gesture-required --overscroll-history-navigation=0 --user-data-dir="%PROFILE%"
exit /b 0
