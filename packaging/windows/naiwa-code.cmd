@echo off
setlocal DisableDelayedExpansion
set "NAIWA_PORTABLE_ROOT=%~dp0."
set "PATH=%~dp0runtime;%PATH%"
"%~dp0runtime\node.exe" "%~dp0app\bin\naiwa-code.mjs" %*
set "NAIWA_RESULT=%ERRORLEVEL%"
if "%~1"=="" if not "%NAIWA_RESULT%"=="0" pause
exit /b %NAIWA_RESULT%
