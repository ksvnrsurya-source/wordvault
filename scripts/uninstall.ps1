# WordVault uninstaller. The installer copies this file to %LOCALAPPDATA%\WordVault\uninstall.ps1.
# Removes the app, its Node.js copy, shortcuts, scheduled tasks and the Settings > Apps entry.
# Saved words (%APPDATA%\WordVault) are deleted only if you say Yes.
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1).

$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName PresentationFramework
$Base   = Split-Path $MyInvocation.MyCommand.Path -Parent
$AppDir = Join-Path $Base 'app'
$Data   = Join-Path $env:APPDATA 'WordVault'

# Safety: only run from an installed copy (<base>\uninstall.ps1 next to <base>\app), never from a source checkout.
if (-not (Test-Path (Join-Path $AppDir 'island\island.ps1')) -or (Test-Path (Join-Path $Base '.git'))) {
  [void][System.Windows.MessageBox]::Show('This uninstaller only works on an installed copy of WordVault.', 'Uninstall WordVault', 'OK', 'Information')
  return
}

$ok = [System.Windows.MessageBox]::Show('Remove WordVault from this computer?', 'Uninstall WordVault', 'YesNo', 'Question')
if ($ok -ne 'Yes') { return }

# Stop the island and the background service (only ours).
Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*$AppDir*" -and $_.ProcessId -ne $PID } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }

# Scheduled tasks (morning story, digests), shortcuts, Settings > Apps entry, Claude Code link.
Get-ScheduledTask -TaskName 'WordVault*' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue
foreach ($lnk in @(
    (Join-Path ([Environment]::GetFolderPath('Startup')) 'WordVault.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'WordVault.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Uninstall WordVault.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'WordVault.lnk'))) {
  if (Test-Path $lnk) { Remove-Item $lnk -Force -ErrorAction SilentlyContinue }
}
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\WordVault' -Recurse -Force -ErrorAction SilentlyContinue
$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
if ($claude) { try { & $claude mcp remove wordvault --scope user 2>&1 | Out-Null } catch {} }

# Saved words: ask, default No.
if (Test-Path $Data) {
  $del = [System.Windows.MessageBox]::Show(
    "Also delete your saved words, notes and settings?`n`nChoose No to keep them. If you install WordVault again later, they come back.",
    'Uninstall WordVault', 'YesNo', 'Warning', 'No')
  if ($del -eq 'Yes') { Start-Sleep -Milliseconds 500; Remove-Item $Data -Recurse -Force -ErrorAction SilentlyContinue }
}

# The app folder (this script lives in it, so finish after we exit).
Start-Sleep -Milliseconds 500
Start-Process cmd.exe -ArgumentList '/c', "timeout /t 2 /nobreak >nul & rmdir /s /q `"$Base`"" -WindowStyle Hidden
[void][System.Windows.MessageBox]::Show('WordVault has been removed.', 'Uninstall WordVault', 'OK', 'Information')
