# WordVault installer for Windows 10/11. No admin rights needed.
#
#   Open PowerShell and paste:
#   irm https://raw.githubusercontent.com/ksvnrsurya-source/wordvault/main/install.ps1 | iex
#
# What it does:
#   - downloads WordVault into %LOCALAPPDATA%\WordVault\app
#   - downloads its own copy of Node.js (official, signed) into %LOCALAPPDATA%\WordVault\node
#   - adds Start menu + desktop shortcuts and an entry in Settings > Apps
#   - starts WordVault and opens the welcome page
# Running it again updates WordVault. Your words live in %APPDATA%\WordVault and are never touched.
#
# Test knobs (environment variables): WORDVAULT_HOME, WORDVAULT_SOURCE_ZIP, WORDVAULT_NO_START, WORDVAULT_NO_SHORTCUTS, WORDVAULT_UPDATE
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1).

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $Repo    = 'ksvnrsurya-source/wordvault'
  $Base    = if ($env:WORDVAULT_HOME) { $env:WORDVAULT_HOME } else { Join-Path $env:LOCALAPPDATA 'WordVault' }
  $AppDir  = Join-Path $Base 'app'
  $NodeDir = Join-Path $Base 'node'
  $Node    = Join-Path $NodeDir 'node.exe'
  $Tmp     = Join-Path $env:TEMP ('wordvault-setup-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  $Updating = [bool]$env:WORDVAULT_UPDATE -or (Test-Path (Join-Path $AppDir 'package.json'))

  function Step($m) { Write-Host "  - $m" }
  function Get-File($url, $out) { Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing -Headers @{ 'User-Agent' = 'wordvault-installer' } }

  Write-Host ''
  if ($Updating) { Write-Host 'Updating WordVault...' -ForegroundColor Cyan } else { Write-Host 'Installing WordVault...' -ForegroundColor Cyan }

  try {
    if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'WordVault needs Windows 10 or 11.' }
    New-Item -ItemType Directory -Force $Base, $Tmp | Out-Null

    # 1. Stop a running copy from this folder (only ours).
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -like "*$AppDir*" } |
      ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }
    Start-Sleep -Milliseconds 500

    # 2. Node.js (official zip, checked against nodejs.org's SHA-256 list). Kept between updates.
    $nodeOk = $false
    if (Test-Path $Node) { & $Node -e "require('node:sqlite')" 2>$null; $nodeOk = ($LASTEXITCODE -eq 0) }
    if (-not $nodeOk) {
      $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
      Step 'Finding the latest Node.js LTS...'
      $rel = (Invoke-RestMethod 'https://nodejs.org/dist/index.json' -UseBasicParsing) |
        Where-Object { $_.lts -and [int]($_.version.TrimStart('v').Split('.')[0]) -ge 22 -and $_.files -contains "win-$arch-zip" } |
        Select-Object -First 1
      if (-not $rel) { throw 'Could not find a Node.js download for this PC.' }
      $v = $rel.version; $name = "node-$v-win-$arch"
      Step "Downloading Node.js $v (about 30 MB)..."
      $zip = Join-Path $Tmp "$name.zip"
      Get-File "https://nodejs.org/dist/$v/$name.zip" $zip
      $sums = (Invoke-WebRequest "https://nodejs.org/dist/$v/SHASUMS256.txt" -UseBasicParsing).Content
      $line = ($sums -split "`n") | Where-Object { $_ -match "\s$([regex]::Escape("$name.zip"))\s*$" } | Select-Object -First 1
      if (-not $line) { throw 'Could not verify the Node.js download (no checksum found).' }
      $expected = ($line -split '\s+')[0].ToLower()
      $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
      if ($expected -ne $actual) { throw 'The Node.js download was damaged (checksum did not match). Please try again.' }
      Expand-Archive $zip -DestinationPath $Tmp -Force
      if (Test-Path $NodeDir) { Remove-Item $NodeDir -Recurse -Force }
      Move-Item (Join-Path $Tmp $name) $NodeDir
    } else { Step 'Node.js is already set up' }

    # 3. The app itself.
    $appZip = Join-Path $Tmp 'wordvault.zip'
    if ($env:WORDVAULT_SOURCE_ZIP) { Copy-Item $env:WORDVAULT_SOURCE_ZIP $appZip }
    else { Step 'Downloading WordVault...'; Get-File "https://codeload.github.com/$Repo/zip/refs/heads/main" $appZip }
    $unz = Join-Path $Tmp 'src'
    Expand-Archive $appZip -DestinationPath $unz -Force
    $src = Get-ChildItem $unz -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'island\island.ps1') } | Select-Object -First 1
    if (-not $src) { $src = Get-Item $unz }
    if (-not (Test-Path (Join-Path $src.FullName 'island\island.ps1'))) { throw 'The download did not look like WordVault.' }
    if (Test-Path $AppDir) { Remove-Item $AppDir -Recurse -Force }
    Move-Item $src.FullName $AppDir
    Get-ChildItem $AppDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
    $version = (Get-Content (Join-Path $AppDir 'package.json') -Raw | ConvertFrom-Json).version
    Copy-Item (Join-Path $AppDir 'scripts\uninstall.ps1') (Join-Path $Base 'uninstall.ps1') -Force

    # 4. Packages for the optional AI-assistant (MCP) link. The main app does not need them.
    Step 'Installing app packages...'
    $env:PATH = "$NodeDir;$env:PATH"
    Push-Location $AppDir
    try {
      $ErrorActionPreference = 'Continue'
      & $Node (Join-Path $NodeDir 'node_modules\npm\bin\npm-cli.js') ci --omit=dev --no-audit --no-fund --loglevel=error 2>&1 | Out-Null
      if ($LASTEXITCODE -ne 0) { Write-Host '    (packages skipped - only the AI-assistant link needs them)' -ForegroundColor DarkYellow }
    } finally { $ErrorActionPreference = 'Stop'; Pop-Location }

    # 5. Icon, shortcuts, and the Settings > Apps entry.
    $ico = Join-Path $Base 'wordvault.ico'
    try {
      Add-Type -AssemblyName System.Drawing
      $bmp = New-Object System.Drawing.Bitmap 64, 64
      $g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
      $p = New-Object System.Drawing.Drawing2D.GraphicsPath
      $p.AddArc(2, 18, 28, 28, 90, 180); $p.AddArc(34, 18, 28, 28, 270, 180); $p.CloseFigure()
      $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::Black)), $p)
      $g.DrawPath((New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(160, 255, 255, 255)), 2), $p)
      $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 139, 147, 255))), 12, 26, 12, 12)
      $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 251, 191, 36))), 40, 26, 12, 12)
      $g.Dispose()
      $fs = [IO.File]::Create($ico); [System.Drawing.Icon]::FromHandle($bmp.GetHicon()).Save($fs); $fs.Close()
    } catch { $ico = "$env:SystemRoot\System32\imageres.dll,76" }

    $island = Join-Path $AppDir 'island\island.ps1'
    $uninst = Join-Path $Base 'uninstall.ps1'
    $launchArgs = "--headless powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File `"$island`""
    if (-not $env:WORDVAULT_NO_SHORTCUTS) {
      $sh = New-Object -ComObject WScript.Shell
      function New-Link($path, $target, $arguments, $desc) {
        $l = $sh.CreateShortcut($path); $l.TargetPath = $target; $l.Arguments = $arguments
        $l.WorkingDirectory = $AppDir; $l.IconLocation = $ico; $l.Description = $desc; $l.Save()
      }
      $programs = [Environment]::GetFolderPath('Programs')
      New-Link (Join-Path $programs 'WordVault.lnk') 'conhost.exe' $launchArgs 'Catch new words in one keypress'
      New-Link (Join-Path ([Environment]::GetFolderPath('Desktop')) 'WordVault.lnk') 'conhost.exe' $launchArgs 'Catch new words in one keypress'
      New-Link (Join-Path $programs 'Uninstall WordVault.lnk') 'powershell.exe' "-NoProfile -ExecutionPolicy Bypass -File `"$uninst`"" 'Remove WordVault'

      $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\WordVault'
      New-Item -Path $key -Force | Out-Null
      $size = [int]((Get-ChildItem $Base -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
      @{ DisplayName = 'WordVault'; DisplayVersion = $version; Publisher = 'WordVault'; InstallLocation = $Base; DisplayIcon = $ico
         UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$uninst`"" }.GetEnumerator() |
        ForEach-Object { New-ItemProperty -Path $key -Name $_.Key -Value $_.Value -PropertyType String -Force | Out-Null }
      New-ItemProperty -Path $key -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
      New-ItemProperty -Path $key -Name NoRepair -Value 1 -PropertyType DWord -Force | Out-Null
      New-ItemProperty -Path $key -Name EstimatedSize -Value $size -PropertyType DWord -Force | Out-Null

      # Optional: let Claude Code read the word list, if Claude Code is installed.
      $claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
      if ($claude) {
        $ErrorActionPreference = 'Continue'
        try { & $claude mcp remove wordvault --scope user 2>&1 | Out-Null } catch {}
        try { & $claude mcp add wordvault --scope user -- $Node --no-warnings (Join-Path $AppDir 'mcp\server.mjs') 2>&1 | Out-Null; Step 'Connected to Claude Code' } catch {}
        $ErrorActionPreference = 'Stop'
      }
    }

    # 6. Start it.
    if (-not $env:WORDVAULT_NO_START) {
      Step 'Starting WordVault...'
      Start-Process conhost.exe -ArgumentList $launchArgs -WorkingDirectory $AppDir
      $api = 'http://127.0.0.1:47821'; $up = $false
      for ($i = 0; $i -lt 40 -and -not $up; $i++) {
        Start-Sleep -Milliseconds 500
        try { $up = (Invoke-RestMethod "$api/api/health" -TimeoutSec 2).app -eq 'wordvault' } catch {}
      }
      if ($up -and -not $Updating) {
        try { Invoke-RestMethod "$api/api/settings" -Method Post -ContentType 'application/json' -Body '{"launch_at_startup":"1"}' | Out-Null } catch {}
        $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
        if ($edge) { Start-Process $edge -ArgumentList "--app=$api/#welcome", '--window-size=1240,840' } else { Start-Process "$api/#welcome" }
      }
    }

    Write-Host ''
    Write-Host "WordVault $version is ready." -ForegroundColor Green
    if (-not $Updating -and -not $env:WORDVAULT_NO_START) {
      Write-Host '  1. Add your free Gemini key on the welcome page that just opened.'
      Write-Host '  2. Select any word on your screen and press Ctrl + Shift + Space.'
      Write-Host '  WordVault starts with Windows. To remove it: Start menu > Uninstall WordVault.'
    }
    Write-Host ''
  } catch {
    Write-Host ''
    Write-Host "WordVault could not be installed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Check your internet connection and run the same command again.'
    Write-Host ''
  } finally {
    if (Test-Path $Tmp) { Remove-Item $Tmp -Recurse -Force -ErrorAction SilentlyContinue }
  }
}
