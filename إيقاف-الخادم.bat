@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PORT=17321"

echo.
echo   [*] Stopping Deep Drama / Aflam Hub server & watchdog...
echo stop>"%~dp0.stop-watchdog"

powershell -NoProfile -Command "try { Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/shutdown' -Method POST -UseBasicParsing -TimeoutSec 2 | Out-Null } catch {}" >nul 2>&1

if exist "%~dp0.watchdog.pid" (
  set /p WPID=<"%~dp0.watchdog.pid"
  if not "%WPID%"=="" (
    timeout /t 1 /nobreak >nul
    taskkill /PID %WPID% /T /F >nul 2>&1
  )
  del /f /q "%~dp0.watchdog.pid" >nul 2>&1
)

del /f /q "%~dp0.stop-watchdog" >nul 2>&1
echo   [OK] Server & Watchdog stopped completely.
timeout /t 2 /nobreak >nul
