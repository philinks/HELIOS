@echo off
setlocal DisableDelayedExpansion
set "PY=%~dp0.venv\Scripts\python.exe"
if not exist "%PY%" (
    echo Run install.cmd first.
    exit /b 1
)
"%PY%" -I -B -X utf8 "%~dp0scripts\check_checkout.py"
exit /b %ERRORLEVEL%
