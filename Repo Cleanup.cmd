@echo off
rem Double-click to start Repo Cleanup on Windows.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Repo Cleanup needs Node.js, and it is not on this computer yet.
  echo.
  echo 1. Download the LTS installer from https://nodejs.org and open it.
  echo 2. Double-click Repo Cleanup.cmd again.
  echo.
  pause
  exit /b 1
)
node server.mjs
pause
