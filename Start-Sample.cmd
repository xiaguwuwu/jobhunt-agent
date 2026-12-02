@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "runtime\node.exe" (
  echo Extract the entire ZIP before launching Start-Sample.cmd.
  pause
  exit /b 1
)
runtime\node.exe workspace\console\server.js --agent-sample --open
if errorlevel 1 pause
