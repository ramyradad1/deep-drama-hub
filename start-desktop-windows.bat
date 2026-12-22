@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    if not exist "C:\Program Files\nodejs\node.exe" (
        if not exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" (
            echo [X] Node.js 20+ is not installed or not in PATH.
            echo     Download it from: https://nodejs.org/
            pause
            exit /b 1
        )
    )
)

where pyw >nul 2>nul
if not errorlevel 1 (
    pyw -3 -c "import sys, tkinter; assert sys.version_info[0]>=3" >nul 2>nul
    if not errorlevel 1 (
        start "" pyw -3 "%~dp0hub-gui.py" %*
        exit /b 0
    )
)

where py >nul 2>nul
if not errorlevel 1 (
    py -3 -c "import sys, tkinter; assert sys.version_info[0]>=3" >nul 2>nul
    if not errorlevel 1 (
        start "" py -3 "%~dp0hub-gui.py" %*
        exit /b 0
    )
)

where pythonw >nul 2>nul
if not errorlevel 1 (
    python -c "import sys, tkinter; assert sys.version_info[0]>=3" >nul 2>nul
    if not errorlevel 1 (
        start "" pythonw "%~dp0hub-gui.py" %*
        exit /b 0
    )
)

for %%P in (python python3) do (
    %%P -c "import sys, tkinter; assert sys.version_info[0]>=3" >nul 2>nul
    if not errorlevel 1 (
        %%P "%~dp0hub-gui.py" %*
        exit /b %errorlevel%
    )
)

for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*" "C:\Program Files\Python3*" "C:\Python3*") do (
    if exist "%%D\pythonw.exe" (
        start "" "%%D\pythonw.exe" "%~dp0hub-gui.py" %*
        exit /b 0
    )
    if exist "%%D\python.exe" (
        "%%D\python.exe" "%~dp0hub-gui.py" %*
        exit /b %errorlevel%
    )
)

echo [X] Python 3 with Tkinter was not found.
echo     Install Python 3 from https://www.python.org/downloads/
echo     Make sure to check "Add Python to PATH" and "tcl/tk and IDLE".
pause
exit /b 1
