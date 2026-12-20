param(
  [int]$Port = 17321
)

$ErrorActionPreference = 'SilentlyContinue'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

$StopFlag = Join-Path $ScriptDir '.stop-watchdog'
$PidFile  = Join-Path $ScriptDir '.watchdog.pid'
$LogFile  = Join-Path $ScriptDir 'server.log'
$NodeExe  = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeExe) { $NodeExe = 'node' }

if (Test-Path $StopFlag) { Remove-Item $StopFlag -Force }
$PID | Set-Content -Path $PidFile -Encoding ASCII

if ($env:PORT) {
  $parsed = 0
  if ([int]::TryParse($env:PORT, [ref]$parsed) -and $parsed -gt 0) { $Port = $parsed }
}

function Test-ServerUp {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/config" -UseBasicParsing -TimeoutSec 2
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

try {
  while ($true) {
    if (Test-Path $StopFlag) { break }

    if (-not (Test-ServerUp)) {
      $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
      Add-Content -Path $LogFile -Value "[$stamp] [watchdog] Starting gui.mjs on port $Port..." -Encoding UTF8

      $p = Start-Process -FilePath $NodeExe `
        -ArgumentList @('gui.mjs', '--no-open') `
        -WorkingDirectory $ScriptDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $ScriptDir '.server-out.log') `
        -RedirectStandardError  (Join-Path $ScriptDir '.server-err.log') `
        -PassThru

      while (-not $p.HasExited) {
        Start-Sleep -Seconds 2
        if (Test-Path $StopFlag) {
          try {
            Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/shutdown" -Method POST -UseBasicParsing -TimeoutSec 2 | Out-Null
          } catch {}
          Start-Sleep -Milliseconds 700
          if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
          break
        }
      }

      if (Test-Path $StopFlag) { break }

      $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
      Add-Content -Path $LogFile -Value "[$stamp] [watchdog] gui.mjs exited ($($p.ExitCode)) — restarting in 3s..." -Encoding UTF8
      Start-Sleep -Seconds 3
    } else {
      Start-Sleep -Seconds 3
    }
  }
} finally {
  if (Test-Path $StopFlag) { Remove-Item $StopFlag -Force }
  if (Test-Path $PidFile)  { Remove-Item $PidFile  -Force }
}
