param(
  [Parameter(Mandatory=$true)][string]$NssmPath,
  [Parameter(Mandatory=$true)][string]$ServerDir,
  [string]$ServiceName = "UavServer",
  [int]$Port = 3001
)

$ErrorActionPreference = "Stop"

if (!(Test-Path $NssmPath)) { throw "nssm.exe not found: $NssmPath" }

$serverExe = Join-Path $ServerDir "uav-server.exe"
$serverIndex = Join-Path $ServerDir "index.js"
$hasExe = Test-Path $serverExe
$hasIndex = Test-Path $serverIndex
if (-not $hasExe -and -not $hasIndex) {
  throw "Neither uav-server.exe nor index.js found in: $ServerDir"
}

if ($hasExe) {
  $app = $serverExe
  $appArgs = $null
} else {
  $app = (Get-Command node -ErrorAction Stop).Source
  $appArgs = $serverIndex
}

Write-Host "[INFO] Installing service: $ServiceName"
Write-Host "[INFO] NSSM: $NssmPath"
Write-Host "[INFO] WorkingDir: $ServerDir"
if ($hasExe) {
  Write-Host "[INFO] App: $app"
} else {
  Write-Host "[INFO] Node: $app"
  Write-Host "[INFO] App: node $appArgs"
}

if ($appArgs) {
  & $NssmPath install $ServiceName $app $appArgs | Out-Host
} else {
  & $NssmPath install $ServiceName $app | Out-Host
}
& $NssmPath set $ServiceName AppDirectory $ServerDir | Out-Host
& $NssmPath set $ServiceName DisplayName "UAV Server" | Out-Host
& $NssmPath set $ServiceName Description "UAV server (HTTP+WebSocket) and web UI on port $Port" | Out-Host

# Auto-restart on crash
& $NssmPath set $ServiceName AppExit Default Restart | Out-Host
& $NssmPath set $ServiceName AppRestartDelay 2000 | Out-Host

# Logs
$logDir = Join-Path $ServerDir "logs"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
& $NssmPath set $ServiceName AppStdout (Join-Path $logDir "stdout.log") | Out-Host
& $NssmPath set $ServiceName AppStderr (Join-Path $logDir "stderr.log") | Out-Host
& $NssmPath set $ServiceName AppRotateFiles 1 | Out-Host
& $NssmPath set $ServiceName AppRotateOnline 1 | Out-Host
& $NssmPath set $ServiceName AppRotateSeconds 86400 | Out-Host

Write-Host "[INFO] Starting service..."
Start-Service -Name $ServiceName

Write-Host "[INFO] Done. UI should be at http://localhost:$Port/"

