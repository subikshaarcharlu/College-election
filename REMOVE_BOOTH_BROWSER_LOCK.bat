@echo off
setlocal
title Sankara Election - Remove Booth Browser Lock
net session >nul 2>nul
if errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
for %%V in (DeveloperToolsAvailability ExtensionDeveloperModeSettings InPrivateModeAvailability BrowserGuestModeEnabled HideFirstRunExperience BackgroundModeEnabled StartupBoostEnabled) do reg delete "HKLM\SOFTWARE\Policies\Microsoft\Edge" /v %%V /f >nul 2>nul
echo Booth-specific Edge policies removed.
echo Restart Microsoft Edge or restart this computer.
pause
