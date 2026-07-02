@echo off
setlocal

for %%I in ("%~dp0.") do set "ROOT=%%~fI"
set "ELECTRON=%ROOT%\node_modules\electron\dist\electron.exe"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo Node.js was not found on your PATH.
  echo Install Node.js 20+ from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

if not exist "%ELECTRON%" (
  echo Electron was not found.
  echo Run "npm ci" in this folder first to install dependencies.
  pause
  exit /b 1
)

set "ELECTRON_DISABLE_SECURITY_WARNINGS=true"
set "ELECTRON_NO_ATTACH_CONSOLE=true"

if not exist "%ROOT%\dist-electron\main.js" goto build
if not exist "%ROOT%\dist-electron\preload.js" goto build
if not exist "%ROOT%\dist-renderer\index.html" goto build
goto launch

:build
echo Building Kibo...
call npm run build --prefix "%ROOT%"
if %errorlevel% neq 0 (
  pause
  exit /b %errorlevel%
)

:launch
start "Kibo" /D "%ROOT%" "%ELECTRON%" "%ROOT%"
exit /b 0
