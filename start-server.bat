@echo off
setlocal

REM UAV Server one-click launcher (Windows)
REM NOTE: This .bat will show a console window.
REM If you want a fully silent start (no console), double-click start-server.vbs instead.

set "ROOT=%~dp0"
set "SERVER_DIR=%ROOT%server"

if not exist "%SERVER_DIR%\uav-server.exe" if not exist "%SERVER_DIR%\index.js" (
  echo [ERROR] Cannot find "%SERVER_DIR%\uav-server.exe" or "%SERVER_DIR%\index.js"
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\windows\Start-UavServer.ps1" -ServerDir "%SERVER_DIR%" -Port 3001
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to start server.
  pause
  exit /b 1
)

exit /b 0
