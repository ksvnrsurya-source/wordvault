// Morning Word Story: a short story using 10 saved words + their meanings, pushed to the phone via ntfy.
// The PC can be off at delivery time: stories are queued on the ntfy server with a scheduled `delay`.
import * as db from './db.mjs';
import { story as writeStory } from './gemini.mjs';

const MAX_BYTES = 3900;           // ntfy turns messages > 4096 bytes into file attachments
const N_WORDS = 10;

const pad = n => String(n).padStart(2, '0');
export const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const J = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };

function deliveryTime(dateStr, hhmm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [h, mi] = (/^\d{1,2}:\d{2}$/.test(hhmm || '') ? hhmm : '07:00').split(':').map(Number);
  return new Date(y, m - 1, d, h, mi, 0, 0);
}

/** Pick words: due + new first, skip ones featured in the last 7 days, a little randomness for variety. */
export function pickWords(n = N_WORDS) {
  const s = db.getSettings();
  const weekAgo = localDate(new Date(Date.now() - 7 * 864e5));
  const recent = new Set(J(s.story_recent, []).filter(r => r.date >= weekAgo).map(r => r.id));
  const nowIso = new Date().toISOString();
  const words = db.listWords({ limit: 5000 }).filter(w => w.meaning && w.enriched !== 0);
  const scored = words.map(w => {
    let sc = Math.random() * 2;
    if (w.due_at && w.due_at <= nowIso) sc += 3;
    if (w.mastery === 'new') sc += 2; else if (w.mastery === 'learning') sc += 1;
    if (recent.has(w.id)) sc -= 5;
    if (/sentence|proverb/i.test(w.pos || '') || (w.word || '').length > 40) sc -= 4;   // whole sentences fit badly in a story
    return { w, sc };
  });
  return scored.sort((a, b) => b.sc - a.sc).slice(0, n).map(x => x.w);
}

const bytes = s => Buffer.byteLength(s, 'utf8');

const fit = s => { while (bytes(s) > MAX_BYTES) s = s.slice(0, -50); return s; };

/** Two pushes: the story, and the meanings as their own notification (long single messages get cut on the phone). */
export function buildMessage({ title, story }, words) {
  const base = w => `• **${w.word}**${w.pos ? ` (${w.pos})` : ''} — ${w.meaning}`;
  let lines = words.map(w => base(w) + (w.simple ? `\n   _${w.simple}_` : ''));
  if (bytes(lines.join('\n')) > MAX_BYTES) lines = words.map(base);
  const meanings = fit(lines.join('\n'));
  return {
    title: `📖 ${title}`, message: fit(story),
    meanings: { title: `📚 Meanings — ${title}`, message: meanings },
    full: `${story}\n\n---\n**Meanings**\n${meanings}`,
  };
}

async function publish({ title, message, at, tags = ['books'] }) {
  const s = db.getSettings();
  if (!s.ntfy_topic) throw new Error('Set an ntfy topic in Vault → Settings → Morning Word Story first');
  const body = { topic: s.ntfy_topic, title, message, markdown: true, tags };
  if (at) body.delay = String(Math.floor(at.getTime() / 1000));
  const res = await fetch((s.ntfy_server || 'https://ntfy.sh').replace(/\/+$/, ''), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`ntfy ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Write one story. forDate = delivery date (YYYY-MM-DD); at = Date to deliver, or null to push right now. */
/** test = true: push right now without touching the schedule state (today's 7 AM story still goes out). */
export async function makeStory({ forDate = localDate(new Date()), at = null, test = false } = {}) {
  const words = pickWords();
  if (!words.length) throw new Error('No enriched words in the vault yet');
  const st = await writeStory(words.map(w => ({ word: w.word, pos: w.pos, meaning: w.meaning })));
  const msg = buildMessage(st, words);
  // Meanings go first, story 1 min later -> phone lists newest on top, so the meanings sit right below the story.
  await publish({ ...msg.meanings, at, tags: ['bookmark_tabs'] });
  const storyAt = new Date((at ? at.getTime() : Date.now()) + (at ? 60000 : 15000));
  const r = await publish({ title: msg.title, message: msg.message, at: storyAt });
  if (test) return { ok: true, test: true, title: st.title, words: words.map(w => w.word), bytes: bytes(msg.full), ntfy_id: r.id };

  const s = db.getSettings();
  const sent = J(s.story_sent, {});
  sent[forDate] = at ? 'queued' : 'sent';
  const keepFrom = localDate(new Date(Date.now() - 10 * 864e5));
  for (const k of Object.keys(sent)) if (k < keepFrom) delete sent[k];
  const weekAgo = localDate(new Date(Date.now() - 7 * 864e5));
  const recent = J(s.story_recent, []).filter(x => x.date >= weekAgo).concat(words.map(w => ({ id: w.id, date: forDate })));
  db.setSettings({ story_sent: JSON.stringify(sent), story_recent: JSON.stringify(recent) });

  const when = at ? `queued for ${forDate} ${pad(at.getHours())}:${pad(at.getMinutes())}` : 'sent now';
  db.saveDigest('STORY', `# ${msg.title}\n_Morning story for ${forDate} (${when})_\n\n${msg.full}`);
  return { ok: true, forDate, when, title: st.title, words: words.map(w => w.word), bytes: bytes(msg.full), ntfy_id: r.id };
}

/** Idempotent scheduler entry point (run at 20:00 and at logon). */
export async function runDue(now = new Date()) {
  const s = db.getSettings();
  if (s.story_enabled !== '1') return [{ skipped: 'story disabled' }];
  const sent = J(s.story_sent, {});
  const today = localDate(now);
  const tomorrow = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const out = [];
  if (!sent[today]) {
    const at = deliveryTime(today, s.story_time);
    out.push(await makeStory({ forDate: today, at: at > now ? at : null }));   // missed 7 AM -> send now
  } else out.push({ forDate: today, already: sent[today] });
  if (!J(db.getSettings().story_sent, {})[tomorrow]) out.push(await makeStory({ forDate: tomorrow, at: deliveryTime(tomorrow, s.story_time) }));
  else out.push({ forDate: tomorrow, already: sent[tomorrow] });
  return out;
}
