// Shared SQLite data layer (used by the HTTP service and the MCP server).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DATA_DIR = process.env.WORDVAULT_DIR ||
  path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'WordVault');
export const DB_PATH = path.join(DATA_DIR, 'vault.db');

const DEFAULT_SETTINGS = {
  gemini_api_key: '',
  gemini_model: 'auto',
  language: 'English',
  hotkey: 'Ctrl+Shift+Space',
  note_hotkey: 'Ctrl+Alt+N',
  voice_hotkey: 'Ctrl+Shift+Alt+Space',
  problem_hotkey: 'Ctrl+Alt+P',
  grab_selection: '1',
  calendar_default: '1',
  island_mode: 'always',          // always | autohide
  theme: 'system',                // system | light | dark
  digest_email: '',
  digest_times: '09:00,21:00',
  launch_at_startup: '0',
  // Morning Word Story push (ntfy)
  ntfy_server: 'https://ntfy.sh',
  ntfy_topic: '',
  story_enabled: '0',
  story_time: '07:00',
  story_sent: '{}',               // {"YYYY-MM-DD": "queued"|"sent"} for recent delivery dates
  story_recent: '[]',             // [{id, date}] words featured recently
};

let db;

export function openDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word TEXT NOT NULL,
      lemma TEXT NOT NULL COLLATE NOCASE UNIQUE,
      pos TEXT DEFAULT '', ipa TEXT DEFAULT '',
      meaning TEXT DEFAULT '', meaning_in_context TEXT DEFAULT '', simple TEXT DEFAULT '',
      synonyms TEXT DEFAULT '[]', antonyms TEXT DEFAULT '[]', example TEXT DEFAULT '',
      tags TEXT DEFAULT '[]', notes TEXT DEFAULT '',
      mastery TEXT DEFAULT 'new', ease REAL DEFAULT 2.5, interval INTEGER DEFAULT 0, reps INTEGER DEFAULT 0,
      due_at TEXT, last_reviewed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      enriched INTEGER DEFAULT 0, enrich_error TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS contexts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
      sentence TEXT DEFAULT '', source_title TEXT DEFAULT '', captured_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ctx_word ON contexts(word_id);
    CREATE TABLE IF NOT EXISTS digests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL, period TEXT DEFAULT '', content_md TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      remind_at TEXT,
      notified INTEGER DEFAULT 0,
      done INTEGER DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, done_at TEXT
    );
    CREATE TABLE IF NOT EXISTS media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file TEXT NOT NULL, mime TEXT NOT NULL,
      owner_type TEXT, owner_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_media_owner ON media(owner_type, owner_id);
    CREATE TABLE IF NOT EXISTS problems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      slug TEXT NOT NULL COLLATE NOCASE UNIQUE,
      url TEXT DEFAULT '', platform TEXT DEFAULT 'other', difficulty TEXT DEFAULT '',
      tags TEXT DEFAULT '[]', notes TEXT DEFAULT '',
      ease REAL DEFAULT 2.5, interval INTEGER DEFAULT 0, reps INTEGER DEFAULT 0, due_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
      solved_at TEXT NOT NULL,
      result TEXT DEFAULT 'solved', rating TEXT DEFAULT 'okay', minutes INTEGER, note TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_attempt_problem ON attempts(problem_id, solved_at);
    CREATE TABLE IF NOT EXISTS doubts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
      attempt_id INTEGER REFERENCES attempts(id) ON DELETE SET NULL,
      text TEXT NOT NULL, resolved INTEGER DEFAULT 0, explanation TEXT DEFAULT '',
      created_at TEXT NOT NULL, resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_doubt_problem ON doubts(problem_id);
  `);
  const wordCols = db.prepare('PRAGMA table_info(words)').all().map(c => c.name);
  // NULL = not decided yet, '-' = no photo can show this word
  if (!wordCols.includes('image_query')) db.exec('ALTER TABLE words ADD COLUMN image_query TEXT');
  const noteCols = db.prepare('PRAGMA table_info(notes)').all().map(c => c.name);
  if (!noteCols.includes('calendar_status')) db.exec("ALTER TABLE notes ADD COLUMN calendar_status TEXT DEFAULT ''");
  if (!noteCols.includes('calendar_event_id')) db.exec("ALTER TABLE notes ADD COLUMN calendar_event_id TEXT DEFAULT ''");
  if (!noteCols.includes('calendar_error')) db.exec("ALTER TABLE notes ADD COLUMN calendar_error TEXT DEFAULT ''");
  const ins = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
  // v2: model choice became "auto" with fallbacks (old builds pinned a retired/overloaded model)
  if (!db.prepare("SELECT 1 FROM settings WHERE key='migr_model_auto'").get()) {
    db.prepare("UPDATE settings SET value='auto' WHERE key='gemini_model'").run();
    db.prepare("INSERT INTO settings(key,value) VALUES ('migr_model_auto','1')").run();
  }
  return db;
}

const now = () => new Date().toISOString();
const J = (s, d = []) => { try { return JSON.parse(s); } catch { return d; } };

// ---------- settings ----------
export function getSettings() {
  const rows = openDb().prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}
export function setSettings(obj) {
  const st = openDb().prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  for (const [k, v] of Object.entries(obj)) st.run(k, String(v ?? ''));
  return getSettings();
}

// ---------- media (pasted images) ----------
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export function addMedia(buf, mime) {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }[mime] || 'bin';
  const file = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
  const id = Number(openDb().prepare('INSERT INTO media(file, mime, created_at) VALUES (?,?,?)').run(file, mime, now()).lastInsertRowid);
  return { id, url: `/api/media/${id}`, mime };
}
export function getMedia(id) { return openDb().prepare('SELECT * FROM media WHERE id=?').get(Number(id)) || null; }
export function mediaPath(m) { return path.join(MEDIA_DIR, m.file); }
export function linkMedia(ids, owner_type, owner_id) {
  const st = openDb().prepare('UPDATE media SET owner_type=?, owner_id=? WHERE id=?');
  for (const id of ids || []) if (Number(id)) st.run(owner_type, Number(owner_id), Number(id));
}
export function listMedia(owner_type, owner_id) {
  return openDb().prepare('SELECT id, mime FROM media WHERE owner_type=? AND owner_id=? ORDER BY id').all(owner_type, Number(owner_id))
    .map(m => ({ id: m.id, mime: m.mime, url: `/api/media/${m.id}` }));
}
export function deleteMedia(id) {
  const m = getMedia(id); if (!m) return false;
  try { fs.unlinkSync(mediaPath(m)); } catch {}
  return openDb().prepare('DELETE FROM media WHERE id=?').run(Number(id)).changes > 0;
}
function deleteOwnedMedia(owner_type, owner_id) { for (const m of listMedia(owner_type, owner_id)) deleteMedia(m.id); }

// ---------- words ----------
function hydrate(w, withContexts = true) {
  if (!w) return null;
  const out = { ...w, synonyms: J(w.synonyms), antonyms: J(w.antonyms), tags: J(w.tags), media: listMedia('word', w.id) };
  if (withContexts) {
    out.contexts = openDb().prepare('SELECT * FROM contexts WHERE word_id=? ORDER BY captured_at DESC').all(w.id);
  }
  out.context_count = withContexts ? out.contexts.length :
    openDb().prepare('SELECT COUNT(*) c FROM contexts WHERE word_id=?').get(w.id).c;
  return out;
}

export function findByLemma(lemma) {
  if (!lemma) return null;
  return hydrate(openDb().prepare('SELECT * FROM words WHERE lemma = ?').get(lemma.trim().toLowerCase()), false);
}

export function getWord(idOrWord) {
  const d = openDb();
  const row = /^\d+$/.test(String(idOrWord))
    ? d.prepare('SELECT * FROM words WHERE id=?').get(Number(idOrWord))
    : d.prepare('SELECT * FROM words WHERE lemma=? OR lower(word)=?').get(String(idOrWord).toLowerCase(), String(idOrWord).toLowerCase());
  return hydrate(row);
}

export function listWords({ q, tag, mastery, since, until, sort = 'newest', due, limit = 500, offset = 0 } = {}) {
  const where = [], args = [];
  if (q) {
    where.push(`(w.word LIKE ? OR w.lemma LIKE ? OR w.meaning LIKE ? OR w.notes LIKE ? OR EXISTS (SELECT 1 FROM contexts c WHERE c.word_id=w.id AND (c.sentence LIKE ? OR c.source_title LIKE ?)))`);
    const p = `%${q}%`; args.push(p, p, p, p, p, p);
  }
  if (tag) { where.push(`w.tags LIKE ?`); args.push(`%"${tag}"%`); }
  if (mastery) { where.push('w.mastery = ?'); args.push(mastery); }
  if (since) { where.push('w.created_at >= ?'); args.push(since); }
  if (until) { where.push('w.created_at < ?'); args.push(until); }
  if (due) { where.push('w.due_at <= ?'); args.push(now()); }
  const order = {
    newest: 'w.created_at DESC', oldest: 'w.created_at ASC', az: 'w.lemma ASC',
    seen: '(SELECT COUNT(*) FROM contexts c WHERE c.word_id=w.id) DESC, w.created_at DESC', due: 'w.due_at ASC',
  }[sort] || 'w.created_at DESC';
  const sql = `SELECT w.* FROM words w ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`;
  return openDb().prepare(sql).all(...args, Number(limit), Number(offset)).map(w => {
    const h = hydrate(w, false);
    h.latest_context = openDb().prepare('SELECT sentence, source_title, captured_at FROM contexts WHERE word_id=? ORDER BY captured_at DESC LIMIT 1').get(w.id) || null;
    return h;
  });
}

function applyEnrichment(id, e) {
  openDb().prepare(`UPDATE words SET pos=?, ipa=?, meaning=?, meaning_in_context=?, simple=?, synonyms=?, antonyms=?, example=?,
    image_query=?, enriched=1, enrich_error='', updated_at=? WHERE id=?`).run(
    e.pos || '', e.ipa || '', e.meaning || '', e.meaning_in_context || '', e.simple || '',
    JSON.stringify(e.synonyms || []), JSON.stringify(e.antonyms || []), e.example || '', e.image_query || null, now(), id);
}
export function setImageQuery(id, q) {
  openDb().prepare('UPDATE words SET image_query=? WHERE id=?').run(q, Number(id));
}

/** Save a capture. Merges into an existing word if the lemma matches. */
export function addWord({ word, sentence = '', source = '', tags = [], enrichment = null, qa = [], media = [] }) {
  const d = openDb();
  word = String(word || '').trim();
  if (!word) throw new Error('word is required');
  const lemma = (enrichment?.lemma || word).trim().toLowerCase();
  const ts = now();
  let existing = d.prepare('SELECT * FROM words WHERE lemma=?').get(lemma)
    || d.prepare('SELECT * FROM words WHERE lemma=?').get(word.toLowerCase());
  let id, merged = false;
  if (existing) {
    id = existing.id; merged = true;
    const t = new Set([...J(existing.tags), ...tags]);
    d.prepare('UPDATE words SET tags=?, updated_at=? WHERE id=?').run(JSON.stringify([...t]), ts, id);
    if (!existing.enriched && enrichment) applyEnrichment(id, enrichment);
  } else {
    const due = new Date(Date.now() + 20 * 3600e3).toISOString(); // first review ~tomorrow
    id = Number(d.prepare(`INSERT INTO words(word, lemma, tags, created_at, updated_at, due_at) VALUES (?,?,?,?,?,?)`)
      .run(word, lemma, JSON.stringify([...new Set(tags)]), ts, ts, due).lastInsertRowid);
    if (enrichment) applyEnrichment(id, enrichment);
  }
  d.prepare('INSERT INTO contexts(word_id, sentence, source_title, captured_at) VALUES (?,?,?,?)').run(id, sentence.trim(), source.trim(), ts);
  // keep follow-up Q&A from the island (e.g. "Tell me in Tamil") with the word
  const turns = (Array.isArray(qa) ? qa : []).filter(t => t && t.q && t.a);
  if (turns.length) {
    const prev = d.prepare('SELECT notes FROM words WHERE id=?').get(id).notes || '';
    const add = turns.map(t => `Q: ${String(t.q).trim()}\n${String(t.a).trim()}`).join('\n\n');
    d.prepare('UPDATE words SET notes=? WHERE id=?').run(prev ? `${prev}\n\n${add}` : add, id);
  }
  linkMedia(media, 'word', id);
  return { ...getWord(id), merged };
}

/** Called by the enrichment queue; also merges duplicates discovered via lemma. */
export function enrichWord(id, e) {
  const d = openDb();
  const lemma = (e.lemma || '').trim().toLowerCase();
  const other = lemma ? d.prepare('SELECT id FROM words WHERE lemma=? AND id<>?').get(lemma, id) : null;
  if (other) {
    d.prepare('UPDATE contexts SET word_id=? WHERE word_id=?').run(other.id, id);
    d.prepare("UPDATE media SET owner_id=? WHERE owner_type='word' AND owner_id=?").run(other.id, id);
    d.prepare('DELETE FROM words WHERE id=?').run(id);
    const o = d.prepare('SELECT enriched FROM words WHERE id=?').get(other.id);
    if (!o.enriched) applyEnrichment(other.id, e);
    return getWord(other.id);
  }
  if (lemma) d.prepare('UPDATE words SET lemma=? WHERE id=?').run(lemma, id);
  applyEnrichment(id, e);
  return getWord(id);
}

export function markEnrichError(id, msg) {
  openDb().prepare('UPDATE words SET enrich_error=? WHERE id=?').run(String(msg).slice(0, 300), id);
}

export function pendingEnrichment(limit = 10) {
  return openDb().prepare(`SELECT w.*, (SELECT sentence FROM contexts c WHERE c.word_id=w.id ORDER BY captured_at LIMIT 1) AS first_sentence
    FROM words w WHERE enriched=0 ORDER BY created_at LIMIT ?`).all(limit);
}

const EDITABLE = ['word', 'pos', 'ipa', 'meaning', 'meaning_in_context', 'simple', 'synonyms', 'antonyms', 'example', 'tags', 'notes', 'mastery'];
export function updateWord(id, fields) {
  const sets = [], args = [];
  for (const k of EDITABLE) if (k in fields) {
    sets.push(`${k}=?`);
    args.push(Array.isArray(fields[k]) ? JSON.stringify(fields[k]) : String(fields[k] ?? ''));
  }
  if (!sets.length) return getWord(id);
  openDb().prepare(`UPDATE words SET ${sets.join(', ')}, updated_at=? WHERE id=?`).run(...args, now(), Number(id));
  return getWord(id);
}

export function resetEnrichment(id) {
  openDb().prepare(`UPDATE words SET enriched=0, enrich_error='' WHERE id=?`).run(Number(id));
}

export function deleteWord(id) {
  deleteOwnedMedia('word', id);
  return openDb().prepare('DELETE FROM words WHERE id=?').run(Number(id)).changes > 0;
}
export function deleteContext(id) {
  return openDb().prepare('DELETE FROM contexts WHERE id=?').run(Number(id)).changes > 0;
}

// ---------- spaced repetition (SM-2) ----------
const GRADES = { again: 0, hard: 3, good: 4, easy: 5 };
/** One SM-2 step. q: 0-5. Returns the new { ease, interval, reps }. */
export function sm2({ ease = 2.5, interval = 0, reps = 0 }, q) {
  if (q < 3) { reps = 0; interval = 0; }
  else {
    reps += 1;
    interval = reps === 1 ? 1 : reps === 2 ? 3 : Math.round(interval * ease);
    if (q === 5) interval = Math.round(interval * 1.3);
  }
  ease = Math.max(1.3, ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
  return { ease, interval, reps };
}
export function reviewWord(id, grade) {
  const w = openDb().prepare('SELECT * FROM words WHERE id=?').get(Number(id));
  if (!w) throw new Error('not found');
  const q = GRADES[grade] ?? 4;
  const { ease, interval, reps } = sm2(w, q);
  const due = q < 3 ? new Date(Date.now() + 10 * 60e3) : new Date(Date.now() + interval * 86400e3);
  const mastery = interval >= 21 ? 'known' : reps >= 1 ? 'learning' : 'new';
  openDb().prepare('UPDATE words SET ease=?, interval=?, reps=?, due_at=?, last_reviewed_at=?, mastery=?, updated_at=? WHERE id=?')
    .run(ease, interval, reps, due.toISOString(), now(), mastery, now(), Number(id));
  return getWord(id);
}

// ---------- stats ----------
export function getStats() {
  const d = openDb();
  const n = now();
  const startOf = (days) => { const t = new Date(); t.setHours(0, 0, 0, 0); t.setDate(t.getDate() - days); return t.toISOString(); };
  const total = d.prepare('SELECT COUNT(*) c FROM words').get().c;
  const today = d.prepare('SELECT COUNT(*) c FROM words WHERE created_at >= ?').get(startOf(0)).c;
  const week = d.prepare('SELECT COUNT(*) c FROM words WHERE created_at >= ?').get(startOf(6)).c;
  const due = d.prepare('SELECT COUNT(*) c FROM words WHERE due_at <= ?').get(n).c;
  const pending = d.prepare('SELECT COUNT(*) c FROM words WHERE enriched=0').get().c;
  const mastery = Object.fromEntries(d.prepare('SELECT mastery, COUNT(*) c FROM words GROUP BY mastery').all().map(r => [r.mastery, r.c]));
  const sources = d.prepare(`SELECT source_title AS source, COUNT(*) c FROM contexts WHERE source_title<>'' GROUP BY source_title ORDER BY c DESC LIMIT 8`).all();
  // streak: consecutive local days (ending today or yesterday) with at least one capture
  const days = new Set(d.prepare('SELECT captured_at FROM contexts').all().map(r => new Date(r.captured_at).toLocaleDateString('en-CA')));
  let streak = 0; const cur = new Date();
  if (!days.has(cur.toLocaleDateString('en-CA'))) cur.setDate(cur.getDate() - 1);
  while (days.has(cur.toLocaleDateString('en-CA'))) { streak++; cur.setDate(cur.getDate() - 1); }
  const notes_open = d.prepare('SELECT COUNT(*) c FROM notes WHERE done=0').get().c;
  return { total, today, week, due, pending, streak, mastery, sources, notes_open };
}

// ---------- digests ----------
export function listDigests(limit = 50) {
  return openDb().prepare('SELECT * FROM digests ORDER BY created_at DESC LIMIT ?').all(limit);
}
export function saveDigest(period, content_md) {
  const ts = now();
  const id = openDb().prepare('INSERT INTO digests(created_at, period, content_md) VALUES (?,?,?)').run(ts, period || '', content_md).lastInsertRowid;
  return { id: Number(id), created_at: ts, period };
}
export function lastDigestAt() {
  // Word stories are not email digests: they must not move the "new since last digest" window.
  return openDb().prepare("SELECT created_at FROM digests WHERE period <> 'STORY' ORDER BY created_at DESC LIMIT 1").get()?.created_at || null;
}

// ---------- notes / quick reminders ----------
export function listNotes({ status = 'open', limit = 200 } = {}) {
  const where = status === 'open' ? 'WHERE done=0' : status === 'done' ? 'WHERE done=1' : '';
  const order = status === 'done' ? 'done_at DESC' : `CASE WHEN remind_at IS NULL THEN 1 ELSE 0 END, remind_at ASC, created_at DESC`;
  return openDb().prepare(`SELECT * FROM notes ${where} ORDER BY ${order} LIMIT ?`).all(Number(limit)).map(n => ({ ...n, media: listMedia('note', n.id) }));
}
export function getNote(id) {
  const n = openDb().prepare('SELECT * FROM notes WHERE id=?').get(Number(id));
  return n ? { ...n, media: listMedia('note', n.id) } : null;
}
export function addNote({ text, remind_at = null, media = [] }) {
  text = String(text || '').trim();
  if (!text && !(media || []).length) throw new Error('text is required');
  if (!text) text = 'Image note';
  const ts = now();
  const id = openDb().prepare('INSERT INTO notes(text, remind_at, created_at, updated_at) VALUES (?,?,?,?)').run(text, remind_at || null, ts, ts).lastInsertRowid;
  linkMedia(media, 'note', id);
  return getNote(id);
}
export function setNoteCalendar(id, { status, event_id, error }) {
  const n = getNote(id); if (!n) return null;
  openDb().prepare('UPDATE notes SET calendar_status=?, calendar_event_id=?, calendar_error=? WHERE id=?')
    .run(status ?? n.calendar_status, event_id ?? n.calendar_event_id, String(error ?? '').slice(0, 300), Number(id));
  return getNote(id);
}
export function updateNote(id, f) {
  const n = getNote(id); if (!n) throw new Error('not found');
  const text = 'text' in f ? String(f.text).trim() : n.text;
  const remind_at = 'remind_at' in f ? (f.remind_at || null) : n.remind_at;
  const done = 'done' in f ? (f.done ? 1 : 0) : n.done;
  const notified = 'remind_at' in f && f.remind_at !== n.remind_at ? 0 : ('notified' in f ? (f.notified ? 1 : 0) : n.notified);
  const done_at = done && !n.done ? now() : done ? n.done_at : null;
  openDb().prepare('UPDATE notes SET text=?, remind_at=?, done=?, notified=?, done_at=?, updated_at=? WHERE id=?')
    .run(text, remind_at, done, notified, done_at, now(), Number(id));
  return getNote(id);
}
export function deleteNote(id) { deleteOwnedMedia('note', id); return openDb().prepare('DELETE FROM notes WHERE id=?').run(Number(id)).changes > 0; }
export function dueNotes() {
  return openDb().prepare('SELECT * FROM notes WHERE done=0 AND notified=0 AND remind_at IS NOT NULL AND remind_at <= ? ORDER BY remind_at').all(now());
}

/** Natural-language reminder time ("tomorrow", "tonight", "in 2 hours", "at 5pm", "friday morning"). Local time. */
export function parseWhen(text, base = new Date()) {
  const t = ' ' + String(text || '').toLowerCase() + ' ';
  const d = new Date(base); d.setSeconds(0, 0);
  let found = false, dayShift = null, hour = null, minute = 0;
  const rel = t.match(/\bin\s+(an?|\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?|days?|weeks?)\b/);
  if (rel) {
    const n = /^an?$/.test(rel[1]) ? 1 : parseFloat(rel[1]);
    const unit = rel[2][0] === 'm' ? 60e3 : rel[2][0] === 'h' ? 3600e3 : rel[2][0] === 'd' ? 864e5 : 7 * 864e5;
    const r = new Date(base.getTime() + n * unit); r.setSeconds(0, 0);
    return { remind_at: r.toISOString(), label: fmtWhen(r, base) };
  }
  if (/\bday after tomorrow\b/.test(t)) { dayShift = 2; found = true; }
  else if (/\btomorrow\b|\btmrw\b|\btmr\b/.test(t)) { dayShift = 1; found = true; }
  else if (/\btonight\b/.test(t)) { dayShift = 0; hour = 20; found = true; }
  else if (/\btoday\b|\bthis (morning|afternoon|evening)\b/.test(t)) { dayShift = 0; found = true; }
  else if (/\bnext week\b/.test(t)) { dayShift = 7; found = true; }
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const wd = t.match(/\b(?:on\s+|next\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|sday|nesday|rsday|urday)?\b/);
  if (dayShift === null && wd) {
    const idx = days.findIndex(x => x.startsWith(wd[1].slice(0, 3)));
    let diff = (idx - base.getDay() + 7) % 7; if (diff === 0) diff = 7;
    dayShift = diff; found = true;
  }
  if (/\bmorning\b/.test(t)) hour = 9;
  else if (/\b(noon|lunch)\b/.test(t)) hour = 12;
  else if (/\bafternoon\b/.test(t)) hour = 15;
  else if (/\bevening\b/.test(t)) hour = 18;
  else if (/\bnight\b/.test(t) && hour === null) hour = 21;
  const at = t.match(/\b(?:at|@|by)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\b/) || t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/) || t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (at) {
    let h = parseInt(at[1], 10); minute = at[2] ? parseInt(at[2], 10) : 0;
    const ap = (at[3] || '').replace(/\./g, '');
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (!ap && h >= 1 && h <= 6) h += 12; // "at 5" → 5 PM
    if (h <= 23 && minute <= 59) { hour = h; found = true; }
  }
  if (!found) return { remind_at: null, label: '' };
  if (hour === null) hour = 9;
  d.setHours(hour, minute, 0, 0);
  if (dayShift !== null) d.setDate(base.getDate() + dayShift);
  else if (d <= base) d.setDate(d.getDate() + 1);
  if (d <= base) { d.setTime(base.getTime() + 30 * 60e3); d.setSeconds(0, 0); } // "tonight" said at 11 PM → soon
  return { remind_at: d.toISOString(), label: fmtWhen(d, base) };
}
export function fmtWhen(d, base = new Date()) {
  d = new Date(d);
  const day0 = new Date(base); day0.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - day0) / 864e5);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff > 1 && diff < 7) return `${d.toLocaleDateString('en-US', { weekday: 'long' })} ${time}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`;
}

// ---------- problems (solve tracker) ----------
export const PLATFORMS = ['leetcode', 'gfg', 'codeforces', 'hackerrank', 'codechef', 'neetcode', 'youtube', 'college', 'other'];
export const RESULTS = ['solved', 'partial', 'stuck', 'watched'];
export const RATINGS = ['hard', 'okay', 'easy'];
const dayKey = (iso) => new Date(iso).toLocaleDateString('en-CA');
const dayDiff = (a, b) => Math.round((new Date(dayKey(b)) - new Date(dayKey(a))) / 864e5);

/** "1. Two Sum - LeetCode" → "two-sum". Repeats are matched on this. */
export function problemSlug(title) {
  return String(title || '').toLowerCase()
    .replace(/\s+[-|–—]\s+(leetcode|youtube|geeksforgeeks|codeforces|hackerrank|codechef|neetcode)\b.*$/, '')
    .replace(/^\s*(problem\s*)?#?\d+[.):]\s*/, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
export function detectPlatform(...hints) {
  const h = hints.filter(Boolean).join(' ').toLowerCase();
  if (/leetcode/.test(h)) return 'leetcode';
  if (/geeksforgeeks|\bgfg\b/.test(h)) return 'gfg';
  if (/codeforces/.test(h)) return 'codeforces';
  if (/hackerrank/.test(h)) return 'hackerrank';
  if (/codechef/.test(h)) return 'codechef';
  if (/neetcode/.test(h)) return 'neetcode';
  if (/youtube|youtu\.be/.test(h)) return 'youtube';
  return '';
}
// result/rating → SM-2 quality
function attemptQuality(a) {
  if (a.result === 'stuck') return 1;
  if (a.result === 'watched') return 2;
  if (a.result === 'partial') return 3;
  return { hard: 3, okay: 4, easy: 5 }[a.rating] ?? 4;
}
/** Replays every attempt in order so backdated/edited/deleted attempts give a consistent schedule. */
function rescheduleProblem(id) {
  const d = openDb();
  const atts = d.prepare('SELECT * FROM attempts WHERE problem_id=? ORDER BY solved_at').all(Number(id));
  let st = { ease: 2.5, interval: 0, reps: 0 }, due = null, prevDay = null;
  for (const a of atts) {
    const q = attemptQuality(a);
    // a second go on the same day isn't a spaced review: only let it pull the schedule back (if it went badly)
    if (dayKey(a.solved_at) !== prevDay || q < 3) st = sm2(st, q);
    prevDay = dayKey(a.solved_at);
    due = new Date(new Date(a.solved_at).getTime() + Math.max(1, st.interval) * 864e5).toISOString();
  }
  d.prepare('UPDATE problems SET ease=?, interval=?, reps=?, due_at=?, updated_at=? WHERE id=?')
    .run(st.ease, st.interval, st.reps, due, now(), Number(id));
}

function hydrateProblem(p, full = false) {
  if (!p) return null;
  const d = openDb();
  const atts = d.prepare('SELECT * FROM attempts WHERE problem_id=? ORDER BY solved_at').all(p.id);
  const gaps = atts.slice(1).map((a, i) => dayDiff(atts[i].solved_at, a.solved_at));
  const last = atts.at(-1);
  const out = {
    ...p, tags: J(p.tags),
    attempts_count: atts.length,
    times_solved: atts.filter(a => a.result === 'solved').length,
    gaps_days: gaps,
    first_solved: atts[0]?.solved_at || null,
    last_solved: last?.solved_at || null,
    days_since: last ? dayDiff(last.solved_at, now()) : null,
    last_result: last?.result || null,
    is_due: !!(p.due_at && p.due_at <= now()),
    open_doubts: d.prepare('SELECT COUNT(*) c FROM doubts WHERE problem_id=? AND resolved=0').get(p.id).c,
  };
  if (full) {
    const doubts = d.prepare('SELECT * FROM doubts WHERE problem_id=? ORDER BY created_at').all(p.id);
    out.attempts = atts.map((a, i) => ({ ...a, n: i + 1, gap_days: i ? gaps[i - 1] : null, media: listMedia('attempt', a.id),
      doubts: doubts.filter(x => x.attempt_id === a.id) }));
    out.doubts = doubts;
  } else {
    const shot = d.prepare(`SELECT m.id FROM media m JOIN attempts a ON m.owner_type='attempt' AND m.owner_id=a.id
      WHERE a.problem_id=? ORDER BY a.solved_at DESC, m.id LIMIT 1`).get(p.id);
    out.thumb = shot ? `/api/media/${shot.id}` : null;
  }
  return out;
}

export function getProblem(idOrTitle) {
  const d = openDb();
  const s = String(idOrTitle ?? '');
  const row = /^\d+$/.test(s) ? d.prepare('SELECT * FROM problems WHERE id=?').get(Number(s))
    : d.prepare('SELECT * FROM problems WHERE slug=?').get(problemSlug(s))
      || d.prepare('SELECT * FROM problems WHERE title LIKE ? ORDER BY updated_at DESC').get(`%${s}%`);
  return hydrateProblem(row, true);
}

export function listProblems({ q, platform, due, doubts, sort = 'recent', limit = 500 } = {}) {
  const where = [], args = [];
  if (q) { where.push('(p.title LIKE ? OR p.tags LIKE ? OR p.notes LIKE ? OR p.url LIKE ?)'); const x = `%${q}%`; args.push(x, x, x, x); }
  if (platform) { where.push('p.platform=?'); args.push(platform); }
  if (due) { where.push('p.due_at <= ?'); args.push(now()); }
  if (doubts) where.push('EXISTS (SELECT 1 FROM doubts x WHERE x.problem_id=p.id AND x.resolved=0)');
  const last = '(SELECT MAX(solved_at) FROM attempts a WHERE a.problem_id=p.id)';
  const order = {
    recent: `${last} DESC`, oldest: `${last} ASC`, due: 'p.due_at ASC', az: 'p.title COLLATE NOCASE ASC',
    most: '(SELECT COUNT(*) FROM attempts a WHERE a.problem_id=p.id) DESC',
  }[sort] || `${last} DESC`;
  return openDb().prepare(`SELECT p.* FROM problems p ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`)
    .all(...args, Number(limit)).map(p => hydrateProblem(p));
}

/** Autocomplete for the island: exact slug match first, then fuzzy. */
export function matchProblems(title, limit = 5) {
  const slug = problemSlug(title);
  if (!slug) return [];
  const d = openDb();
  const exact = d.prepare('SELECT * FROM problems WHERE slug=?').get(slug);
  const words = slug.split('-').filter(w => w.length > 1).slice(0, 4);
  const like = words.length ? d.prepare(`SELECT * FROM problems WHERE ${words.map(() => 'slug LIKE ?').join(' AND ')} AND slug<>? LIMIT ?`)
    .all(...words.map(w => `%${w}%`), slug, limit) : [];
  return [exact, ...like].filter(Boolean).slice(0, limit).map(p => ({ ...hydrateProblem(p), exact: p.slug === slug }));
}

function splitDoubts(doubts) {
  if (Array.isArray(doubts)) return doubts.map(s => String(s).trim()).filter(Boolean);
  return String(doubts || '').split(/\r?\n/).map(s => s.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
}

/** Log one solve. Finds/creates the problem by id or title, then reschedules its revisit. */
export function logAttempt({ problem_id, title, url = '', platform = '', difficulty = '', tags = [], notes = '',
  solved_at, result = 'solved', rating = 'okay', minutes = null, note = '', doubts = [], media = [] } = {}) {
  const d = openDb();
  const ts = now();
  let p = problem_id ? d.prepare('SELECT * FROM problems WHERE id=?').get(Number(problem_id)) : null;
  if (!p) {
    title = String(title || '').trim();
    if (!title) throw new Error('title is required');
    const slug = problemSlug(title) || title.toLowerCase();
    p = d.prepare('SELECT * FROM problems WHERE slug=?').get(slug);
    if (!p) {
      const clean = title.replace(/\s+[-|–—]\s+(LeetCode|YouTube|GeeksforGeeks|Codeforces|HackerRank|CodeChef|NeetCode)\b.*$/i, '').trim();
      const id = d.prepare(`INSERT INTO problems(title, slug, url, platform, difficulty, tags, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(clean, slug, url, PLATFORMS.includes(platform) ? platform : (detectPlatform(url, title) || 'other'),
          difficulty || '', JSON.stringify([...new Set(tags || [])]), notes || '', ts, ts).lastInsertRowid;
      p = d.prepare('SELECT * FROM problems WHERE id=?').get(Number(id));
    }
  }
  // fill blanks on an existing problem without overwriting what's there
  const fill = {};
  if (url && !p.url) fill.url = url;
  if (difficulty && !p.difficulty) fill.difficulty = difficulty;
  if (platform && PLATFORMS.includes(platform) && p.platform === 'other') fill.platform = platform;
  if (tags?.length) fill.tags = [...new Set([...J(p.tags), ...tags])];
  if (Object.keys(fill).length) updateProblem(p.id, fill);
  const when = solved_at ? new Date(solved_at) : new Date();
  if (isNaN(when)) throw new Error('bad solved_at');
  const aid = Number(d.prepare('INSERT INTO attempts(problem_id, solved_at, result, rating, minutes, note) VALUES (?,?,?,?,?,?)')
    .run(p.id, when.toISOString(), RESULTS.includes(result) ? result : 'solved', RATINGS.includes(rating) ? rating : 'okay',
      minutes == null || minutes === '' ? null : Math.round(Number(minutes)) || null, String(note || '').trim()).lastInsertRowid);
  for (const t of splitDoubts(doubts)) addDoubt(p.id, t, aid);
  linkMedia(media, 'attempt', aid);
  rescheduleProblem(p.id);
  const out = getProblem(p.id);
  out.attempt_id = aid;
  out.attempt_n = out.attempts.findIndex(a => a.id === aid) + 1;
  return out;
}

export function updateAttempt(id, f) {
  const d = openDb();
  const a = d.prepare('SELECT * FROM attempts WHERE id=?').get(Number(id));
  if (!a) throw new Error('not found');
  const v = {
    solved_at: f.solved_at ? new Date(f.solved_at).toISOString() : a.solved_at,
    result: RESULTS.includes(f.result) ? f.result : a.result,
    rating: RATINGS.includes(f.rating) ? f.rating : a.rating,
    minutes: 'minutes' in f ? (Math.round(Number(f.minutes)) || null) : a.minutes,
    note: 'note' in f ? String(f.note || '') : a.note,
  };
  d.prepare('UPDATE attempts SET solved_at=?, result=?, rating=?, minutes=?, note=? WHERE id=?')
    .run(v.solved_at, v.result, v.rating, v.minutes, v.note, a.id);
  if (f.media?.length) linkMedia(f.media, 'attempt', a.id);
  rescheduleProblem(a.problem_id);
  return getProblem(a.problem_id);
}
export function deleteAttempt(id) {
  const d = openDb();
  const a = d.prepare('SELECT * FROM attempts WHERE id=?').get(Number(id));
  if (!a) return false;
  deleteOwnedMedia('attempt', a.id);
  d.prepare('DELETE FROM attempts WHERE id=?').run(a.id);
  rescheduleProblem(a.problem_id);
  return true;
}

const P_EDITABLE = ['title', 'url', 'platform', 'difficulty', 'tags', 'notes', 'due_at'];
export function updateProblem(id, f) {
  const sets = [], args = [];
  for (const k of P_EDITABLE) if (k in f) {
    sets.push(`${k}=?`);
    args.push(Array.isArray(f[k]) ? JSON.stringify(f[k]) : (f[k] ?? null) === null && k === 'due_at' ? null : String(f[k] ?? ''));
  }
  if ('title' in f) { sets.push('slug=?'); args.push(problemSlug(f.title) || String(f.title).toLowerCase()); }
  if (sets.length) openDb().prepare(`UPDATE problems SET ${sets.join(', ')}, updated_at=? WHERE id=?`).run(...args, now(), Number(id));
  return getProblem(id);
}
export function deleteProblem(id) {
  const d = openDb();
  for (const a of d.prepare('SELECT id FROM attempts WHERE problem_id=?').all(Number(id))) deleteOwnedMedia('attempt', a.id);
  return d.prepare('DELETE FROM problems WHERE id=?').run(Number(id)).changes > 0;
}

export function addDoubt(problem_id, text, attempt_id = null) {
  text = String(text || '').trim(); if (!text) throw new Error('text is required');
  const id = openDb().prepare('INSERT INTO doubts(problem_id, attempt_id, text, created_at) VALUES (?,?,?,?)')
    .run(Number(problem_id), attempt_id ? Number(attempt_id) : null, text, now()).lastInsertRowid;
  return openDb().prepare('SELECT * FROM doubts WHERE id=?').get(Number(id));
}
export function listDoubts({ open = true, problem_id, limit = 200 } = {}) {
  const where = [], args = [];
  if (open) where.push('x.resolved=0');
  if (problem_id) { where.push('x.problem_id=?'); args.push(Number(problem_id)); }
  return openDb().prepare(`SELECT x.*, p.title AS problem_title, p.platform FROM doubts x JOIN problems p ON p.id=x.problem_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY x.created_at DESC LIMIT ?`).all(...args, Number(limit));
}
export function updateDoubt(id, f) {
  const d = openDb();
  const x = d.prepare('SELECT * FROM doubts WHERE id=?').get(Number(id));
  if (!x) throw new Error('not found');
  const resolved = 'resolved' in f ? (f.resolved ? 1 : 0) : x.resolved;
  d.prepare('UPDATE doubts SET text=?, explanation=?, resolved=?, resolved_at=? WHERE id=?').run(
    'text' in f ? String(f.text) : x.text, 'explanation' in f ? String(f.explanation || '') : x.explanation,
    resolved, resolved ? (x.resolved_at || now()) : null, x.id);
  return d.prepare('SELECT * FROM doubts WHERE id=?').get(x.id);
}
export function deleteDoubt(id) { return openDb().prepare('DELETE FROM doubts WHERE id=?').run(Number(id)).changes > 0; }

/** Attempts per local day for the heatmap. */
export function problemHeatmap(days = 371) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const counts = {};
  for (const r of openDb().prepare('SELECT solved_at FROM attempts WHERE solved_at >= ?').all(since)) {
    const k = dayKey(r.solved_at); counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

export function problemStats() {
  const d = openDb();
  const startOf = (n) => { const t = new Date(); t.setHours(0, 0, 0, 0); t.setDate(t.getDate() - n); return t.toISOString(); };
  const days = [...new Set(d.prepare('SELECT solved_at FROM attempts').all().map(r => dayKey(r.solved_at)))].sort();
  const set = new Set(days);
  let streak = 0; const cur = new Date();
  if (!set.has(cur.toLocaleDateString('en-CA'))) cur.setDate(cur.getDate() - 1);
  while (set.has(cur.toLocaleDateString('en-CA'))) { streak++; cur.setDate(cur.getDate() - 1); }
  let best = 0, run = 0, prev = null;
  for (const k of days) { run = prev && dayDiff(prev, k) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = k; }
  return {
    problems: d.prepare('SELECT COUNT(*) c FROM problems').get().c,
    attempts: d.prepare('SELECT COUNT(*) c FROM attempts').get().c,
    solves_today: d.prepare('SELECT COUNT(*) c FROM attempts WHERE solved_at >= ?').get(startOf(0)).c,
    solves_week: d.prepare('SELECT COUNT(*) c FROM attempts WHERE solved_at >= ?').get(startOf(6)).c,
    due: d.prepare('SELECT COUNT(*) c FROM problems WHERE due_at <= ?').get(now()).c,
    repeated: d.prepare('SELECT COUNT(*) c FROM (SELECT problem_id FROM attempts GROUP BY problem_id HAVING COUNT(*) > 1)').get().c,
    open_doubts: d.prepare('SELECT COUNT(*) c FROM doubts WHERE resolved=0').get().c,
    streak, best_streak: best,
    by_platform: Object.fromEntries(d.prepare('SELECT platform, COUNT(*) c FROM problems GROUP BY platform').all().map(r => [r.platform, r.c])),
  };
}

// ---------- export / import ----------
export function exportAll() {
  const d = openDb();
  return {
    exported_at: now(), version: 1,
    words: d.prepare('SELECT * FROM words').all().map(w => hydrate(w)),
    notes: listNotes({ status: 'all', limit: 100000 }),
    digests: listDigests(10000),
    problems: d.prepare('SELECT id FROM problems').all().map(p => getProblem(p.id)),
  };
}
export function importAll(data) {
  let added = 0, merged = 0;
  for (const w of data.words || []) {
    const ctxs = w.contexts?.length ? w.contexts : [{ sentence: '', source_title: '' }];
    let first = true;
    for (const c of ctxs) {
      const r = addWord({ word: w.word, sentence: c.sentence || '', source: c.source_title || '', tags: w.tags || [],
        enrichment: w.enriched ? w : null });
      if (first) { r.merged ? merged++ : added++; first = false; }
      if (w.notes) updateWord(r.id, { notes: w.notes });
    }
  }
  for (const n of data.notes || []) {
    const r = addNote({ text: n.text, remind_at: n.remind_at });
    if (n.done) updateNote(r.id, { done: true });
  }
  for (const p of data.problems || []) {
    const d = openDb();
    const existing = d.prepare('SELECT id FROM problems WHERE slug=?').get(problemSlug(p.title));
    const have = new Set(existing ? d.prepare('SELECT solved_at FROM attempts WHERE problem_id=?').all(existing.id).map(a => a.solved_at) : []);
    let pid = existing?.id;
    for (const a of p.attempts || []) {
      if (have.has(a.solved_at)) continue;
      const r = logAttempt({ problem_id: pid, title: p.title, url: p.url, platform: p.platform, difficulty: p.difficulty, tags: p.tags,
        notes: p.notes, solved_at: a.solved_at, result: a.result, rating: a.rating, minutes: a.minutes, note: a.note,
        doubts: (a.doubts || []).map(x => x.text) });
      pid = r.id;
    }
  }
  return { added, merged };
}
