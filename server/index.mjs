// WordVault local service: HTTP API for the island + vault UI, Gemini enrichment queue.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as db from './db.mjs';
import * as story from './story.mjs';
import crypto from 'node:crypto';
import { searchImages, webImgFile } from './images.mjs';
import { enrich, imageQuery, listModels, pickDefaultModel, ask, tts, wav, vision, voiceCommand, extractProblem, explainDoubt, findSentence } from './gemini.mjs';
const TTS_DIR = path.join(db.DATA_DIR, 'tts');
// Optional extras: Claude Code (calendar, digests) and DSA Forge (problem mode) only light up when they are installed.
const CLAUDE = (() => {
  const local = path.join(process.env.USERPROFILE || '', '.local', 'bin', 'claude.exe');
  if (fs.existsSync(local)) return local;
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean))
    for (const name of ['claude.exe', 'claude.cmd']) { const p = path.join(dir, name); if (fs.existsSync(p)) return p; }
  return '';
})();
const HAS_CLAUDE = !!CLAUDE;
const mediaIds = v => (Array.isArray(v) ? v : []).map(Number).filter(Boolean);

// ---------- Google Calendar via Claude Code (uses the user's Google Calendar connector) ----------
function localIso(d) {
  const off = -d.getTimezoneOffset(), sign = off >= 0 ? '+' : '-', pad = n => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${sign}${pad(off / 60)}:${pad(off % 60)}`;
}
function calendarSync(id) {
  const n = db.getNote(id);
  if (!n || !n.remind_at || !HAS_CLAUDE) return n;
  db.setNoteCalendar(id, { status: 'pending', error: '' });
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start = new Date(n.remind_at), end = new Date(start.getTime() + 15 * 60e3);
  const prompt =
    'Create exactly one event on my primary Google Calendar using the Google Calendar create_event tool, then stop.\n' +
    `Title: ${n.text}\nStart: ${localIso(start)} (time zone ${tz})\nEnd: ${localIso(end)} (time zone ${tz})\n` +
    'Description: Reminder from WordVault.\nIf the tool supports reminders, add a popup reminder at the start time.\n' +
    'Do not create, change or delete anything else. When done, reply with exactly one line: EVENT_ID=<the created event id>  ' +
    '(or ERROR=<short reason> if it failed).';
  const p = spawn(CLAUDE, ['-p', '--allowedTools', 'mcp__claude_ai_Google_Calendar__create_event'], { windowsHide: true, cwd: db.DATA_DIR });
  let out = '';
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  p.on('error', e => db.setNoteCalendar(id, { status: 'failed', error: `Could not start Claude Code: ${e.message}` }));
  const timer = setTimeout(() => p.kill(), 180e3);
  p.on('close', code => {
    clearTimeout(timer);
    const m = out.match(/EVENT_ID=(\S+)/);
    if (m) db.setNoteCalendar(id, { status: 'added', event_id: m[1], error: '' });
    else db.setNoteCalendar(id, { status: 'failed', error: (out.match(/ERROR=(.*)/) || [])[1] || out.trim().slice(-200) || `exit ${code}` });
    log('calendar note', id, m ? 'added' : 'failed', out.trim().slice(-300).replace(/\s+/g, ' '));
  });
  p.stdin.end(prompt);
  return db.getNote(id);
}

const PORT = Number(process.env.WORDVAULT_PORT || 47821);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VAULT_DIR = path.join(ROOT, 'vault');
const LOG = path.join(db.DATA_DIR, 'server.log');
const HAS_FORGE = fs.existsSync(path.join(ROOT, '..', 'dsa-forge', 'service.cmd'));
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

// ---------- updates (from the public GitHub repo) ----------
const REPO = 'ksvnrsurya-source/wordvault';
const INSTALL_URL = `https://raw.githubusercontent.com/${REPO}/main/install.ps1`;
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkUpdate() {
  const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/package.json`, { signal: AbortSignal.timeout(10e3), headers: { 'cache-control': 'no-cache' } });
  if (!r.ok) throw new Error(`Could not reach GitHub (${r.status})`);
  const latest = (await r.json()).version;
  return { current: VERSION, latest, available: newer(latest, VERSION) };
}
function runUpdate() {
  // The installer stops this app, replaces the files (your words stay), and starts it again.
  spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `$env:WORDVAULT_UPDATE='1'; irm ${INSTALL_URL} | iex`],
    { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  return { ok: true };
}

db.openDb();
const log = (...a) => { try { fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${a.join(' ')}\n`); } catch {} };

// ---------- enrichment queue (offline-first, rate-limit aware) ----------
let queueBusy = false, backoffUntil = 0;
async function runQueue() {
  if (queueBusy || Date.now() < backoffUntil || !db.getSettings().gemini_api_key) return;
  queueBusy = true;
  try {
    for (const w of db.pendingEnrichment(10)) {
      try {
        db.enrichWord(w.id, await enrich(w.word, w.first_sentence || '', db.listMedia('word', w.id).map(m => m.id)));
        await new Promise(r => setTimeout(r, 4000)); // stay well under free-tier RPM
      } catch (e) {
        db.markEnrichError(w.id, e.message);
        if (e.status === 429 || e.status >= 500 || e.name === 'TimeoutError' || e.cause) { backoffUntil = Date.now() + 90e3; break; }
        if (e.status === 401 || e.status === 403 || e.status === 400) break;
      }
    }
  } finally { queueBusy = false; }
}
setInterval(runQueue, 60e3);
setTimeout(runQueue, 3000);

// ---------- helpers ----------
const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};
const readBody = req => new Promise((ok, bad) => {
  // collect raw bytes and decode once (decoding per chunk can split multi-byte characters like Tamil)
  const chunks = []; let n = 0;
  req.on('data', c => { chunks.push(c); n += c.length; if (n > 25e6) req.destroy(); });
  req.on('end', () => { try { const s = Buffer.concat(chunks).toString('utf8'); ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } });
});
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const publicSettings = s => ({ ...s, gemini_api_key: s.gemini_api_key ? '••••' + s.gemini_api_key.slice(-4) : '', has_key: !!s.gemini_api_key,
  has_claude: HAS_CLAUDE, has_forge: HAS_FORGE, version: VERSION });

function ps(script) {
  return new Promise((ok, bad) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('close', code => code === 0 ? ok(out.trim()) : bad(new Error(err.trim() || out.trim() || `exit ${code}`)));
  });
}
const psq = s => `'${String(s).replace(/'/g, "''")}'`;

async function applySchedule(times) {
  const script = path.join(ROOT, 'scripts', 'digest.ps1');
  const valid = times.map(t => t.trim()).filter(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
  let cmd = `Get-ScheduledTask -TaskName 'WordVault Digest*' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false;`;
  for (const t of valid) {
    const period = Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM';
    const name = `WordVault Digest ${t.replace(':', '')} ${period}`;
    cmd += `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${psq(`--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${script}" -Period ${period}`)};` +
      `$tr = New-ScheduledTaskTrigger -Daily -At ${psq(t)};` +
      `$st = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 20);` +
      `Register-ScheduledTask -TaskName ${psq(name)} -Action $a -Trigger $tr -Settings $st -Description 'WordVault: Claude Code word digest emailed via Gmail' -Force | Out-Null;`;
  }
  await ps(cmd);
  return valid;
}

// Morning Word Story: one task, daily 20:00 (+ at logon when allowed). Missed runs start when the PC is next on.
async function applyStorySchedule(on) {
  let cmd = `Get-ScheduledTask -TaskName 'WordVault Story' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false;`;
  if (!on) { await ps(cmd); return { on: false }; }
  const script = path.join(ROOT, 'scripts', 'story.mjs');
  cmd += `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${psq(`--headless "${process.execPath}" --no-warnings "${script}"`)};` +
    `$st = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5);` +
    `$t1 = New-ScheduledTaskTrigger -Daily -At '20:00';` +
    `$t2 = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\\$env:USERNAME"; $t2.Delay = 'PT2M';` +
    `$d = 'WordVault: queue the morning word story on ntfy';` +
    `try { Register-ScheduledTask -TaskName 'WordVault Story' -Action $a -Trigger @($t1,$t2) -Settings $st -Description $d -Force -ErrorAction Stop | Out-Null; 'logon' }` +
    `catch { Register-ScheduledTask -TaskName 'WordVault Story' -Action $a -Trigger $t1 -Settings $st -Description $d -Force | Out-Null; 'daily' }`;
  const r = await ps(cmd);
  return { on: true, triggers: /logon/.test(r) ? ['20:00', 'logon'] : ['20:00'] };
}

async function setStartup(on) {
  const lnk = `[Environment]::GetFolderPath('Startup') + '\\WordVault.lnk'`;
  if (!on) return ps(`$p = ${lnk}; if (Test-Path $p) { Remove-Item $p }`);
  const island = path.join(ROOT, 'island', 'island.ps1');
  return ps(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut((${lnk}));` +
    `$s.TargetPath = 'conhost.exe'; $s.Arguments = ${psq(`--headless powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "${island}"`)};` +
    `$s.WorkingDirectory = ${psq(ROOT)}; $s.Save()`);
}

// ---------- exports ----------
function exportAs(fmt) {
  const words = db.listWords({ limit: 100000, sort: 'az' }).map(w => db.getWord(w.id));
  const csvq = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  if (fmt === 'csv') {
    const rows = [['word', 'lemma', 'pos', 'ipa', 'meaning', 'meaning_in_context', 'simple', 'synonyms', 'example', 'tags', 'mastery', 'sentences', 'sources', 'first_seen']];
    for (const w of words) rows.push([w.word, w.lemma, w.pos, w.ipa, w.meaning, w.meaning_in_context, w.simple, w.synonyms.join('; '), w.example, w.tags.join('; '), w.mastery,
      w.contexts.map(c => c.sentence).filter(Boolean).join(' | '), [...new Set(w.contexts.map(c => c.source_title).filter(Boolean))].join(' | '), w.created_at]);
    return ['﻿' + rows.map(r => r.map(csvq).join(',')).join('\r\n'), 'text/csv; charset=utf-8', 'wordvault.csv'];
  }
  if (fmt === 'anki') {
    const esc = s => String(s ?? '').replace(/[\t\r\n]+/g, ' ');
    const lines = ['#separator:tab', '#html:true', '#tags column:3'];
    for (const w of words) {
      const sent = w.contexts.find(c => c.sentence)?.sentence || w.example;
      const front = `<b>${esc(w.word)}</b>${sent ? `<br><i>${esc(sent)}</i>` : ''}`;
      const back = `${esc(w.pos)} ${esc(w.ipa)}<br>${esc(w.meaning)}${w.meaning_in_context ? `<br><small>In context: ${esc(w.meaning_in_context)}</small>` : ''}`;
      lines.push([front, back, ['wordvault', ...w.tags].map(t => t.replace(/\s+/g, '_')).join(' ')].join('\t'));
    }
    return [lines.join('\n'), 'text/tab-separated-values; charset=utf-8', 'wordvault-anki.txt'];
  }
  if (fmt === 'md') {
    let md = `# WordVault — ${words.length} words\n\n`;
    for (const w of words) {
      md += `## ${w.word}${w.ipa ? ` ${w.ipa}` : ''}${w.pos ? ` · *${w.pos}*` : ''}\n\n${w.meaning}\n\n`;
      for (const c of w.contexts.filter(c => c.sentence)) md += `> ${c.sentence}${c.source_title ? ` — *${c.source_title}*` : ''}\n\n`;
    }
    return [md, 'text/markdown; charset=utf-8', 'wordvault.md'];
  }
  return [JSON.stringify(db.exportAll(), null, 2), 'application/json; charset=utf-8', 'wordvault-backup.json'];
}

// ---------- router ----------
const routes = [
  ['GET', /^\/api\/health$/, () => ({ ok: true, app: 'wordvault' })],
  ['GET', /^\/api\/brief$/, () => {
    const s = db.getStats(); const st = db.getSettings(); const ps = db.problemStats();
    const next = db.listNotes({ status: 'open', limit: 3 }).map(n => ({ id: n.id, text: n.text, when: n.remind_at ? db.fmtWhen(n.remind_at) : '' }));
    return { total: s.total, due: s.due, pending: s.pending, today: s.today, notes_open: s.notes_open, next_notes: next,
      problems_due: ps.due, solves_today: ps.solves_today, problem_streak: ps.streak,
      island_mode: st.island_mode, hotkey: st.hotkey, note_hotkey: st.note_hotkey, voice_hotkey: st.voice_hotkey, problem_hotkey: st.problem_hotkey,
      calendar_default: st.calendar_default, grab_selection: st.grab_selection, has_key: !!st.gemini_api_key };
  }],
  // ----- notes / reminders
  ['GET', /^\/api\/notes$/, (q) => db.listNotes({ status: q.get('status') || 'open' }).map(n => ({ ...n, when: n.remind_at ? db.fmtWhen(n.remind_at) : '' }))],
  ['POST', /^\/api\/notes\/parse$/, (q, b) => db.parseWhen(b.text)],
  ['GET', /^\/api\/notes\/due$/, () => db.dueNotes()],
  ['POST', /^\/api\/notes$/, (q, b) => {
    // remind: 'auto' (parse from text, default) | 'none' | ISO timestamp | '+60' (minutes from now)
    let remind_at = null; const r = b.remind ?? 'auto';
    if (r === 'auto') remind_at = db.parseWhen(b.text).remind_at;
    else if (/^\+\d+$/.test(r)) remind_at = new Date(Date.now() + Number(r.slice(1)) * 60e3).toISOString();
    else if (r && r !== 'none') remind_at = new Date(r).toISOString();
    let n = db.addNote({ text: b.text, remind_at, media: mediaIds(b.media) });
    const wantCal = b.calendar === undefined ? db.getSettings().calendar_default === '1' : !!b.calendar;
    if (wantCal && n.remind_at) n = calendarSync(n.id);
    return { ...n, when: n.remind_at ? db.fmtWhen(n.remind_at) : '' };
  }],
  ['POST', /^\/api\/notes\/(\d+)\/calendar$/, (q, b, [id]) => calendarSync(id) || { error: 'note has no reminder time' }],
  ['POST', /^\/api\/notes\/(\d+)\/media$/, (q, b, [id]) => { db.linkMedia(mediaIds(b.media), 'note', id); return db.getNote(id); }],
  ['PUT', /^\/api\/notes\/(\d+)$/, (q, b, [id]) => db.updateNote(id, b)],
  ['POST', /^\/api\/notes\/(\d+)\/snooze$/, (q, b, [id]) => db.updateNote(id, { remind_at: new Date(Date.now() + (Number(b.minutes) || 10) * 60e3).toISOString() })],
  ['DELETE', /^\/api\/notes\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteNote(id) })],
  // ----- problems (solve tracker)
  ['GET', /^\/api\/problems$/, (q) => db.listProblems({ q: q.get('q') || '', platform: q.get('platform') || '', due: q.get('due') === '1',
    doubts: q.get('doubts') === '1', sort: q.get('sort') || 'recent' })],
  ['GET', /^\/api\/problems\/stats$/, () => db.problemStats()],
  ['GET', /^\/api\/problems\/heatmap$/, (q) => db.problemHeatmap(Number(q.get('days')) || 371)],
  ['GET', /^\/api\/problems\/match$/, (q) => db.matchProblems(q.get('title') || '')],
  ['POST', /^\/api\/problems\/extract$/, async (q, b) => {
    const r = await extractProblem(mediaIds(b.media), String(b.hint || ''));
    if (!db.PLATFORMS.includes(r.platform)) r.platform = db.detectPlatform(b.hint) || 'other';
    return { ...r, matches: db.matchProblems(r.title) };
  }],
  ['GET', /^\/api\/problems\/(\d+)$/, (q, b, [id]) => db.getProblem(id) || { error: 'not found' }],
  ['PUT', /^\/api\/problems\/(\d+)$/, (q, b, [id]) => db.updateProblem(id, b)],
  ['DELETE', /^\/api\/problems\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteProblem(id) })],
  ['POST', /^\/api\/problems\/(\d+)\/doubts$/, (q, b, [id]) => db.addDoubt(id, b.text)],
  ['POST', /^\/api\/attempts$/, (q, b) => db.logAttempt({ ...b, media: mediaIds(b.media) })],
  ['PUT', /^\/api\/attempts\/(\d+)$/, (q, b, [id]) => db.updateAttempt(id, { ...b, media: mediaIds(b.media) })],
  ['DELETE', /^\/api\/attempts\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteAttempt(id) })],
  ['GET', /^\/api\/doubts$/, (q) => db.listDoubts({ open: q.get('open') !== '0' })],
  ['PUT', /^\/api\/doubts\/(\d+)$/, (q, b, [id]) => db.updateDoubt(id, b)],
  ['DELETE', /^\/api\/doubts\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteDoubt(id) })],
  ['POST', /^\/api\/doubts\/(\d+)\/explain$/, async (q, b, [id]) => {
    const x = db.listDoubts({ open: false, limit: 100000 }).find(d => d.id === Number(id));
    if (!x) return { error: 'not found' };
    const p = db.getProblem(x.problem_id);
    const shots = (p.attempts.find(a => a.id === x.attempt_id) || p.attempts.at(-1))?.media.map(m => m.id) || [];
    const explanation = await explainDoubt({ title: p.title, platform: p.platform, doubt: x.text, media: shots });
    return db.updateDoubt(id, { explanation });
  }],
  ['GET', /^\/api\/stats$/, () => db.getStats()],
  ['GET', /^\/api\/words$/, (q) => db.listWords(Object.fromEntries(q))],
  ['GET', /^\/api\/words\/(\d+)$/, (q, b, [id]) => db.getWord(id) || { error: 'not found' }],
  ['POST', /^\/api\/words$/, async (q, b) => { const r = db.addWord({ ...b, media: mediaIds(b.media) }); if (!r.enriched) setTimeout(runQueue, 100); return r; }],
  ['POST', /^\/api\/words\/(\d+)\/media$/, (q, b, [id]) => { db.linkMedia(mediaIds(b.media), 'word', id); return db.getWord(id); }],
  ['DELETE', /^\/api\/media\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteMedia(id) })],
  // image -> the word the user probably wants (text in a screenshot, or the object in a photo)
  ['POST', /^\/api\/vision$/, (q, b) => vision(mediaIds(b.media))],
  // voice capture: one spoken command -> saves a word / note, or answers a question
  ['POST', /^\/api\/voice$/, async (q, b) => {
    const r = await voiceCommand(String(b.audio || ''));
    if (r.intent === 'word' && r.term) {
      let e = null; try { e = await enrich(r.term, ''); } catch {}
      const w = db.addWord({ word: r.term, source: 'Voice capture', enrichment: e });
      if (!w.enriched) setTimeout(runQueue, 100);
      return { heard: r.heard, kind: 'word', id: w.id, word: w.word, meaning: w.meaning, merged: w.merged };
    }
    if (r.intent === 'note' && r.note_text) {
      let n = db.addNote({ text: r.note_text, remind_at: db.parseWhen(r.note_text).remind_at });
      if (n.remind_at && db.getSettings().calendar_default === '1') n = calendarSync(n.id);
      return { heard: r.heard, kind: 'note', id: n.id, text: n.text, when: n.remind_at ? db.fmtWhen(n.remind_at) : '', calendar: n.calendar_status };
    }
    if (r.intent === 'question' && r.answer) return { heard: r.heard, kind: 'question', answer: r.answer, speak: r.speak || r.answer, lang: (r.answer_language || 'en').toLowerCase() };
    return { heard: r.heard, kind: 'none' };
  }],
  ['PUT', /^\/api\/words\/(\d+)$/, (q, b, [id]) => db.updateWord(id, b)],
  ['DELETE', /^\/api\/words\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteWord(id) })],
  ['DELETE', /^\/api\/contexts\/(\d+)$/, (q, b, [id]) => ({ ok: db.deleteContext(id) })],
  ['POST', /^\/api\/words\/(\d+)\/regenerate$/, async (q, b, [id]) => {
    const w = db.getWord(id); if (!w) return { error: 'not found' };
    const e = await enrich(w.word, w.contexts.find(c => c.sentence)?.sentence || '', w.media.map(m => m.id));
    return db.enrichWord(w.id, e);
  }],
  ['POST', /^\/api\/words\/(\d+)\/review$/, (q, b, [id]) => db.reviewWord(id, b.grade)],
  // Preview for the island: meaning before saving + duplicate info
  ['POST', /^\/api\/preview$/, async (q, b) => {
    const word = String(b.word || '').trim();
    let existing = db.findByLemma(word);
    let enrichment = null, error = '';
    try { enrichment = await enrich(word, b.sentence || '', mediaIds(b.media)); existing = existing || db.findByLemma(enrichment.lemma); }
    catch (e) { error = e.message; }
    return { enrichment, error, existing: existing ? { id: existing.id, word: existing.word, count: existing.context_count } : null };
  }],
  // Pictures from the web for a word (Wikimedia Commons / Openverse), cached locally
  ['GET', /^\/api\/images$/, async q => ({ images: await searchImages(q.get('q') || '', Math.min(6, Number(q.get('n')) || 4), { word: q.get('word') || '', meaning: q.get('meaning') || '' }) })],
  ['GET', /^\/api\/words\/(\d+)\/images$/, async (q, b, [id]) => {
    const w = db.getWord(id); if (!w) return { images: [] };
    let iq = w.image_query;
    if (iq == null) {
      try { iq = await imageQuery(w.word, w.meaning); db.setImageQuery(w.id, iq); }
      catch { return { images: [] }; }   // no key / Gemini down: better no pictures than random ones
    }
    return { query: iq, images: await searchImages(iq, Math.min(6, Number(q.get('n')) || 4), { word: w.lemma || w.word, meaning: w.meaning }) };
  }],
  // ----- Ask the AI (typed or spoken) + speech
  ['POST', /^\/api\/ask$/, (q, b) => ask({ question: String(b.question || ''), audioB64: String(b.audio || ''), word: String(b.word || ''),
    sentence: String(b.sentence || ''), enrichment: b.enrichment || null, history: Array.isArray(b.history) ? b.history : [], media: mediaIds(b.media) })],
  ['POST', /^\/api\/speak$/, async (q, b) => {
    const text = String(b.text || '').trim().slice(0, 1200);
    if (!text) return { error: 'nothing to say' };
    const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
    fs.mkdirSync(TTS_DIR, { recursive: true });
    const file = path.join(TTS_DIR, `${hash}.wav`);
    if (!fs.existsSync(file)) { const { pcm, rate } = await tts(text); fs.writeFileSync(file, wav(pcm, rate)); }
    return { file, url: `/api/audio/${hash}.wav` };
  }],
  ['GET', /^\/api\/digests$/, () => db.listDigests()],
  ['POST', /^\/api\/digests$/, (q, b) => db.saveDigest(b.period, b.content_md)],
  ['GET', /^\/api\/settings$/, () => publicSettings(db.getSettings())],
  ['POST', /^\/api\/settings$/, async (q, b) => {
    const allowed = ['gemini_api_key', 'gemini_model', 'language', 'hotkey', 'note_hotkey', 'voice_hotkey', 'problem_hotkey', 'grab_selection', 'calendar_default',
      'island_mode', 'theme', 'digest_email', 'digest_times', 'launch_at_startup', 'ntfy_server', 'ntfy_topic', 'story_time'];
    const upd = Object.fromEntries(Object.entries(b).filter(([k]) => allowed.includes(k)));
    if ('gemini_api_key' in upd && /^•/.test(upd.gemini_api_key)) delete upd.gemini_api_key;
    if ('launch_at_startup' in upd) await setStartup(upd.launch_at_startup === '1' || upd.launch_at_startup === true);
    const s = db.setSettings(upd);
    if (upd.gemini_api_key) setTimeout(runQueue, 100);
    return publicSettings(s);
  }],
  ['GET', /^\/api\/update$/, () => checkUpdate()],
  ['POST', /^\/api\/update$/, () => runUpdate()],
  ['POST', /^\/api\/gemini\/test$/, async (q, b) => {
    const key = b.key && !/^•/.test(b.key) ? b.key : db.getSettings().gemini_api_key;
    const models = await listModels(key);
    return { ok: true, models, suggested: pickDefaultModel(models) };
  }],
  ['POST', /^\/api\/schedule$/, async (q, b) => {
    const times = String(b.times ?? db.getSettings().digest_times).split(',');
    const applied = await applySchedule(times);
    db.setSettings({ digest_times: applied.join(',') });
    return { ok: true, applied };
  }],
  ['GET', /^\/api\/schedule$/, async () => {
    const out = await ps(`Get-ScheduledTask -TaskName 'WordVault Digest*' -ErrorAction SilentlyContinue | ForEach-Object { $i = $_ | Get-ScheduledTaskInfo; [pscustomobject]@{ name=$_.TaskName; state=[string]$_.State; next=if($i.NextRunTime){$i.NextRunTime.ToString('o')}else{''}; last=if($i.LastRunTime -and $i.LastRunTime.Year -gt 2000){$i.LastRunTime.ToString('o')}else{''}; result=$i.LastTaskResult } } | ConvertTo-Json -Compress`);
    return out ? [].concat(JSON.parse(out)) : [];
  }],
  ['POST', /^\/api\/digest\/run$/, async () => {
    const script = path.join(ROOT, 'scripts', 'digest.ps1');
    const h = new Date().getHours();
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Period', h < 12 ? 'AM' : 'PM'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return { ok: true, started: true };
  }],
  // ----- Morning Word Story (ntfy push)
  ['POST', /^\/api\/story\/schedule$/, async (q, b) => {
    const on = b.on === true || b.on === '1';
    db.setSettings({ story_enabled: on ? '1' : '0' });
    const r = await applyStorySchedule(on);
    if (on) r.queued = await story.runDue().catch(e => [{ error: e.message }]);   // queue the next 7 AM story right away
    return r;
  }],
  ['POST', /^\/api\/story\/test$/, () => story.makeStory({ test: true })],
  ['POST', /^\/api\/import$/, (q, b) => db.importAll(b)],
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  // Only accept local same-origin browser requests (blocks other websites from poking the API)
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return send(res, 403, { error: 'forbidden origin' });
  try {
    // pasted images: raw upload + serving
    if (url.pathname === '/api/media' && req.method === 'POST') {
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
      if (!/^image\/(png|jpeg|gif|webp|bmp)$/.test(mime)) return send(res, 415, { error: 'only images are supported' });
      const chunks = []; let n = 0;
      for await (const c of req) { chunks.push(c); n += c.length; if (n > 15e6) return send(res, 413, { error: 'image too large (max 15 MB)' }); }
      return send(res, 200, db.addMedia(Buffer.concat(chunks), mime));
    }
    // Ctrl+Shift+Space fallback: screenshot -> the sentence the selected word came from (screenshot is not stored)
    if (url.pathname === '/api/find-sentence' && req.method === 'POST') {
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
      if (mime !== 'image/png') return send(res, 415, { error: 'png only' });
      const chunks = []; let n = 0;
      for await (const c of req) { chunks.push(c); n += c.length; if (n > 15e6) return send(res, 413, { error: 'image too large (max 15 MB)' }); }
      return send(res, 200, await findSentence(Buffer.concat(chunks), url.searchParams.get('word') || ''));
    }
    const mm = url.pathname.match(/^\/api\/media\/(\d+)$/);
    if (mm && req.method === 'GET') {
      const m = db.getMedia(mm[1]);
      if (!m || !fs.existsSync(db.mediaPath(m))) return send(res, 404, { error: 'no image' });
      res.writeHead(200, { 'content-type': m.mime, 'cache-control': 'max-age=86400' });
      return res.end(fs.readFileSync(db.mediaPath(m)));
    }
    const wm = url.pathname.match(/^\/api\/webimg\/([^/]+)$/);
    if (wm && req.method === 'GET') {
      const f = webImgFile(wm[1]);
      if (!f) return send(res, 404, { error: 'no image' });
      const ext = path.extname(f).slice(1);
      res.writeHead(200, { 'content-type': `image/${ext === 'jpg' ? 'jpeg' : ext}`, 'cache-control': 'max-age=604800' });
      return res.end(fs.readFileSync(f));
    }
    const am = url.pathname.match(/^\/api\/audio\/([0-9a-f]{16})\.wav$/);
    if (am) {
      const f = path.join(TTS_DIR, `${am[1]}.wav`);
      if (!fs.existsSync(f)) return send(res, 404, { error: 'no audio' });
      return send(res, 200, fs.readFileSync(f), 'audio/wav');
    }
    if (url.pathname.startsWith('/api/export/')) {
      const [body, type, name] = exportAs(url.pathname.split('/').pop());
      res.writeHead(200, { 'content-type': type, 'content-disposition': `attachment; filename="${name}"` });
      return res.end(body);
    }
    if (url.pathname.startsWith('/api/')) {
      for (const [m, re, fn] of routes) {
        const match = url.pathname.match(re);
        if (match && m === req.method) {
          const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
          return send(res, 200, await fn(url.searchParams, body, match.slice(1)));
        }
      }
      return send(res, 404, { error: 'no such route' });
    }
    // static vault UI
    let p = path.normalize(path.join(VAULT_DIR, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!p.startsWith(VAULT_DIR) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(VAULT_DIR, 'index.html');
    send(res, 200, fs.readFileSync(p), MIME[path.extname(p)] || 'application/octet-stream');
  } catch (e) {
    log('ERR', req.method, url.pathname, e.stack || e.message);
    send(res, e.status && e.status < 600 ? (e.status >= 400 ? e.status : 500) : 500, { error: e.message });
  }
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.error('WordVault service already running on port', PORT); process.exit(0); }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => { log('listening on', PORT); console.log(`WordVault service on http://127.0.0.1:${PORT}`); });
