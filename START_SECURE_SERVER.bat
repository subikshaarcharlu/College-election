@echo off
setlocal
cd /d "%~dp0"
title Sankara Election v13 Secure Server - DO NOT CLOSE
where node >nul 2>nul
if errorlevel 1 (echo Node.js 22/24 LTS is required.&pause&exit /b 1)
for /f "tokens=1 delims=." %%M in ('node -p "process.versions.node"') do set "NODEMAJOR=%%M"
if not "%NODEMAJOR%"=="22" if not "%NODEMAJOR%"=="24" (echo Use Node.js 22 LTS or 24 LTS.&node -v&pause&exit /b 1)
if not exist config.local.json call FIRST_TIME_SETUP.bat
if not exist config.local.json exit /b 1
if not exist "certs\server-key.pem" (echo HTTPS key is missing. Run GENERATE_LAN_HTTPS_CERTIFICATE.bat.&pause&exit /b 1)
if not exist "certs\server-cert.pem" (echo HTTPS certificate is missing. Run GENERATE_LAN_HTTPS_CERTIFICATE.bat.&pause&exit /b 1)
set NODE_NO_WARNINGS=1
set FORCE_HTTPS=1
node server.js
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo The secure election server stopped with error code %RC%.
pause
exit /b %RC%
