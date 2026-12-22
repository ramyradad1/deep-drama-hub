@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [X] Node.js 20+ is not installed or not in PATH.
    echo     Download it from: https://nodejs.org/
    pause
    exit /b 1
)

set "PY_CMD="

where py >nul 2>nul
if not errorlevel 1 (
    py -3 -c "import tkinter" >nul 2>nul
    if not errorlevel 1 (
        where pyw >nul 2>nul
        if not errorlevel 1 (
            start "" pyw -3 "%~dp0hub-gui.py" %*
            exit /b 0
        )
        set "PY_CMD=py -3"
    )
)

if "%PY_CMD%"=="" (
    for %%P in (python python3) do (
        if "%PY_CMD%"=="" (
            %%P -c "import sys, tkinter; assert sys.version_info[0]>=3" >nul 2>nul
            if not errorlevel 1 (
                set "PY_CMD=%%P"
            )
        )
    )
)

if "%PY_CMD%"=="" (
    echo [X] Python 3 with Tkinter was not found.
    echo     Install Python 3 from https://www.python.org/downloads/
    echo     Make sure to check "Add Python to PATH" and "tcl/tk and IDLE".
    pause
    exit /b 1
)

if /i "%PY_CMD%"=="python" (
    where pythonw >nul 2>nul
    if not errorlevel 1 (
        start "" pythonw "%~dp0hub-gui.py" %*
        exit /b 0
    )
)

%PY_CMD% "%~dp0hub-gui.py" %*
if errorlevel 1 (
    echo.
    echo [X] Desktop Hub exited with an error.
    pause
    exit /b 1
)
