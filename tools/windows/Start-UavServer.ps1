param(
  [Parameter(Mandatory=$true)][string]$ServerDir,
  [int]$Port = 3001,
  [int]$HealthTimeoutSeconds = 25,
  [switch]$Silent
)

$ErrorActionPreference = "Stop"

function Write-Info([string]$msg) { Write-Host "[INFO] $msg" }
function Write-Warn([string]$msg) { Write-Host "[WARN] $msg" -ForegroundColor Yellow }
function Write-Err([string]$msg)  { Write-Host "[ERROR] $msg" -ForegroundColor Red }

if (!(Test-Path $ServerDir)) { throw "ServerDir not found: $ServerDir" }

$serverIndex = Join-Path $ServerDir "index.js"
$serverExe = Join-Path $ServerDir "uav-server.exe"
$hasExe = Test-Path $serverExe
$hasIndex = Test-Path $serverIndex
if (-not $hasExe -and -not $hasIndex) {
  throw "Neither uav-server.exe nor index.js found in: $ServerDir"
}

Write-Info "ServerDir: $ServerDir"
Write-Info "Port: $Port"

# If already running, just open UI and exit (avoid starting a second instance).
$healthUrl = "http://127.0.0.1:$Port/health"
$uiUrl = "http://127.0.0.1:$Port/"
try {
  $resp0 = Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 -Uri $healthUrl
  if ($resp0.StatusCode -ge 200 -and $resp0.StatusCode -lt 500) {
    Write-Info "Server already running. Opening UI: $uiUrl"
    Start-Process $uiUrl | Out-Null
    exit 0
  }
} catch {
  # not running yet
}

# Node is only required when launching index.js (development / source install).
if (-not $hasExe) {
  try {
    $nodeVersion = & node -v 2>$null
    if (-not $nodeVersion) { throw "node not found" }
    Write-Info "Node: $nodeVersion"
  } catch {
    Write-Err "Node.js is not installed or not in PATH."
    Write-Host "Install Node.js LTS and retry."
    exit 1
  }
}

# Free the port if occupied (best-effort)
try {
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  foreach ($c in $conns) {
    $pid = $c.OwningProcess
    if ($pid -and $pid -ne 0) {
      $p = Get-Process -Id $pid -ErrorAction SilentlyContinue
      $pname = if ($p) { $p.ProcessName } else { "unknown" }
      Write-Warn "Port $Port is already in use by PID=$pid ($pname). Attempting to stop it."
      Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue
    }
  }
} catch {
  Write-Warn "Could not query/stop the process on port $Port. You may need admin rights."
}

# Start server in a new console window so it stays alive after this script exits
Write-Info "Starting server..."
$logDir = Join-Path $ServerDir "logs"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$stdout = Join-Path $logDir "stdout.log"
$stderr = Join-Path $logDir "stderr.log"

$entry = $null
$args = @()
if ($hasExe) {
  $entry = $serverExe
  Write-Info "Using packaged executable: $serverExe"
} else {
  $entry = "node"
  $args = @($serverIndex)
  Write-Info "Using Node entry: $serverIndex"
}

$sp = @{
  FilePath               = $entry
  WorkingDirectory       = $ServerDir
  RedirectStandardOutput = $stdout
  RedirectStandardError  = $stderr
  WindowStyle            = "Hidden"
}
if ($args.Count -gt 0) { $sp["ArgumentList"] = $args }
if (-not $Silent) { $sp.Remove("WindowStyle") }
Start-Process @sp | Out-Null

# Wait until health endpoint is ready, then open browser.
Write-Info "Waiting for health check: $healthUrl"
$deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
$ok = $false
while ((Get-Date) -lt $deadline) {
  try {
    $resp = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $healthUrl
    if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) {
      $ok = $true
      break
    }
  } catch {
    Start-Sleep -Milliseconds 500
  }
}

if (-not $ok) {
  Write-Warn "Server did not respond in time. It may still be starting."
  Write-Info "You can try opening: $uiUrl"
  Start-Process $uiUrl | Out-Null
  exit 0
}

Write-Info "Server is up. Opening UI: $uiUrl"
Start-Process $uiUrl | Out-Null
exit 0

