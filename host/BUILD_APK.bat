@echo off
setlocal EnableExtensions
set "HOSTDIR=%~dp0"
cd /d "%~dp0..\android"
if errorlevel 1 goto :nofolder
title FORGE - Build Android APK

where java >nul 2>&1
if errorlevel 1 goto :nojava

rem ---- Android SDK location (written once to local.properties) ----
if exist "local.properties" goto :hassdk
if defined ANDROID_HOME goto :sdkenv
if exist "%LOCALAPPDATA%\Android\Sdk" goto :sdklocal
goto :nosdk
:sdkenv
set "SDK=%ANDROID_HOME:\=/%"
goto :writesdk
:sdklocal
set "SDK=%LOCALAPPDATA:\=/%/Android/Sdk"
:writesdk
>local.properties echo sdk.dir=%SDK%
:hassdk

rem ---- Signing key: an unsigned APK cannot be installed, so a private key is created once ----
if exist "keystore.properties" goto :haskey
where keytool >nul 2>&1
if errorlevel 1 goto :nokeytool
for /f %%p in ('powershell -NoProfile -Command "[guid]::NewGuid().ToString('N')"') do set "KSPASS=%%p"
if not defined KSPASS goto :fail
echo Creating your private signing key (one time only)...
keytool -genkeypair -keystore forge-release.jks -alias forge -keyalg RSA -keysize 2048 -validity 10000 -storepass %KSPASS% -keypass %KSPASS% -dname "CN=FORGE Receiver" >nul 2>&1
if errorlevel 1 goto :fail
>keystore.properties echo storeFile=forge-release.jks
>>keystore.properties echo storePassword=%KSPASS%
>>keystore.properties echo keyAlias=forge
>>keystore.properties echo keyPassword=%KSPASS%
echo.
echo IMPORTANT: back up forge-release.jks and keystore.properties (in the android folder).
echo A new version only installs over the old one if it is signed with this same key.
echo.
:haskey

echo.
echo ==================================================
echo   FORGE - ANDROID RECEIVER APK BUILDER
echo   Output: release\android (signed release APKs)
echo ==================================================
echo.

call gradlew.bat --no-daemon assembleRelease
if errorlevel 1 goto :fail

if not exist "%HOSTDIR%release\android" mkdir "%HOSTDIR%release\android"
copy /y "app\build\outputs\apk\release\*.apk" "%HOSTDIR%release\android\" >nul
if errorlevel 1 goto :fail

echo.
echo APK READY in host\release\android (use the arm64-v8a file for modern phones)
echo Install with: adb install -r app-arm64-v8a-release.apk
explorer "%HOSTDIR%release\android"
pause
exit /b 0

:nofolder
echo [ERROR] The android folder was not found next to the host folder.
goto :fail
:nojava
echo [ERROR] JDK 17 was not found on PATH. Install Temurin 17 and reopen this window.
goto :fail
:nosdk
echo [ERROR] Android SDK not found. Install Android Studio or set ANDROID_HOME.
goto :fail
:nokeytool
echo [ERROR] keytool was not found. It comes with the JDK; make sure the JDK bin folder is on PATH.
goto :fail

:fail
echo.
echo [APK BUILD FAILED] Read the first error above.
pause
exit /b 1
