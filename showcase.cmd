@echo off
setlocal DisableDelayedExpansion
set "PY=%~dp0.venv\Scripts\python.exe"
if not exist "%PY%" (
    echo Run install.cmd first.
    exit /b 1
)
"%PY%" -I -B "%~dp0scripts\showcase.py" %*
exit /b %ERRORLEVEL%
