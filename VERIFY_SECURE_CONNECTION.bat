@echo off
setlocal
cd /d "%~dp0"
if not exist "certs\SECURE_URL.txt" (
  echo Generate the HTTPS certificate first.
  pause
  exit /b 1
)
type "certs\SECURE_URL.txt"
echo.
echo Root certificate status:
certutil -store Root "Sankara College Election Local Root CA"
echo.
echo Test the secure health URL in Edge or Chrome after the server starts.
pause
