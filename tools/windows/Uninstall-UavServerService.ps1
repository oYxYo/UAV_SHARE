param(
  [Parameter(Mandatory=$true)][string]$NssmPath,
  [string]$ServiceName = "UavServer"
)

$ErrorActionPreference = "Stop"

if (!(Test-Path $NssmPath)) { throw "nssm.exe not found: $NssmPath" }

Write-Host "[INFO] Stopping service (if running): $ServiceName"
try { Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue } catch {}

Write-Host "[INFO] Removing service: $ServiceName"
& $NssmPath remove $ServiceName confirm | Out-Host

Write-Host "[INFO] Done."

