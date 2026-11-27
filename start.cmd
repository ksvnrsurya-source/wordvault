@echo off
rem Launch the WordVault island (it starts the background service itself). conhost --headless avoids a console window.
start "" conhost.exe --headless powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0island\island.ps1"
