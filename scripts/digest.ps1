# WordVault scheduled digest: Claude Code (headless) summarizes new words and emails them via Gmail.
param([ValidateSet('AM','PM')][string]$Period = $(if ((Get-Date).Hour -lt 12) { 'AM' } else { 'PM' }))

$ErrorActionPreference = 'Stop'
$logDir = Join-Path $env:APPDATA 'WordVault\logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir ("digest-{0:yyyyMMdd-HHmm}-$Period.log" -f (Get-Date))

$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
if (-not $claude) { $claude = Join-Path $env:USERPROFILE '.local\bin\claude.exe' }

$prompt = @"
You are writing the WordVault $Period vocabulary digest.

1. Call mcp__wordvault__get_digest_context with period "$Period".
2. If new_words and due_for_review are both empty, write a two-line digest saying no new words were saved and encouraging reading, then continue to step 4.
3. Write a friendly Markdown digest with:
   - Title: "WordVault $Period digest - <today's date>"
   - One line: how many new words, current streak, words due.
   - For each new word: **word** (pos, IPA) - meaning; the exact sentence it was found in as a quote with its source; one memory tip.
   - "Words to review" section listing up to 5 due words with a one-line meaning.
   - "Your notes" section listing open_notes (text + when), soonest first; skip the section if there are none.
   - A 3-question mini quiz (fill-in-the-blank using the saved sentences) with answers at the very bottom under "Answers".
4. Call mcp__wordvault__save_digest with period "$Period" and the Markdown.
5. If email_to is non-empty, send the digest to email_to using mcp__claude_ai_Gmail__send_message with subject "WordVault $Period digest - <today's date>" and the digest as the body (plain-text friendly Markdown). Do not email anyone else.
6. Reply with one line: what you saved and whether the email was sent.
"@

$tools = 'mcp__wordvault__get_digest_context,mcp__wordvault__save_digest,mcp__claude_ai_Gmail__send_message'
"[$(Get-Date -Format o)] Running $Period digest" | Out-File $log -Encoding utf8
try {
  # Pass the prompt on stdin: Windows PowerShell 5.1 mangles native-exe arguments that contain double quotes,
  # which silently truncated the instructions (and dropped the email step).
  $OutputEncoding = New-Object System.Text.UTF8Encoding $false
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
  $prompt | & $claude -p --allowedTools $tools 2>&1 | ForEach-Object { "$_" } | Out-File $log -Append -Encoding utf8
  "[$(Get-Date -Format o)] exit $LASTEXITCODE" | Out-File $log -Append -Encoding utf8
} catch {
  "[$(Get-Date -Format o)] FAILED: $_" | Out-File $log -Append -Encoding utf8
  exit 1
}
