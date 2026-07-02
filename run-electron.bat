@echo off
setlocal

for %%I in ("%~dp0.") do set "ROOT=%%~fI"
set "ELECTRON=%ROOT%\node_modules\electron\dist\electron.exe"

echo Kibo launcher
echo Project: "%ROOT%"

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
pushd "%ROOT%"

echo Checking TypeScript...
call npm run typecheck --prefix "%ROOT%"
if %errorlevel% neq 0 (
  popd
  pause
  exit /b %errorlevel%
)

echo Building Kibo...
call npm run build --prefix "%ROOT%"
if %errorlevel% neq 0 (
  popd
  pause
  exit /b %errorlevel%
)

echo Starting Kibo...
echo Kibo should appear in the bottom-right corner. Press Ctrl+Shift+B if you do not see him.
"%ELECTRON%" "%ROOT%"
set "KIBO_EXIT=%errorlevel%"
popd
if not "%KIBO_EXIT%"=="0" (
  echo Kibo exited with code %KIBO_EXIT%.
  pause
)
exit /b %KIBO_EXIT%
