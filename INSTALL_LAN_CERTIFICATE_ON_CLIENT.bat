@echo off
setlocal
cd /d "%~dp0"
set "CERT=certs\Sankara-Election-Root-CA.cer"
if not exist "%CERT%" (
  echo Missing %CERT%
  echo Generate the certificate on the server computer first.
  pause
  exit /b 1
)
net session >nul 2>nul
if errorlevel 1 (
  echo Administrator permission is required. Reopening...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
echo Installing Sankara Election Local Root CA...
certutil -addstore -f Root "%CERT%"
if errorlevel 1 (
  echo.
  echo Certificate installation FAILED.
  pause
  exit /b 1
)
echo.
echo Certificate trusted successfully.
echo Close every Edge/Chrome window before opening the secure URL.
echo Use the EXACT IP address written in certs\SECURE_URL.txt.
echo If a different IP or HTTP address is opened, the browser will show Not secure.
pause
