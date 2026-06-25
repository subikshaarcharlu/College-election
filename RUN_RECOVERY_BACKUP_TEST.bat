@echo off
setlocal
cd /d "%~dp0"
title Sankara Election v13 - Recovery and Backup Test
where node >nul 2>nul || (echo Node.js 22/24 LTS is required.&pause&exit /b 1)
set NODE_NO_WARNINGS=1
node tools\recovery-backup-test.js
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" echo RECOVERY AND BACKUP TEST PASSED.
if not "%RC%"=="0" echo RECOVERY AND BACKUP TEST FAILED.
pause
exit /b %RC%
