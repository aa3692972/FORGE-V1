@echo off
rem Shared download cache so nothing is fetched twice. Override with: set FORGE_CACHE=D:\MyCache
if not defined FORGE_CACHE set "FORGE_CACHE=C:\FORGE-Cache"
if not exist "%FORGE_CACHE%" mkdir "%FORGE_CACHE%" >nul 2>&1
if not exist "%FORGE_CACHE%" (
  set "FORGE_CACHE=%~dp0..\.forge-cache"
  if not exist "%~dp0..\.forge-cache" mkdir "%~dp0..\.forge-cache"
)
set "ELECTRON_CACHE=%FORGE_CACHE%\electron"
set "ELECTRON_BUILDER_CACHE=%FORGE_CACHE%\electron-builder"
set "npm_config_store_dir=%FORGE_CACHE%\pnpm-store"
set "GRADLE_USER_HOME=%FORGE_CACHE%\gradle"
echo [CACHE] Downloads are stored once in %FORGE_CACHE%
exit /b 0
