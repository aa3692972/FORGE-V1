@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title FORGE - Install, Build, Launch

if not exist "package.json" (
  echo [ERROR] package.json not found in "%CD%".
  echo Extract the complete ZIP and run START_FORGE.bat from inside the FORGE folder.
  goto :fail
)

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not on PATH.
  echo Install Node.js 22 or newer, then launch this file again.
  goto :fail
)
for /f "delims=" %%V in ('node -p "Number(process.versions.node.split('.')[0])" 2^>nul') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR (
  echo [ERROR] Could not determine the installed Node.js version.
  goto :fail
)
if %NODE_MAJOR% LSS 22 (
  echo [ERROR] FORGE requires Node.js 22 or newer. Found major version %NODE_MAJOR%.
  goto :fail
)

call "%~dp0scripts\ensure-pnpm.bat"
if errorlevel 1 goto :fail

echo.
echo ===============================================
echo   FORGE - ONE-CLICK ELECTRON LAUNCHER
 echo ===============================================
echo   Folder: %CD%
echo ===============================================
echo.

echo [1/3] Installing dependencies...
call %PNPM_RUNNER% install --frozen-lockfile
if errorlevel 1 (
  echo [ERROR] Dependency installation failed.
  goto :fail
)

echo.
echo [2/3] Building FORGE...
call %PNPM_RUNNER% build
if errorlevel 1 (
  echo [ERROR] Build failed.
  goto :fail
)

echo.
echo [3/3] Starting Electron...
echo Close FORGE to return to this terminal.
call %PNPM_RUNNER% dev:host
if errorlevel 1 (
  echo [ERROR] Electron exited with an error.
  goto :fail
)

echo.
echo FORGE closed normally.
exit /b 0

:fail
echo.
echo Fix the error above and double-click START_FORGE.bat again.
pause
exit /b 1
