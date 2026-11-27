// Free web image search for words (no API key): Wikimedia Commons + Openverse.
// Gemini can't make pictures, so it (1) writes the search phrase and (2) looks at the candidates and keeps the ones that show the meaning.
// Pictures are downloaded once into DATA_DIR/webimg and served locally, so the island never talks to the web directly.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './db.mjs';
import { pickImages } from './gemini.mjs';

const DIR = path.join(DATA_DIR, 'webimg');
const PICKS = path.join(DIR, 'picks.json');   // `${word}|${query}` -> checked results, kept across restarts
const UA = 'WordVault/1.0 (personal vocabulary app; local use)';
const WIDTH = 640;                            // big enough for the full-size viewer, small enough to send to Gemini
const cache = new Map();                      // unchecked results, per query, for a few hours
const STOP = new Set(['the', 'and', 'with', 'for', 'from', 'into', 'onto', 'over', 'under', 'person', 'people', 'man', 'woman', 'photo', 'image']);
const MIME = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

let picks = null;
function loadPicks() { if (!picks) { try { picks = JSON.parse(fs.readFileSync(PICKS, 'utf8')); } catch { picks = {}; } } return picks; }
function savePick(key, items) {
  loadPicks()[key] = { at: Date.now(), items };
  try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(PICKS, JSON.stringify(picks)); } catch {}
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function commons(q, n) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  Object.entries({ action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: String(n),
    gsrsearch: `${q} filetype:bitmap`, prop: 'imageinfo', iiprop: 'url|mime', iiurlwidth: String(WIDTH) }).forEach(([k, v]) => u.searchParams.set(k, v));
  const j = await getJson(u);
  return Object.values(j.query?.pages || {})
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .map(p => ({ thumb: p.imageinfo?.[0]?.thumburl, page: p.imageinfo?.[0]?.descriptionurl, title: String(p.title || '').replace(/^File:|\.\w+$/g, '') }))
    .filter(x => x.thumb);
}

async function openverse(q, n) {
  const u = new URL('https://api.openverse.org/v1/images/');
  u.searchParams.set('q', q); u.searchParams.set('page_size', String(n)); u.searchParams.set('mature', 'false');
  const j = await getJson(u);
  return (j.results || []).map(r => ({ thumb: r.thumbnail || r.url, page: r.foreign_landing_url || r.url, title: r.title || '' })).filter(x => x.thumb);
}

async function download(item) {
  const hash = crypto.createHash('sha1').update(item.thumb).digest('hex').slice(0, 16);
  fs.mkdirSync(DIR, { recursive: true });
  const existing = fs.readdirSync(DIR).find(f => f.startsWith(hash + '.'));
  if (existing) return existing;
  const r = await fetch(item.thumb, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) });
  const type = String(r.headers.get('content-type') || '');
  if (!r.ok || !/^image\/(jpeg|png|gif|webp)/.test(type)) throw new Error('not an image');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 3e6) throw new Error('too big');
  const name = `${hash}.${type.includes('png') ? 'png' : type.includes('gif') ? 'gif' : type.includes('webp') ? 'webp' : 'jpg'}`;
  fs.writeFileSync(path.join(DIR, name), buf);
  return name;
}

const toItem = (name, it) => ({ url: `/api/webimg/${name}`, page: it.page || '', title: it.title, file: name });
const pub = items => items.map(({ file, ...x }) => x);

/** Candidates from both sources, the ones with a query word in the title first. */
async function candidates(q, max, extra = '') {
  const stems = q.split(/[^a-z0-9]+/).filter(t => t.length > 2 && !STOP.has(t)).map(t => t.slice(0, 5));
  const score = x => { const t = String(x.title || '').toLowerCase(); return stems.filter(s => t.includes(s)).length; };
  const [a, b, c] = await Promise.all([commons(q, max).catch(() => []), openverse(q, max).catch(() => []),
    extra && extra !== q ? openverse(extra, 4).catch(() => []) : []]);
  b.push(...c);
  // museum series ("... MET DP827156", "... DP827157") share a title apart from numbers: keep one
  const series = x => String(x.title || x.thumb).toLowerCase().replace(/[^a-z ]+/g, ' ').trim().split(/\s+/).slice(0, 4).join(' ');
  const seen = new Set();
  return [...a, ...b].filter(x => !seen.has(x.thumb) && !seen.has(series(x)) && seen.add(x.thumb) && seen.add(series(x)))
    .map((x, i) => ({ x, s: score(x), i })).sort((p, r) => r.s - p.s || p.i - r.i).map(p => p.x);
}

/**
 * Returns up to n images: [{ url (local), page (source page), title }]. Never throws.
 * With `word`, Gemini checks the pictures against the meaning and only good ones are kept (saved, so it's checked once).
 */
export async function searchImages(query, n = 4, { word = '', meaning = '' } = {}) {
  const q = String(query || '').trim().toLowerCase().slice(0, 80);
  if (!q || q === '-') return [];
  const key = `${String(word).toLowerCase().trim()}|${q}`;
  if (word) { const p = loadPicks()[key]; if (p && Date.now() - p.at < 30 * 86400e3) return pub(p.items).slice(0, n); }
  else { const hit = cache.get(q); if (hit && Date.now() - hit.at < 6 * 3600e3) return pub(hit.items).slice(0, n); }

  // with a word, also try the plain word: Gemini filters out the name-only matches it brings
  const found = await candidates(q, 8, word ? String(word).toLowerCase().trim() : '');
  const got = (await Promise.all(found.slice(0, 12).map(it => download(it).then(name => toItem(name, it)).catch(() => null)))).filter(Boolean);
  if (!got.length) return [];

  if (word) {
    try {
      const imgs = got.map(g => ({ mime: MIME[g.file.split('.').pop()], b64: fs.readFileSync(path.join(DIR, g.file)).toString('base64') }));
      const good = (await pickImages(word, meaning, imgs)).map(i => got[i]).slice(0, 6);
      savePick(key, good);
      return pub(good).slice(0, n);
    } catch { /* no key / rate limited: fall back to the unchecked list below, and try checking again next time */ }
  }
  cache.set(q, { at: Date.now(), items: got });
  return pub(got).slice(0, n);
}

export function webImgFile(name) {
  if (!/^[0-9a-f]{16}\.(jpg|png|gif|webp)$/.test(name)) return null;
  const f = path.join(DIR, name);
  return fs.existsSync(f) ? f : null;
}
