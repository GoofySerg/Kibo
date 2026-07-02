@echo off
setlocal

for %%I in ("%~dp0.") do set "ROOT=%%~fI"
set "ELECTRON=%ROOT%\node_modules\electron\dist\electron.exe"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo FAIL: Node.js was not found on your PATH. Install Node.js 20+ from https://nodejs.org/.
  exit /b 1
)

if not exist "%ELECTRON%" (
  echo FAIL: Electron was not found. Run "npm ci" in this folder first.
  exit /b 1
)

set "ELECTRON_DISABLE_SECURITY_WARNINGS=true"
set "ELECTRON_NO_ATTACH_CONSOLE=true"
pushd "%ROOT%"

echo Verify: typecheck
call npm run typecheck --prefix "%ROOT%"
if %errorlevel% neq 0 goto fail

echo Verify: build
call npm run build --prefix "%ROOT%"
if %errorlevel% neq 0 goto fail

echo Verify: production audit
call npm audit --omit=dev --loglevel=error --prefix "%ROOT%"
if %errorlevel% neq 0 goto fail

echo Verify: electron smoke test
set "KIBO_SMOKE_TEST=1"
"%ELECTRON%" "%ROOT%"
if %errorlevel% neq 0 goto fail
set "KIBO_SMOKE_TEST="

if not exist "%ROOT%\artifacts\kibo-smoke.json" (
  echo FAIL: smoke test did not write artifacts\kibo-smoke.json.
  goto fail
)

node "%ROOT%\scripts\assert-smoke.cjs"
if %errorlevel% neq 0 goto fail

echo Verify: success
popd
exit /b 0

:fail
set "VERIFY_EXIT=%errorlevel%"
if "%VERIFY_EXIT%"=="0" set "VERIFY_EXIT=1"
popd
exit /b %VERIFY_EXIT%
