@echo off
setlocal DisableDelayedExpansion
set "ROOT=%~dp0"
set "EXE=%ROOT%.venv\Scripts\python.exe"
if not exist "%EXE%" (
    echo Run install.cmd first.
    exit /b 1
)
if "%~1"=="" goto main
if /I "%~1"=="--demo" if "%~2"=="" goto demo
"%EXE%" -I -B -m wafer_studio serve %*
exit /b %ERRORLEVEL%

:main
"%EXE%" -I -B -m wafer_studio serve --workspace "%ROOT%workspace"
exit /b %ERRORLEVEL%

:demo
"%EXE%" -I -B -m wafer_studio serve --workspace "%ROOT%demo workspace" --demo
exit /b %ERRORLEVEL%
