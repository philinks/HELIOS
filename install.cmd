@echo off
setlocal DisableDelayedExpansion
set "ROOT=%~dp0"
set "EXE=%ROOT%.venv\Scripts\python.exe"
if exist "%EXE%" goto install
for %%V in (3.13 3.12 3.14) do (
    py -%%V -I -B -c "import struct, sys; sys.exit(struct.calcsize('P') != 8)" >nul 2>nul
    if not errorlevel 1 (
        py -%%V -I -B -m venv "%ROOT%.venv"
        if errorlevel 1 exit /b 1
        goto install
    )
)
python -I -B -c "import struct, sys; sys.exit(not ((3, 12) <= sys.version_info[:2] < (3, 15) and struct.calcsize('P') == 8))" >nul 2>nul
if errorlevel 1 (
    echo Install standard 64-bit CPython 3.12, 3.13 or 3.14 first.
    exit /b 1
)
python -I -B -m venv "%ROOT%.venv"
if errorlevel 1 exit /b 1

:install
"%EXE%" -I -B -m pip --disable-pip-version-check --isolated --no-cache-dir install --only-binary=:all: --require-hashes -r "%ROOT%requirements.lock"
if errorlevel 1 exit /b 1
"%EXE%" -I -B "%ROOT%wafer_studio\install_helpers.py"
if errorlevel 1 exit /b 1
"%EXE%" -I -B -m wafer_studio --version
exit /b %ERRORLEVEL%
