@echo off
rem ==========================================================================
rem  MC Skin Workshop - local launcher (pure ASCII for Windows codepage safety)
rem  Usage: double-click, or run this launcher with [--port N] [--no-open]
rem  Requires: Python 3 (standard library only; nothing is downloaded/installed)
rem ==========================================================================
setlocal EnableExtensions
chcp 65001 >nul 2>nul
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PYTHONUNBUFFERED=1"
cd /d "%~dp0"
title MC Skin Workshop

set "PY_CMD="

rem --- Prefer "python" (must be Python 3) ---
where python >nul 2>nul
if not errorlevel 1 (
    python -c "import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)" >nul 2>nul
    if not errorlevel 1 set "PY_CMD=python"
)

rem --- Fall back to the Python launcher: py -3 ---
if not defined PY_CMD (
    where py >nul 2>nul
    if not errorlevel 1 (
        py -3 -c "import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)" >nul 2>nul
        if not errorlevel 1 set "PY_CMD=py -3"
    )
)

if not defined PY_CMD (
    echo.
    echo [ERROR] Python 3 was not found on this computer.
    echo         Please install Python 3 from https://www.python.org/ and run this launcher again.
    echo         This launcher only uses the Python standard library; it downloads nothing.
    echo.
    pause
    exit /b 1
)

echo Starting MC Skin Workshop local server with: %PY_CMD%
echo.
%PY_CMD% "%~dp0server.py" %*
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" (
    echo [ERROR] The local server stopped with exit code %EXIT_CODE%.
    echo         Read the messages above, then press any key to close this window.
    echo.
    pause
) else (
    echo The local server has stopped. You can close this window.
)
endlocal & exit /b %EXIT_CODE%
