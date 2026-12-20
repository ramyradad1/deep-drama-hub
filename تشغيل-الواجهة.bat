@echo off
setlocal
cd /d "%~dp0"
title Deep Drama Downloader
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org then try again.
  pause
  exit /b 1
)
node gui.mjs
if errorlevel 1 pause