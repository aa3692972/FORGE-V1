@echo off
setlocal
cd /d "%~dp0"
title FORGE - Windows Build
if not exist "%~dp0BUILD.bat" (
  echo [ERROR] BUILD.bat was not found beside this file.
  pause
  exit /b 1
)
call "%~dp0BUILD.bat" %*
set "BUILD_EXIT=%ERRORLEVEL%"
exit /b %BUILD_EXIT%
