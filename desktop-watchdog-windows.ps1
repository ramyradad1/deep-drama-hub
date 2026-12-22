$ErrorActionPreference = 'SilentlyContinue'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

$StopFile = Join-Path $ScriptDir '.desktop-manual-stop'
$PidFile  = Join-Path $ScriptDir '.desktop-watchdog.pid'
$LogFile  = Join-Path $ScriptDir 'desktop-gui.log'

# Clear any previous manual stop marker
Remove-Item -Path $StopFile -Force -ErrorAction SilentlyContinue

# Prevent duplicate watchdogs
if (Test-Path $PidFile) {
  $oldPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($oldPid -match '^\d+$') {
    $existing = Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue
    if ($existing) { exit 0 }
  }
}
Set-Content -Path $PidFile -Value $PID -Encoding ASCII

function Resolve-PythonW {
  $cands = @(
    "$env:LOCALAPPDATA\Programs\Python\Python312\pythonw.exe",
    "$env:LOCALAPPDATA\Programs\Python\Python313\pythonw.exe",
    "$env:LOCALAPPDATA\Programs\Python\Python311\pythonw.exe"
  )
  foreach ($d in (Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*" -Directory -ErrorAction SilentlyContinue)) {
    $cands += (Join-Path $d.FullName 'pythonw.exe')
  }
  $cmd = Get-Command pythonw -ErrorAction SilentlyContinue
  if ($cmd) { $cands += $cmd.Source }
  foreach ($c in $cands) {
    if ($c -and (Test-Path $c) -and ($c -notlike '*WindowsApps*')) { return $c }
  }
  $pyCmd = Get-Command python -ErrorAction SilentlyContinue
  if ($pyCmd -and ($pyCmd.Source -notlike '*WindowsApps*')) { return $pyCmd.Source }
  return $null
}

$PyExe = Resolve-PythonW
if (-not $PyExe) {
  Add-Content -Path $LogFile -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] ERROR: Python 3 not found"
  Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
  exit 1
}

try {
  while (-not (Test-Path $StopFile)) {
    Add-Content -Path $LogFile -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Starting Deep Drama Desktop Hub (Always-On)..."
    $proc = Start-Process -FilePath $PyExe -ArgumentList @((Join-Path $ScriptDir 'hub-gui.py'), '--resume') -WorkingDirectory $ScriptDir -PassThru -Wait
    if (Test-Path $StopFile) {
      Add-Content -Path $LogFile -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Manual stop marker detected - exiting watchdog."
      break
    }
    Add-Content -Path $LogFile -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Hub exited (code=$($proc.ExitCode)) - auto-restarting in 3s..."
    Start-Sleep -Seconds 3
  }
} finally {
  Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
}
