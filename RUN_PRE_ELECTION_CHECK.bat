@echo off
setlocal
cd /d "%~dp0"
title Sankara Election v13 - Pre-Election Check
where node >nul 2>nul || (echo Node.js 22/24 LTS is required.&pause&exit /b 1)
set NODE_NO_WARNINGS=1
node tools\pre-election-check.js
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
  echo SYSTEM READY CHECK PASSED.
) else (
  echo REQUIRED ISSUES WERE FOUND. Correct them before opening the election.
)
pause
exit /b %RC%
