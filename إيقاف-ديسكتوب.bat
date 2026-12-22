@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo stop > ".desktop-manual-stop"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$pf = '.desktop-watchdog.pid'; " ^
  "if (Test-Path $pf) { $wp = (Get-Content $pf | Select-Object -First 1).Trim(); if ($wp -match '^\d+$') { Stop-Process -Id ([int]$wp) -Force -ErrorAction SilentlyContinue }; Remove-Item $pf -Force -ErrorAction SilentlyContinue }; " ^
  "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*desktop-watchdog-windows.ps1*' -or $_.CommandLine -like '*hub-gui.py*' -or $_.CommandLine -like '*desktop-bridge.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

echo [OK] Deep Drama Desktop stopped completely.
timeout /t 2 >nul
