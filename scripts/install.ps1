# One-time setup: dependencies, Claude Code MCP registration, launch.
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
Set-Location $Root

Write-Host 'Installing Node dependencies...'
npm install --no-audit --no-fund | Out-Null

$node = (Get-Command node).Source
$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
if ($claude) {
  Write-Host 'Registering the WordVault MCP server with Claude Code (user scope)...'
  $ErrorActionPreference = 'Continue'
  try { & $claude mcp remove wordvault --scope user 2>$null | Out-Null } catch {}
  $ErrorActionPreference = 'Stop'
  & $claude mcp add wordvault --scope user -- $node --no-warnings "$Root\mcp\server.mjs"
} else {
  Write-Warning 'claude CLI not found - skip MCP registration. Run later: claude mcp add wordvault --scope user -- node --no-warnings "<path>\mcp\server.mjs"'
}

Write-Host 'Starting WordVault...'
& "$Root\start.cmd"
Write-Host "Done. Press Ctrl+Shift+Space after copying a sentence. Open the Vault from the island or tray, then add your Gemini key in Settings."
