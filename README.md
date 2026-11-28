# WordVault

Save any word you meet on your screen in one keypress, and remember it.
Select a word, press **Ctrl+Shift+Space**, and a small bar drops down from the top of the screen with the meaning *for that sentence*. Press **Enter** to save it. Every morning your phone can get a short story built from your saved words.

## Install (Windows 10 / 11)
1. Press the **Windows key**, type **PowerShell**, and open it.
2. Paste this line and press **Enter**:
   ```powershell
   irm https://raw.githubusercontent.com/ksvnrsurya-source/wordvault/main/install.ps1 | iex
   ```
3. Wait about a minute. A welcome page opens. Paste your free Gemini key there ([get one here](https://aistudio.google.com/apikey)).
4. Done. Select any word on your screen and press **Ctrl+Shift+Space**.

No admin rights needed. WordVault starts with Windows, and you can open it from the Start menu.
- **Update:** Vault → Settings → **Check for updates**. Your words are kept.
- **Uninstall:** Start menu → **Uninstall WordVault** (or Settings → Apps). It asks before deleting your words.
- **Your data** stays on your computer in `%APPDATA%\WordVault`. Only the word and its sentence are sent to Google Gemini to get the meaning.

Why a command and not a setup.exe? Windows blocks setup files from unknown makers (Smart App Control). WordVault only uses programs Windows already trusts: PowerShell, the official Node.js, and Edge.

## For developers
- First time: `powershell -ExecutionPolicy Bypass -File scripts\install.ps1` (uses the Node.js on your PATH, needs Node 22.13+).
- After that: double-click `start.cmd`, or turn on "Start WordVault with Windows" in Settings.
- Problem mode (Ctrl+Alt+P) only appears when DSA Forge sits next to this folder. Google Calendar and email digests only appear when Claude Code is installed.

## Using the island
| Key / action | What it does |
|---|---|
| Ctrl+Shift+Space | **Word mode.** Whatever you copied (a word, phrase or whole sentence) is captured as-is and explained by Gemini |
| Ctrl+Alt+N, or the note button on the pill | **Note mode.** Quick note or reminder ("Make a cup of coffee tomorrow" becomes a reminder for tomorrow at 9 AM) |
| Ctrl+Alt+P, or the `{ }` button on the pill | **Problem mode.** Logs a problem you just solved (LeetCode, other coding sites, YouTube, college), with a screenshot |
| Ctrl+Tab | Cycle Word → Note → Problem |
| Enter | Save · **Ctrl+Enter** saves a word or problem and opens it in the Vault |
| Esc | Close and return to your app |
| Click the resting pill | Open the Vault |
| Tray icon | Capture, Quick note, Vault, Review, Pause, Quit |

**Grab without copying:** select text anywhere and press Ctrl+Shift+Space; you don't need Ctrl+C. WordVault reads the selection through Windows UI Automation. If that fails, it presses Ctrl+C for you and then restores whatever was on your clipboard (text, image or files). It never simulates Ctrl+C in terminals or code editors (VS Code, Antigravity, Cursor, Windows Terminal...), because there it would stop a running program; in those apps, copy first. You can turn this off in Settings.

**Images:** paste (Ctrl+V) or drop an image onto the Word or Note card.
- **Word:** if the word box is empty, Gemini reads the image and fills in the word, plus the sentence around it. Otherwise the image becomes context for the meaning.
- **Note:** the image is attached to the note.
- In the Vault, paste images into a word's detail panel or the note box.

**Voice capture (separate):** press **Ctrl+Shift+Alt+Space** or the red mic on the pill, speak, then press it again or click Done.
- "serendipity" or "save the word ubiquitous" saves a word with its meaning.
- "remind me to call mom at 6pm" saves a note with a reminder.
- "what does ephemeral mean in Tamil?" gets a spoken answer.
- Word and note results have **Undo**.

**Problem tracker:** right after solving something, press **Ctrl+Alt+P** while the problem is still on screen.
- The island screenshots that window (the island hides itself from the shot) and fills in the title from the browser tab ("Two Sum - LeetCode" becomes "Two Sum"). With a Gemini key, the screenshot is read too, so this works for PDFs and photos of college problems.
- If you've logged the problem before, the island shows *Seen before · done 2× · last 4 days ago · this is #3*. It's counted as another attempt, so repeats and the gaps between them are tracked. If a similar title exists, click the suggestion to use it.
- Choose **Solved / Partly / Stuck / Watched**, then how it felt (**Hard / Okay / Easy**). Under *What I didn't understand*, separate several points with `;`. Press Enter.
- Each problem gets a spaced-repetition revisit date (1 → 3 → 7+ days, sooner if it was hard or you got stuck). The pill shows "N to revisit".
- **Vault → Problems** has a year heatmap, streaks, the list with `×N` and the gap strip (`●—4d—●—9d—●`), and per-problem attempt timelines with screenshots. Doubts can be ticked off or explained by Gemini. Use **Log a solve** there for old solves (it has a date picker).
- If you close the card without logging, its screenshot is deleted.

**Google Calendar:** notes with a time get an "Add to Google Calendar" chip (on by default, switchable in Settings). Claude Code creates the event in the background using your Google Calendar connector. The Vault shows *Adding… / In Calendar / Retry*.

**Clipboard:** the island pre-fills only text you copied in the last 3 minutes that hasn't been captured yet. It never uses links, file paths or anything that looks like a key or token.

**Ask the AI:** the bar under the meaning takes any question about the word, or a general question if no word is entered: "Tell me in Tamil", "give me 3 examples", "difference from fleeting?".
- Click the mic (or press **Ctrl+M**) and just speak, in English, Tamil or a mix. Click again or press **Enter** to send. The answer is read back to you: the Windows voice for English, Gemini's voice for Tamil and other languages.
- Follow-up questions remember the conversation, and when you save the word, the Q&A goes into its notes.
- If the mic hears nothing, allow desktop apps in Windows Settings > Privacy & security > Microphone.

**Reminders:** when a note's time arrives, the island expands with the note and offers **Done**, **10 min** or **1 hour**.
Time phrases it understands include "tomorrow", "tonight", "at 5pm", "in 20 minutes", "friday morning", "next week". You can also pick a time chip.
The sentence a selected word came from is filled in automatically. It's read from the app through UI Automation first, which is instant and works in browsers, Edge PDFs, Word and Notepad. If that fails, a screenshot of the window is sent to Gemini (`POST /api/find-sentence`); it is never saved, and it is skipped in terminals and code editors. You can still use **Sentence** in word mode to paste or correct it. The source page title is recorded only for browser windows.

## Claude Code
Registered as the `wordvault` MCP server (user scope). Tools: `list_words`, `get_word`, `search_words`, `add_word`, `update_word`, `delete_word`, `get_due_reviews`, `get_stats`, `list_notes`, `add_note`, `update_note`, `delete_note`, `get_digest_context`, `save_digest`, `list_digests`, plus the problem tracker: `list_problems`, `get_problem`, `log_attempt`, `get_due_problems`, `list_doubts`, `resolve_doubt`, `get_problem_stats`. Digests include your open notes, problems to revisit and open doubts.
Example prompts: *"What words did I save this week? Quiz me on them."*, *"Tag every word from that Economist article as #econ."*, *"Which problems are due today? Explain my open doubts on them."*, *"How many times have I solved Two Sum, and how far apart?"*

**Scheduled digests:** go to Vault → Settings → Claude Code digests, set an email and times (default 09:00, 21:00), and click **Apply schedule**.
Windows Task Scheduler then runs `scripts\digest.ps1`. That runs `claude -p`, which uses the WordVault MCP tools and your Gmail connector, saves the digest (it appears in the Digests tab) and emails it.
Logs are in `%APPDATA%\WordVault\logs`.

**Morning Word Story (phone push):** every morning (default 07:00) your phone gets a short story that uses 10 of your saved words, with a Meanings list underneath.
1. Install the free **ntfy** app on your phone (Play Store or App Store).
2. In Vault → Settings → Morning Word Story, click **Generate** to create a private topic name. Then in the ntfy app, tap **+** and subscribe to that exact topic.
3. Click **Send test now** to check that it works, then turn on **Send me a story every morning**.

The `WordVault Story` scheduled task runs `scripts\story.mjs` every day at 20:00 and at logon. When it runs after the PC was off, it catches up. Gemini writes the story, and the task queues it on ntfy.sh with a delayed delivery. ntfy.sh holds the message and sends it to your phone at 07:00, so the PC can be off then. If the 07:00 slot was missed, the story is sent as soon as the PC is on.
Every story is also saved in the Digests tab, under `STORY`. Manual commands: `node scripts\story.mjs` (queue anything due), `node scripts\story.mjs --now` (send a test now), or ask Claude Code ("send me a word story", which uses the `send_story` MCP tool).

## How it's built (and why)
This PC has **Smart App Control** on, which blocks unsigned apps such as Electron. So WordVault runs only on runtimes Windows already trusts:
- `island/island.ps1`: WPF window run by Windows PowerShell (global hotkey, animations, tray).
- `server/`: Node.js service on `127.0.0.1:47821` (SQLite via built-in `node:sqlite`, Gemini REST, enrichment queue, Vault UI).
- `vault/`: the web UI, opened as an Edge app window.
- `mcp/server.mjs`: MCP server that reads the same database directly, so it works even if the app is closed.

Data: `%APPDATA%\WordVault\vault.db`. The Gemini key is stored in that local database, readable only by your Windows account.
