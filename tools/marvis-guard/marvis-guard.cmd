@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0marvis-guard-toggle.ps1" %*
if "%~1"=="" pause
