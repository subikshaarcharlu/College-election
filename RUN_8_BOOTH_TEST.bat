@echo off
setlocal
cd /d "%~dp0"
title Sankara Election v13 - 8 Booth Test
where node >nul 2>nul || (echo Node.js 22/24 LTS is required.&pause&exit /b 1)
echo.
echo 1. Quick test - 100 ballots across 8 booths
echo 2. Full test  - 5000 ballots across 8 booths
echo 3. Cancel
choice /c 123 /n /m "Select: "
if errorlevel 3 exit /b 0
if errorlevel 2 set "COUNT=5000"
if errorlevel 1 if not defined COUNT set "COUNT=100"
set NODE_NO_WARNINGS=1
node tools\eight-booth-test.js --ballots=%COUNT%
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" echo 8-BOOTH TEST PASSED.
if not "%RC%"=="0" echo 8-BOOTH TEST FAILED. Do not use the system until corrected.
pause
exit /b %RC%
