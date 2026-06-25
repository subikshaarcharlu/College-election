@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0GENERATE_LAN_HTTPS_CERTIFICATE.ps1"
pause
