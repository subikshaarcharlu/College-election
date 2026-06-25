@echo off
setlocal
cd /d "%~dp0"
title Sankara Election Local Voice
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0PREPARE_LOCAL_VOICE.ps1"
pause
