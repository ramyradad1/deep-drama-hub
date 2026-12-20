@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PORT=17321"

echo.
echo   ============================================================
echo    Deep Drama / Aflam Hub - Windows Always-On Control Panel
echo   ============================================================
echo.

:ensure_running
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/config' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo   [*] Starting always-on background server...
  wscript //nologo "%~dp0تشغيل-دائم-ويندوز.vbs"
  set /a TRIES=0
  :wait_loop
  set /a TRIES+=1
  timeout /t 1 /nobreak >nul
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/config' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
  if not errorlevel 1 goto is_up
  if %TRIES% LSS 10 goto wait_loop
)

:is_up
echo   [OK] Server is RUNNING 24/7 on http://127.0.0.1:%PORT%
start "" "http://127.0.0.1:%PORT%"

:menu
echo.
echo   [1] Open Dashboard in Browser
echo   [2] Close this window ONLY (server keeps running 24/7!)
echo   [3] STOP Server & Watchdog completely
echo   [4] Enable Auto-Start on Windows Login (Startup folder)
echo.
set /p CH="  Choose [1-4]: "

if "%CH%"=="1" (
  start "" "http://127.0.0.1:%PORT%"
  goto menu
)
if "%CH%"=="2" exit /b 0
if "%CH%"=="3" (
  call "%~dp0إيقاف-الخادم.bat"
  exit /b 0
)
if "%CH%"=="4" (
  powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $lnk = $ws.CreateShortcut([Environment]::GetFolderPath('Startup') + '\DeepDramaHub.lnk'); $lnk.TargetPath = 'wscript.exe'; $lnk.Arguments = '//nologo ""%~dp0تشغيل-دائم-ويندوز.vbs""'; $lnk.WorkingDirectory = '%~dp0'; $lnk.Save(); Write-Host '  [OK] Auto-start enabled in Windows Startup folder!'"
  goto menu
)
goto menu
