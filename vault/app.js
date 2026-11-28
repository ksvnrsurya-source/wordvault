// WordVault Vault UI (no build step).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const main = $('#main'), drawer = $('#drawer'), scrim = $('#scrim');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = iso => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
const rel = iso => {
  if (!iso) return '';
  const d = (Date.now() - new Date(iso)) / 1000;
  if (d < 60) return 'just now'; if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`; if (d < 86400 * 7) return `${Math.floor(d / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const isLong = t => String(t || '').trim().split(/\s+/).length > 5;

// ---------------------------------------------------------------- icons (Lucide-style strokes; no emoji)
const P = {
  book: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
  note: '<path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5z"/><path d="M15 3v6h6"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  chart: '<path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  search: '<circle cx="11" cy="11" r="7.5"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  volume: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9 9 0 0 1 0 14"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  clock: '<circle cx="12" cy="12" r="9.5"/><path d="M12 7v5l3 2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  sparkle: '<path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10"/>',
  play: '<path d="m6 3 14 9-14 9z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  cards: '<rect x="2" y="6" width="15" height="15" rx="2"/><path d="M7 2h13a2 2 0 0 1 2 2v13"/>',
  arrowL: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="M4 4l5 5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
};
// ---------------------------------------------------------------- images
async function uploadImage(blob) {
  const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': blob.type || 'image/png' }, body: blob });
  const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || 'upload failed');
  return j;
}
const clipImages = e => [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file' && i.type.startsWith('image/')).map(i => i.getAsFile());
const thumbs = (media, cls = 'thumbs') => media?.length ? `<div class="${cls}">${media.map(m => `<a href="${m.url}" data-view target="_blank" rel="noopener"><img src="${m.url}" alt="Attached image" loading="lazy"></a>`).join('')}</div>` : '';
const ico = (n, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[n] || ''}</svg>`;

// Image viewer: clicking any <a data-view> shows the picture here instead of opening a new tab (Ctrl+click still opens the link).
const viewer = document.createElement('dialog');
viewer.className = 'viewer'; viewer.setAttribute('aria-label', 'Picture');
document.body.append(viewer);
viewer.addEventListener('click', e => { if (!e.target.closest('a')) viewer.close(); });
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-view]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  const img = a.querySelector('img'), src = a.dataset.view || a.getAttribute('href'), title = img?.alt || '';
  const source = a.dataset.page || '';
  viewer.innerHTML = `<figure><img src="${esc(src)}" alt="${esc(title)}">
    <figcaption>${esc(a.title || '')}${source ? ` <a href="${esc(source)}" target="_blank" rel="noopener">${ico('link', 'sm')}Where it came from</a>` : ''}</figcaption></figure>
    <button class="icon-btn" aria-label="Close picture">${ico('x')}</button>`;
  viewer.showModal();
});

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function speak(text) { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.rate = 0.92; speechSynthesis.speak(u); } catch {} }
function highlight(sentence, word) {
  const s = esc(sentence); if (!word) return s;
  const re = new RegExp(`(${esc(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
  return s.replace(re, '<mark>$1</mark>');
}
function md(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let out = '', list = false;
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*(.+?)\*/g, '<i>$1</i>').replace(/`(.+?)`/g, '<code>$1</code>');
  for (const l of lines) {
    const li = l.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
    if (li) { if (!list) { out += '<ul>'; list = true; } out += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { out += '</ul>'; list = false; }
    const h = l.match(/^(#{1,3})\s+(.*)/);
    if (h) out += `<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`;
    else if (/^>\s?/.test(l)) out += `<blockquote>${inline(l.replace(/^>\s?/, ''))}</blockquote>`;
    else if (/^---+$/.test(l.trim())) out += '<hr>';
    else if (l.trim()) out += `<p>${inline(l)}</p>`;
  }
  return out + (list ? '</ul>' : '');
}

// ---------------------------------------------------------------- shell
let settings = {}, stats = {};
const TABS = [
  ['words', 'Words', 'book'], ['notes', 'Notes', 'note'], ['review', 'Review', 'repeat'], ['flashcards', 'Flashcards', 'cards'],
  ['digests', 'Digests', 'mail'], ['stats', 'Stats', 'chart'], ['settings', 'Settings', 'sliders'],
];
let pstats = {};
function renderNav(active) {
  const badge = { words: stats.total, notes: stats.notes_open, review: stats.due, problems: pstats.due };
  $('#nav').innerHTML = TABS.filter(([id]) => id !== 'digests' || settings.has_claude).map(([id, label, icon]) => `
    <a href="#${id}" class="${id === active ? 'active' : ''} ${id === 'notes' || id === 'problems' ? id : ''}" ${id === active ? 'aria-current="page"' : ''}>
      ${ico(icon)}<span class="lbl">${label}</span>${badge[id] ? `<span class="badge" aria-label="${badge[id]}">${badge[id]}</span>` : ''}
    </a>`).join('');
  $('#side-foot').innerHTML = [
    stats.streak ? `<div class="row">${ico('flame', 'sm')}${stats.streak}-day streak</div>` : '',
    stats.pending ? `<div class="row">${ico('sparkle', 'sm')}${stats.pending} waiting for a meaning</div>` : '',
  ].join('');
}
async function refreshStats() {
  try { [stats, pstats] = await Promise.all([api('GET', '/api/stats'), api('GET', '/api/problems/stats')]); } catch {}
  renderNav(currentTab);
}
function applyTheme(t) { if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; }

let currentTab = 'words';
// Problem tracking moved to DSA Forge; old #problems links land on a pointer page.
function viewProblemsMoved() {
  main.innerHTML = `<div class="head"><h1>Problems moved</h1></div>
    <p>Problem tracking now lives in <b>DSA Forge</b>, with timers, your code, the methods you used, and revisits.
    Ctrl+Alt+P still works: press it to start a problem and again to finish.</p>
    <p><a class="btn teal" href="http://127.0.0.1:47831/#history" target="_blank" rel="noopener">Open DSA Forge history ↗</a></p>`;
}
// First run: three plain steps, shown until a Gemini key works.
function viewWelcome() {
  main.innerHTML = `<div class="settings"><div class="head"><h1>Welcome to WordVault</h1></div>
    <p>Save any word you meet on your screen in one keypress. Three quick steps and you're ready.</p>
    <section><h2>1 · Get your free Gemini key</h2>
      <p class="hint">Gemini writes the meanings. The key is free and stays on this computer.</p>
      <div class="row"><a class="btn" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Open Google AI Studio ↗</a></div>
      <p class="hint">Sign in with Google, click <b>Create API key</b>, copy it, and paste it here:</p>
      <div class="row"><input class="input" id="wkey" type="password" placeholder="Paste your key" style="flex:1">
        <button class="btn primary" id="wsave">Save key</button></div>
      <p id="wmsg" class="hint" role="status"></p>
    </section>
    <section><h2>2 · Save your first word</h2>
      <p>Select any word on your screen (a web page, a PDF, an email) and press <b>Ctrl + Shift + Space</b>.
      A small bar drops down from the top of the screen with the meaning. Press <b>Enter</b> to save it.</p>
    </section>
    <section><h2>3 · Optional: a word story on your phone every morning</h2>
      <p class="hint">Set it up any time in <a href="#settings">Settings</a> → Morning Word Story.</p>
    </section>
    <div class="row"><a class="btn primary" href="#words" id="wdone">Go to my words</a></div></div>`;
  $('#wsave').onclick = async () => {
    const msg = $('#wmsg'), k = $('#wkey').value.trim();
    if (!k) { msg.className = 'hint err'; msg.textContent = 'Paste your key first'; return; }
    msg.className = 'hint'; msg.textContent = 'Checking your key…';
    try {
      await api('POST', '/api/gemini/test', { key: k });
      settings = await api('POST', '/api/settings', { gemini_api_key: k });
      msg.className = 'hint ok'; msg.textContent = 'Key works. You\'re all set — try step 2.';
    } catch (e) { msg.className = 'hint err'; msg.textContent = 'That key did not work: ' + e.message; }
  };
}
const views = { words: viewWords, notes: viewNotes, problems: viewProblemsMoved, review: viewReview, flashcards: viewFlashcards, digests: viewDigests, stats: viewStats, settings: viewSettings, welcome: viewWelcome };
async function route() {
  const [tab, ...rest] = (location.hash.slice(1) || 'words').split('/');
  const arg = decodeURIComponent(rest.join('/'));
  closeDrawer(false);
  currentTab = (tab === 'word' || tab === 'search') ? 'words' : tab === 'problem' ? 'problems' : (views[tab] ? tab : 'words');
  document.onkeydown = null;
  renderNav(currentTab);
  await views[currentTab](tab === 'search' ? { q: arg } : {});
  if (tab === 'word' && arg) openWord(arg);
  if (tab === 'problem' && arg) openProblem(arg);
  refreshStats();
}
window.addEventListener('hashchange', route);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && viewer.open) return;   // the dialog closes itself; keep the drawer open
  if (e.key === 'Escape' && !drawer.hidden) { closeDrawer(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (currentTab !== 'words') location.hash = '#words'; setTimeout(() => $('#q')?.focus(), 50); }
});

// ---------------------------------------------------------------- words
const wstate = { q: '', sort: 'newest', mastery: '' };
async function viewWords(opts = {}) {
  if (opts.q != null) wstate.q = opts.q;
  main.innerHTML = `
    <div class="head">
      <h1>Words<span class="count" id="wcount"></span></h1>
      <label class="search"><span class="sr">Search</span>${ico('search')}
        <input id="q" placeholder="Search words, meanings, sentences" value="${esc(wstate.q)}" autocomplete="off"><kbd>Ctrl K</kbd></label>
    </div>
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Filter by level">
        ${[['', 'All'], ['new', 'New'], ['learning', 'Learning'], ['known', 'Known']].map(([v, l]) => `<button data-m="${v}" aria-pressed="${wstate.mastery === v}">${l}</button>`).join('')}
      </div>
      <select id="sort" aria-label="Sort">
        <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="az">A to Z</option>
        <option value="seen">Most seen</option><option value="due">Due for review</option>
      </select>
    </div>
    <div class="grid" id="list">${'<div class="skeleton"></div>'.repeat(3)}</div>`;
  $('#sort').value = wstate.sort;
  let t;
  $('#q').addEventListener('input', e => { wstate.q = e.target.value; clearTimeout(t); t = setTimeout(loadWords, 160); });
  $('#sort').addEventListener('change', e => { wstate.sort = e.target.value; loadWords(); });
  $$('.seg button', main).forEach(b => b.onclick = () => { wstate.mastery = b.dataset.m; $$('.seg button', main).forEach(x => x.setAttribute('aria-pressed', x === b)); loadWords(); });
  await loadWords();
}
async function loadWords() {
  const p = new URLSearchParams({ sort: wstate.sort });
  if (wstate.q) p.set('q', wstate.q);
  if (wstate.mastery) p.set('mastery', wstate.mastery);
  const words = await api('GET', '/api/words?' + p);
  const list = $('#list'); if (!list) return;
  $('#wcount').textContent = words.length || '';
  if (!words.length) {
    list.innerHTML = wstate.q || wstate.mastery
      ? `<div class="empty" style="grid-column:1/-1"><b>No matches</b>Try a different search or filter.</div>`
      : `<div class="empty" style="grid-column:1/-1"><div class="art"><i></i><i></i></div><b>Nothing saved yet</b>
         Copy any word, phrase or sentence, then press <kbd>${esc(settings.hotkey || 'Ctrl+Shift+Space')}</kbd>.</div>`;
    return;
  }
  list.innerHTML = words.map((w, i) => `
    <button class="card" data-id="${w.id}" style="animation-delay:${Math.min(i, 12) * 30}ms" aria-label="${esc(w.word)}">
      <p class="term ${isLong(w.word) ? 'long' : ''}">${esc(w.word)}</p>
      ${(w.pos || w.ipa) ? `<div class="meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">${esc(w.ipa)}</span>` : ''}</div>` : ''}
      ${w.enriched ? `<p class="meaning">${esc(w.meaning)}</p>` : `<p class="meaning pending">Meaning on its way${settings.has_key ? '' : ' — add a Gemini key in Settings'}</p>`}
      ${w.latest_context?.sentence ? `<div class="quote">${highlight(w.latest_context.sentence, w.word)}</div>` : ''}
      ${w.media?.length ? `<div class="thumbs">${w.media.slice(0, 3).map(m => `<img src="${m.url}" alt="" loading="lazy">`).join('')}</div>` : ''}
      <div class="foot"><span class="dot ${w.mastery}" aria-hidden="true"></span>${w.mastery}${w.context_count > 1 ? `<span>seen ${w.context_count}×</span>` : ''}<span style="margin-left:auto">${rel(w.created_at)}</span></div>
    </button>`).join('');
  $$('.card', list).forEach(c => c.addEventListener('click', () => openWord(c.dataset.id)));
}

async function openWord(id) {
  let w;
  try { w = await api('GET', `/api/words/${id}`); } catch (e) { return toast(e.message); }
  drawer.hidden = false; scrim.hidden = false;
  drawer.innerHTML = `
    <div class="top">
      <div class="row">
        <button class="icon-btn" id="dspeak" aria-label="Pronounce">${ico('volume')}</button>
        <select id="dmastery" aria-label="Level" style="height:36px"><option value="new">New</option><option value="learning">Learning</option><option value="known">Known</option></select>
      </div>
      <button class="icon-btn" id="dclose" aria-label="Close">${ico('x')}</button>
    </div>
    <h1 class="term ${isLong(w.word) ? 'long' : ''}">${esc(w.word)}</h1>
    <div class="meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">${esc(w.ipa)}</span>` : ''}</div>
    ${!w.enriched ? `<p class="hint">${w.enrich_error ? esc(w.enrich_error) : 'Waiting for Gemini…'}</p>` : ''}
    <div class="field"><label for="f-meaning">Meaning</label><textarea id="f-meaning" class="serif" data-f="meaning">${esc(w.meaning)}</textarea></div>
    <div class="field"><label for="f-simple">Simply put</label><textarea id="f-simple" data-f="simple">${esc(w.simple)}</textarea></div>
    ${w.meaning_in_context ? `<div class="field"><label for="f-ctx">In your sentence</label><textarea id="f-ctx" data-f="meaning_in_context">${esc(w.meaning_in_context)}</textarea></div>` : ''}
    <div class="field"><label for="f-ex">Examples</label><textarea id="f-ex" class="serif" data-f="example" rows="3">${esc(w.example)}</textarea></div>
    <div class="field" id="webimgs" hidden><label>Pictures from the web</label><div class="gallery"></div></div>
    <div class="field"><label for="f-syn">Similar</label><input id="f-syn" class="input" data-f="synonyms" data-list value="${esc(w.synonyms.join(', '))}"></div>
    ${w.contexts.some(c => c.sentence) ? `<div class="field"><label>Where you found it</label>
      ${w.contexts.filter(c => c.sentence).map(c => `<div class="ctx"><div class="quote">${highlight(c.sentence, w.word)}
        <div class="hint" style="font-family:var(--sans);margin-top:4px">${c.source_title ? esc(c.source_title) + ' · ' : ''}${fmtDate(c.captured_at)}</div></div>
        <button class="icon-btn" title="Remove sentence" aria-label="Remove this sentence" data-ctx="${c.id}">${ico('x', 'sm')}</button></div>`).join('')}
    </div>` : ''}
    <div class="field"><label>Images</label>
      ${w.media.length ? `<div class="gallery">${w.media.map(m => `<div class="gimg"><a href="${m.url}" data-view target="_blank" rel="noopener"><img src="${m.url}" alt="Attached image"></a>
        <button class="icon-btn" data-delimg="${m.id}" aria-label="Remove image">${ico('x', 'sm')}</button></div>`).join('')}</div>` : ''}
      <p class="hint">${ico('image', 'sm')} Paste an image here (Ctrl+V) to attach it.</p></div>
    <div class="field"><label for="f-notes">My notes</label><textarea id="f-notes" data-f="notes" placeholder="Mnemonics, translations, anything">${esc(w.notes)}</textarea></div>
    <div class="field"><label for="f-tags">Tags</label><input id="f-tags" class="input" data-f="tags" data-list value="${esc(w.tags.join(', '))}" placeholder="comma separated"></div>
    <div class="row" style="margin-top:22px">
      <button class="btn" id="dregen">${ico('refresh', 'sm')}Regenerate meaning</button>
      <button class="btn ghost danger" id="ddel">${ico('trash', 'sm')}Delete</button>
    </div>
    <p class="hint" style="margin-top:16px">Saved ${fmtDate(w.created_at)} · next review ${fmtDate(w.due_at)} · changes save automatically</p>`;
  $('#dmastery', drawer).value = w.mastery;
  api('GET', `/api/words/${w.id}/images?n=4`).then(r => {
    const box = $('#webimgs', drawer); if (!box || !r.images?.length) return;
    $('.gallery', box).innerHTML = r.images.map(im => `<div class="gimg"><a href="${esc(im.page || im.url)}" data-view="${esc(im.url)}" data-page="${esc(im.page)}" target="_blank" rel="noopener" title="${esc(im.title)}"><img src="${esc(im.url)}" alt="${esc(im.title || w.word)}" loading="lazy"></a></div>`).join('');
    box.hidden = false;
  }).catch(() => {});
  $('#dclose', drawer).onclick = () => closeDrawer();
  $('#dspeak', drawer).onclick = () => speak(w.word);
  $('#dmastery', drawer).onchange = async e => { await api('PUT', `/api/words/${w.id}`, { mastery: e.target.value }); toast('Level updated'); if ($('#list')) loadWords(); };
  $$('[data-f]', drawer).forEach(el => el.addEventListener('change', async () => {
    const v = el.hasAttribute('data-list') ? el.value.split(',').map(s => s.trim().replace(/^#/, '')).filter(Boolean) : el.value;
    await api('PUT', `/api/words/${w.id}`, { [el.dataset.f]: v }); toast('Saved'); if ($('#list')) loadWords();
  }));
  $$('[data-ctx]', drawer).forEach(b => b.onclick = async () => { await api('DELETE', `/api/contexts/${b.dataset.ctx}`); openWord(w.id); });
  $$('[data-delimg]', drawer).forEach(b => b.onclick = async () => { await api('DELETE', `/api/media/${b.dataset.delimg}`); openWord(w.id); if ($('#list')) loadWords(); });
  drawer.onpaste = async e => {
    const files = clipImages(e); if (!files.length) return;
    e.preventDefault();
    try { const ups = await Promise.all(files.map(uploadImage)); await api('POST', `/api/words/${w.id}/media`, { media: ups.map(u => u.id) }); toast('Image attached'); openWord(w.id); if ($('#list')) loadWords(); }
    catch (err) { toast(err.message); }
  };
  $('#dregen', drawer).onclick = async e => {
    const b = e.currentTarget; b.disabled = true; b.lastChild.textContent = 'Asking Gemini…';
    try { const n = await api('POST', `/api/words/${w.id}/regenerate`); openWord(n.id); toast('Meaning updated'); if ($('#list')) loadWords(); }
    catch (err) { toast(err.message, 4000); b.disabled = false; b.lastChild.textContent = 'Regenerate meaning'; }
  };
  $('#ddel', drawer).onclick = async () => {
    if (!confirm(`Delete “${w.word}”?`)) return;
    await api('DELETE', `/api/words/${w.id}`); closeDrawer(); toast('Deleted'); if ($('#list')) loadWords(); refreshStats();
  };
  $('#dclose', drawer).focus();
}
function closeDrawer(updateHash = true) {
  drawer.hidden = true; scrim.hidden = true; drawer.innerHTML = ''; drawer.onpaste = null;
  if (updateHash && location.hash.startsWith('#word/')) history.replaceState(null, '', '#words');
  if (updateHash && location.hash.startsWith('#problem/')) history.replaceState(null, '', '#problems');
}
scrim.onclick = () => closeDrawer();

// ---------------------------------------------------------------- notes
async function viewNotes() {
  main.innerHTML = `
    <div class="head"><h1>Notes<span class="count" id="ncount"></span></h1></div>
    <form class="composer" id="composer" autocomplete="off">
      <span style="color:var(--note)">${ico('note')}</span>
      <label class="sr" for="nt">New note</label>
      <input id="nt" placeholder="What do you want to remember?">
      <span class="when" id="nwhen" hidden></span>
      <button class="btn amber" type="submit">Add</button>
    </form>
    <div id="npending" class="thumbs" style="max-width:760px"></div>
    <p class="hint" style="margin:10px 0 0 4px">Mention a time and it becomes a reminder (“tomorrow”, “at 5pm”, “in 2 hours”). Paste an image to attach it.${settings.has_claude && settings.calendar_default === '1' ? ' Reminders also go to Google Calendar.' : ''}</p>
    <div id="nlist"></div>`;
  const input = $('#nt'), when = $('#nwhen');
  let pending = [];
  const drawPending = () => { $('#npending').innerHTML = pending.map((m, i) => `<span class="pend"><img src="${m.url}" alt="Attached image"><button class="icon-btn" data-rm="${i}" aria-label="Remove image">${ico('x', 'sm')}</button></span>`).join('');
    $$('[data-rm]').forEach(b => b.onclick = () => { const m = pending.splice(+b.dataset.rm, 1)[0]; api('DELETE', `/api/media/${m.id}`).catch(() => {}); drawPending(); }); };
  input.addEventListener('paste', async e => {
    const files = clipImages(e); if (!files.length) return;
    e.preventDefault();
    try { for (const f of files) pending.push(await uploadImage(f)); drawPending(); } catch (err) { toast(err.message); }
  });
  let t;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const v = input.value.trim(); if (!v) { when.hidden = true; return; }
      const r = await api('POST', '/api/notes/parse', { text: v }).catch(() => ({}));
      if (r.remind_at) { when.innerHTML = `${ico('bell', 'sm')}${esc(r.label)}`; when.hidden = false; } else when.hidden = true;
    }, 220);
  });
  $('#composer').onsubmit = async e => {
    e.preventDefault();
    const v = input.value.trim(); if (!v && !pending.length) return input.focus();
    const n = await api('POST', '/api/notes', { text: v, remind: 'auto', media: pending.map(m => m.id) });
    input.value = ''; when.hidden = true; pending = []; drawPending();
    toast((n.when ? `Reminder set · ${n.when}` : 'Note saved') + (n.calendar_status === 'pending' ? ' · adding to Calendar' : ''));
    loadNotes(); refreshStats();
  };
  input.focus();
  await loadNotes();
}
function calBadge(n) {
  if (n.done || !n.remind_at || !settings.has_claude) return '';
  if (n.calendar_status === 'added') return `<span class="cal ok" title="On your Google Calendar">${ico('calendar', 'sm')}In Calendar</span>`;
  if (n.calendar_status === 'pending') return `<span class="cal" title="Claude Code is adding this to Google Calendar">${ico('calendar', 'sm')}Adding…</span>`;
  if (n.calendar_status === 'failed') return `<button class="cal bad" data-cal title="${esc(n.calendar_error || 'Failed')}">${ico('calendar', 'sm')}Retry</button>`;
  return `<button class="icon-btn" data-cal aria-label="Add to Google Calendar" title="Add to Google Calendar">${ico('calendar', 'sm')}</button>`;
}
function noteRow(n, i) {
  const overdue = n.remind_at && !n.done && new Date(n.remind_at) < new Date();
  return `<div class="note ${n.done ? 'done' : ''}" data-id="${n.id}" style="animation-delay:${Math.min(i, 12) * 25}ms">
    <button class="check" aria-label="${n.done ? 'Mark as not done' : 'Mark done'}" aria-pressed="${!!n.done}"><span class="ring">${n.done ? ico('check', 'sm') : ''}</span></button>
    <div class="nbody">
      <div class="text" contenteditable="${n.done ? 'false' : 'plaintext-only'}" spellcheck="false" role="textbox" aria-label="Note text">${esc(n.text)}</div>
      ${thumbs(n.media)}
    </div>
    ${n.remind_at && !n.done ? `<span class="time ${overdue ? 'overdue' : ''}">${ico('bell', 'sm')}${esc(n.when)}</span>` : ''}
    ${calBadge(n)}
    ${n.done ? `<span class="hint">${rel(n.done_at)}</span>` : ''}
    <button class="icon-btn" data-del aria-label="Delete note">${ico('trash', 'sm')}</button>
  </div>`;
}
async function loadNotes() {
  const [open, done] = await Promise.all([api('GET', '/api/notes?status=open'), api('GET', '/api/notes?status=done')]);
  const box = $('#nlist'); if (!box) return;
  $('#ncount').textContent = open.length || '';
  const upcoming = open.filter(n => n.remind_at), anytime = open.filter(n => !n.remind_at);
  box.innerHTML =
    (upcoming.length ? `<h2>${ico('bell', 'sm')} Reminders</h2><div class="note-list">${upcoming.map(noteRow).join('')}</div>` : '') +
    (anytime.length ? `<h2>Anytime</h2><div class="note-list">${anytime.map(noteRow).join('')}</div>` : '') +
    (!open.length ? `<div class="empty"><div class="art"><i></i><i></i></div><b>All clear</b>Jot something above, click the note button on the island, or press <kbd>${esc(settings.note_hotkey || 'Ctrl+Alt+N')}</kbd>.</div>` : '') +
    (done.length ? `<details class="done-list"><summary>${ico('chevron', 'sm')} Done (${done.length})</summary><div class="note-list">${done.slice(0, 50).map(noteRow).join('')}</div></details>` : '');
  $$('.note', box).forEach(row => {
    const id = row.dataset.id;
    $('.check', row).onclick = async () => {
      const nowDone = !row.classList.contains('done');
      row.classList.add('leaving');
      await api('PUT', `/api/notes/${id}`, { done: nowDone });
      setTimeout(() => { loadNotes(); refreshStats(); }, 180);
    };
    $('[data-del]', row).onclick = async () => { row.classList.add('leaving'); await api('DELETE', `/api/notes/${id}`); setTimeout(() => { loadNotes(); refreshStats(); }, 180); };
    const cal = $('[data-cal]', row);
    if (cal) cal.onclick = async () => { await api('POST', `/api/notes/${id}/calendar`); toast('Adding to Google Calendar…'); loadNotes(); };
    const tx = $('.text', row);
    tx.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); tx.blur(); } });
    tx.addEventListener('blur', async () => {
      const v = tx.textContent.trim();
      if (!v) return loadNotes();
      await api('PUT', `/api/notes/${id}`, { text: v }); toast('Note updated');
    });
  });
}

// ---------------------------------------------------------------- problems (solve tracker)
const PLAT = { leetcode: 'LeetCode', gfg: 'GeeksforGeeks', codeforces: 'Codeforces', hackerrank: 'HackerRank', codechef: 'CodeChef',
  neetcode: 'NeetCode', youtube: 'YouTube', college: 'College', other: 'Other' };
const RESULT_L = { solved: 'Solved', partial: 'Partly', stuck: 'Stuck', watched: 'Watched' };
const RATING_L = { hard: 'Hard', okay: 'Okay', easy: 'Easy' };
const days = n => n == null ? '' : n === 0 ? 'today' : n === 1 ? '1 day' : `${n} days`;
const ago = n => n == null ? '' : n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
const dueLabel = iso => {
  if (!iso) return '';
  const n = Math.round((new Date(new Date(iso).toDateString()) - new Date(new Date().toDateString())) / 864e5);
  return n < 0 ? `overdue ${-n}d` : n === 0 ? 'due today' : n === 1 ? 'due tomorrow' : `in ${n} days`;
};
const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
/** ●—4d—●—9d—● : one dot per attempt, the gap in days between them. */
function gapStrip(p, max = 6) {
  const g = p.gaps_days || [];
  if (!p.attempts_count) return '';
  const skip = Math.max(0, g.length - (max - 1));
  const shown = g.slice(skip);
  return `<span class="gaps" aria-label="${p.attempts_count} attempts${g.length ? ', gaps ' + g.join(', ') + ' days' : ''}">${skip ? '<i class="more">…</i>' : ''}<i class="pt"></i>${
    shown.map(d => `<i class="ln"></i><b>${d}d</b><i class="ln"></i><i class="pt"></i>`).join('')}</span>`;
}
const platChip = p => `<span class="plat ${esc(p)}">${esc(PLAT[p] || p)}</span>`;

const pstate = { q: '', filter: '', platform: '', sort: 'recent' };
async function viewProblems() {
  main.innerHTML = `
    <div class="head">
      <h1>Problems<span class="count" id="pcount"></span></h1>
      <div class="row" style="flex:1;justify-content:flex-end">
        <label class="search"><span class="sr">Search problems</span>${ico('search')}
          <input id="pq" placeholder="Search problems, tags, notes" value="${esc(pstate.q)}" autocomplete="off"></label>
        <button class="btn teal" id="plog">${ico('plus', 'sm')}Log a solve</button>
      </div>
    </div>
    <div class="tiles ptiles" id="ptiles"></div>
    <div class="heat-wrap"><div class="heat" id="heat" role="img" aria-label="Solves per day, last 12 months"></div>
      <div class="heat-legend"><span>Less</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>More</span></div></div>
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Filter">
        ${[['', 'All'], ['due', 'Due'], ['doubts', 'Has doubts']].map(([v, l]) => `<button data-pf="${v}" aria-pressed="${pstate.filter === v}">${l}</button>`).join('')}
      </div>
      <select id="pplat" aria-label="Platform"><option value="">All platforms</option>${Object.entries(PLAT).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <select id="psort" aria-label="Sort"><option value="recent">Recently solved</option><option value="due">Next revisit</option>
        <option value="most">Most solved</option><option value="oldest">Longest ago</option><option value="az">A to Z</option></select>
    </div>
    <div class="plist" id="plist">${'<div class="skeleton" style="height:72px"></div>'.repeat(3)}</div>`;
  $('#pplat').value = pstate.platform; $('#psort').value = pstate.sort;
  let t;
  $('#pq').addEventListener('input', e => { pstate.q = e.target.value; clearTimeout(t); t = setTimeout(loadProblems, 160); });
  $('#pplat').onchange = e => { pstate.platform = e.target.value; loadProblems(); };
  $('#psort').onchange = e => { pstate.sort = e.target.value; loadProblems(); };
  $$('[data-pf]', main).forEach(b => b.onclick = () => { pstate.filter = b.dataset.pf; $$('[data-pf]', main).forEach(x => x.setAttribute('aria-pressed', x === b)); loadProblems(); });
  $('#plog').onclick = () => openLogDrawer();
  await Promise.all([loadProblems(), loadHeat()]);
}
async function loadHeat() {
  const [counts, s] = await Promise.all([api('GET', '/api/problems/heatmap'), api('GET', '/api/problems/stats')]);
  pstats = s;
  const tile = (n, l, i, cls = '') => `<div class="tile ${cls}"><div class="n">${n}</div><div class="l">${i ? ico(i, 'sm') : ''}${l}</div></div>`;
  if ($('#ptiles')) $('#ptiles').innerHTML = tile(s.solves_today, 'solved today') + tile(s.solves_week, 'last 7 days') +
    tile(s.streak, `day streak · best ${s.best_streak}`, 'flame') + tile(s.due, 'due to revisit', 'repeat', s.due ? 'hot' : '') +
    tile(s.repeated, 'solved more than once') + tile(s.open_doubts, 'open doubts', 'help');
  const heat = $('#heat'); if (!heat) return;
  const end = new Date(); end.setHours(0, 0, 0, 0);
  const start = new Date(end); start.setDate(start.getDate() - 52 * 7 - end.getDay());
  let html = '', d = new Date(start);
  const lvl = n => !n ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 5 ? 3 : 4;
  while (d <= end) {
    const k = d.toLocaleDateString('en-CA'), n = counts[k] || 0;
    html += `<i class="l${lvl(n)}" title="${n} solve${n === 1 ? '' : 's'} · ${d.toLocaleDateString(undefined, { dateStyle: 'medium' })}"></i>`;
    d.setDate(d.getDate() + 1);
  }
  heat.innerHTML = html;
  heat.scrollLeft = heat.scrollWidth;
}
async function loadProblems() {
  const p = new URLSearchParams({ sort: pstate.sort });
  if (pstate.q) p.set('q', pstate.q);
  if (pstate.platform) p.set('platform', pstate.platform);
  if (pstate.filter === 'due') p.set('due', '1');
  if (pstate.filter === 'doubts') p.set('doubts', '1');
  const list = await api('GET', '/api/problems?' + p);
  const box = $('#plist'); if (!box) return;
  $('#pcount').textContent = list.length || '';
  if (!list.length) {
    box.innerHTML = pstate.q || pstate.filter || pstate.platform
      ? `<div class="empty"><b>No matches</b>Try a different search or filter.</div>`
      : `<div class="empty"><div class="art"><i></i><i></i></div><b>No problems logged yet</b>
         Right after solving one, press <kbd>${esc(settings.problem_hotkey || 'Ctrl+Alt+P')}</kbd>. The island takes a screenshot and fills in the title.</div>`;
    return;
  }
  box.innerHTML = list.map((x, i) => `
    <button class="prow ${x.is_due ? 'due' : ''}" data-id="${x.id}" style="animation-delay:${Math.min(i, 12) * 25}ms">
      ${x.thumb ? `<img class="pthumb" src="${x.thumb}" alt="" loading="lazy">` : `<span class="pthumb none">${ico('code')}</span>`}
      <span class="pmain">
        <span class="ptitle">${esc(x.title)}</span>
        <span class="pmeta">${platChip(x.platform)}${x.difficulty ? `<span class="diff ${esc(x.difficulty.toLowerCase())}">${esc(x.difficulty)}</span>` : ''}
          ${x.open_doubts ? `<span class="doubt-chip">${ico('help', 'sm')}${x.open_doubts}</span>` : ''}${x.tags.slice(0, 3).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</span>
      </span>
      <span class="times" title="Attempts"><b>×${x.attempts_count}</b></span>
      <span class="pgap">${gapStrip(x)}</span>
      <span class="pwhen"><span>${esc(ago(x.days_since))}</span><span class="next ${x.is_due ? 'hot' : ''}">${esc(dueLabel(x.due_at))}</span></span>
    </button>`).join('');
  $$('.prow', box).forEach(r => r.onclick = () => openProblem(r.dataset.id));
}

/** Shared "log a solve" form. existing = problem object to log another attempt for, or null for a new problem. */
function logForm(existing) {
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  return `<form class="logform" id="logform" autocomplete="off">
    ${existing ? '' : `<div class="field"><label for="lf-title">Problem</label><input id="lf-title" class="input" placeholder="e.g. Two Sum, or paste a screenshot" required>
      <div id="lf-match" class="matches"></div></div>
      <div class="row2"><div class="field"><label for="lf-plat">Where</label><select id="lf-plat">${Object.entries(PLAT).map(([k, v]) => `<option value="${k}" ${k === 'leetcode' ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="field"><label for="lf-url">Link (optional)</label><input id="lf-url" class="input" placeholder="https://"></div></div>`}
    <div class="field"><label>How did it go</label><div class="seg" id="lf-res">${Object.entries(RESULT_L).map(([k, v]) => `<button type="button" data-v="${k}" aria-pressed="${k === 'solved'}">${v}</button>`).join('')}</div></div>
    <div class="field"><label>Felt</label><div class="seg" id="lf-rate">${Object.entries(RATING_L).map(([k, v]) => `<button type="button" data-v="${k}" aria-pressed="${k === 'okay'}">${v}</button>`).join('')}</div></div>
    <div class="row2"><div class="field"><label for="lf-when">When</label><input id="lf-when" class="input" type="datetime-local" value="${nowLocal}"></div>
      <div class="field"><label for="lf-min">Minutes (optional)</label><input id="lf-min" class="input" type="number" min="1" max="600"></div></div>
    <div class="field"><label for="lf-doubts">What I didn't understand (one per line)</label><textarea id="lf-doubts" placeholder="Why does the two-pointer approach need a sorted array?"></textarea></div>
    <div class="field"><label for="lf-note">Note</label><textarea id="lf-note" placeholder="Approach, trick, mistake to avoid"></textarea></div>
    <div class="field"><label>Screenshots</label><div id="lf-shots" class="thumbs"></div><p class="hint">${ico('image', 'sm')} Paste (Ctrl+V) a screenshot anywhere in this panel.</p></div>
    <div class="row"><button class="btn teal" type="submit">${ico('check', 'sm')}Save solve</button><span class="hint" id="lf-msg" role="status"></span></div>
  </form>`;
}
function wireLogForm(existing, onSaved) {
  const shots = [];
  const segVal = id => $(`#${id} [aria-pressed="true"]`, drawer)?.dataset.v;
  ['lf-res', 'lf-rate'].forEach(id => $$(`#${id} button`, drawer).forEach(b => b.onclick = () => $$(`#${id} button`, drawer).forEach(x => x.setAttribute('aria-pressed', x === b))));
  const drawShots = () => {
    $('#lf-shots', drawer).innerHTML = shots.map((m, i) => `<span class="pend"><img src="${m.url}" alt="Screenshot"><button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove screenshot">${ico('x', 'sm')}</button></span>`).join('');
    $$('[data-rm]', drawer).forEach(b => b.onclick = () => { const m = shots.splice(+b.dataset.rm, 1)[0]; api('DELETE', `/api/media/${m.id}`).catch(() => {}); drawShots(); });
  };
  let chosen = existing?.id || null;
  const title = $('#lf-title', drawer);
  const showMatches = async () => {
    const box = $('#lf-match', drawer); if (!box) return;
    const v = title.value.trim(); if (v.length < 2) { box.innerHTML = ''; chosen = null; return; }
    const ms = await api('GET', '/api/problems/match?title=' + encodeURIComponent(v)).catch(() => []);
    const exact = ms.find(m => m.exact);
    chosen = exact ? exact.id : (chosen && ms.some(m => m.id === chosen) ? chosen : null);
    box.innerHTML = ms.map(m => `<button type="button" class="match ${m.id === chosen ? 'on' : ''}" data-mid="${m.id}">${ico('repeat', 'sm')}
      <span><b>${esc(m.title)}</b> · done ${m.attempts_count}× · last time ${esc(ago(m.days_since))}${m.id === chosen ? ' · this will be the next attempt' : ''}</span></button>`).join('');
    $$('[data-mid]', box).forEach(b => b.onclick = () => { chosen = Number(b.dataset.mid); const m = ms.find(x => x.id === chosen); title.value = m.title; showMatches(); });
  };
  if (title) { let t; title.addEventListener('input', () => { clearTimeout(t); t = setTimeout(showMatches, 180); }); title.focus(); }
  drawer.onpaste = async e => {
    const files = clipImages(e); if (!files.length) return;
    e.preventDefault();
    try {
      for (const f of files) shots.push(await uploadImage(f));
      drawShots();
      if (title && !title.value.trim() && settings.has_key) {
        $('#lf-msg', drawer).textContent = 'Reading the screenshot…';
        const r = await api('POST', '/api/problems/extract', { media: shots.map(s => s.id) }).catch(err => ({ error: err.message }));
        $('#lf-msg', drawer).textContent = r.error ? '' : 'Filled in from the screenshot';
        if (r.title && !title.value.trim()) { title.value = r.title; if (r.platform) $('#lf-plat', drawer).value = r.platform; showMatches(); }
      }
    } catch (err) { toast(err.message); }
  };
  $('#logform', drawer).onsubmit = async e => {
    e.preventDefault();
    const body = {
      problem_id: chosen || undefined, title: title?.value.trim() || existing?.title,
      platform: $('#lf-plat', drawer)?.value, url: $('#lf-url', drawer)?.value.trim(),
      result: segVal('lf-res'), rating: segVal('lf-rate'),
      solved_at: new Date($('#lf-when', drawer).value || Date.now()).toISOString(),
      minutes: $('#lf-min', drawer).value || null, doubts: $('#lf-doubts', drawer).value, note: $('#lf-note', drawer).value,
      media: shots.map(s => s.id),
    };
    try {
      const r = await api('POST', '/api/attempts', body);
      const gap = r.attempts.length > 1 ? r.attempts[r.attempt_n - 1].gap_days : null;
      toast(`${r.title}: ${ordinal(r.attempt_n)} time${gap == null ? '' : gap === 0 ? ', same day as the last one' : `, ${days(gap)} since the last one`}. Next revisit ${dueLabel(r.due_at)}`, 4200);
      onSaved(r);
    } catch (err) { toast(err.message, 4000); }
  };
  drawShots();
}
function openLogDrawer() {
  drawer.hidden = false; scrim.hidden = false;
  drawer.innerHTML = `<div class="top"><h1 style="font-size:24px">Log a solve</h1><button class="icon-btn" id="dclose" aria-label="Close">${ico('x')}</button></div>
    <p class="hint">If you've logged this problem before, choose it from the matches. It's then counted as another attempt and the gap is tracked.</p>${logForm(null)}`;
  $('#dclose', drawer).onclick = () => closeDrawer();
  wireLogForm(null, r => { openProblem(r.id); loadProblems(); loadHeat(); refreshStats(); });
}

async function openProblem(id) {
  let p;
  try { p = await api('GET', `/api/problems/${id}`); } catch (e) { return toast(e.message); }
  if (p.error) return toast(p.error);
  drawer.hidden = false; scrim.hidden = false;
  const atts = [...p.attempts].reverse();
  drawer.innerHTML = `
    <div class="top">
      <div class="row">${platChip(p.platform)}${p.difficulty ? `<span class="diff ${esc(p.difficulty.toLowerCase())}">${esc(p.difficulty)}</span>` : ''}
        ${p.url ? `<a class="icon-btn" href="${esc(p.url)}" target="_blank" rel="noopener" aria-label="Open problem">${ico('link', 'sm')}</a>` : ''}</div>
      <button class="icon-btn" id="dclose" aria-label="Close">${ico('x')}</button>
    </div>
    <input class="ptitle-edit" id="pt-title" value="${esc(p.title)}" aria-label="Problem title">
    <div class="pstat">
      <div><b>${p.attempts_count}</b><span>attempts</span></div>
      <div><b>${p.times_solved}</b><span>solved</span></div>
      <div><b>${p.days_since ?? '-'}</b><span>days since last</span></div>
      <div class="${p.is_due ? 'hot' : ''}"><b>${esc(dueLabel(p.due_at) || '-')}</b><span>next revisit</span></div>
    </div>
    ${p.gaps_days.length ? `<div class="field"><label>Gaps between attempts</label><div class="gapline">${gapStrip(p, 12)}</div></div>` : ''}
    <div class="row" style="margin:14px 0 4px"><button class="btn teal" id="again">${ico('plus', 'sm')}Log another solve</button></div>
    <div id="againbox"></div>
    <h2>Doubts${p.doubts.filter(d => !d.resolved).length ? ` · ${p.doubts.filter(d => !d.resolved).length} open` : ''}</h2>
    <div class="doubts">${p.doubts.map(d => `
      <div class="doubt ${d.resolved ? 'done' : ''}" data-did="${d.id}">
        <button class="check" aria-label="${d.resolved ? 'Mark as not understood' : 'Mark understood'}" aria-pressed="${!!d.resolved}"><span class="ring">${d.resolved ? ico('check', 'sm') : ''}</span></button>
        <div class="dbody"><div class="dtext">${esc(d.text)}</div>
          ${d.explanation ? `<div class="explain">${esc(d.explanation)}</div>` : ''}
        </div>
        ${settings.has_key ? `<button class="btn ghost sm" data-explain>${ico('sparkle', 'sm')}${d.explanation ? 'Again' : 'Explain'}</button>` : ''}
        <button class="icon-btn" data-ddel aria-label="Delete doubt">${ico('trash', 'sm')}</button>
      </div>`).join('') || '<p class="hint">Nothing unclear logged for this one.</p>'}
      <form class="doubt-add" id="doubtadd"><input class="input" id="dnew" placeholder="Add something you don't understand"><button class="btn" type="submit">Add</button></form>
    </div>
    <h2>Attempts</h2>
    <div class="timeline">${atts.map(a => `
      <div class="att" data-aid="${a.id}">
        <div class="att-head"><b>${ordinal(a.n)}</b><span>${fmtDate(a.solved_at)}</span>
          ${a.gap_days == null ? '<span class="gapchip first">first time</span>' : a.gap_days === 0 ? '<span class="gapchip">same day</span>' : `<span class="gapchip">+${days(a.gap_days)}</span>`}
          <span class="res ${a.result}">${RESULT_L[a.result]}</span><span class="rate ${a.rating}">${RATING_L[a.rating]}</span>
          ${a.minutes ? `<span class="hint">${ico('clock', 'sm')} ${a.minutes} min</span>` : ''}
          <button class="icon-btn" data-adel aria-label="Delete this attempt" style="margin-left:auto">${ico('trash', 'sm')}</button></div>
        ${a.note ? `<p class="att-note">${esc(a.note)}</p>` : ''}
        ${a.media.length ? `<div class="gallery">${a.media.map(m => `<div class="gimg wide"><a href="${m.url}" target="_blank" rel="noopener"><img src="${m.url}" alt="Screenshot of attempt ${a.n}"></a></div>`).join('')}</div>` : ''}
      </div>`).join('')}</div>
    <div class="field"><label for="pt-tags">Tags</label><input id="pt-tags" class="input" data-pf="tags" data-list value="${esc(p.tags.join(', '))}" placeholder="array, hash map"></div>
    <div class="row2"><div class="field"><label for="pt-plat">Where</label><select id="pt-plat" data-pf="platform">${Object.entries(PLAT).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
      <div class="field"><label for="pt-diff">Difficulty</label><input id="pt-diff" class="input" data-pf="difficulty" value="${esc(p.difficulty)}" placeholder="Easy / Medium / Hard"></div></div>
    <div class="field"><label for="pt-url">Link</label><input id="pt-url" class="input" data-pf="url" value="${esc(p.url)}" placeholder="https://"></div>
    <div class="field"><label for="pt-notes">Notes</label><textarea id="pt-notes" data-pf="notes" placeholder="Pattern, key insight">${esc(p.notes)}</textarea></div>
    <div class="row" style="margin-top:18px"><button class="btn ghost danger" id="pdel">${ico('trash', 'sm')}Delete problem</button></div>
    <p class="hint" style="margin-top:12px">First solved ${fmtDate(p.first_solved)} · changes save automatically</p>`;
  const reload = () => { openProblem(p.id); if ($('#plist')) { loadProblems(); loadHeat(); } refreshStats(); };
  $('#pt-plat', drawer).value = p.platform;
  $('#dclose', drawer).onclick = () => closeDrawer();
  const saveField = async (f, v) => { await api('PUT', `/api/problems/${p.id}`, { [f]: v }); toast('Saved'); if ($('#plist')) loadProblems(); };
  $('#pt-title', drawer).onchange = e => e.target.value.trim() && saveField('title', e.target.value.trim()).catch(err => toast(err.message));
  $$('[data-pf]', drawer).forEach(el => el.addEventListener('change', () =>
    saveField(el.dataset.pf, el.hasAttribute('data-list') ? el.value.split(',').map(s => s.trim()).filter(Boolean) : el.value)));
  $('#again', drawer).onclick = e => {
    e.currentTarget.hidden = true;
    $('#againbox', drawer).innerHTML = logForm(p);
    wireLogForm(p, reload);
  };
  $$('.doubt', drawer).forEach(row => {
    const did = row.dataset.did;
    $('.check', row).onclick = async () => { await api('PUT', `/api/doubts/${did}`, { resolved: !row.classList.contains('done') }); reload(); };
    $('[data-ddel]', row).onclick = async () => { await api('DELETE', `/api/doubts/${did}`); reload(); };
    const ex = $('[data-explain]', row);
    if (ex) ex.onclick = async () => {
      ex.disabled = true; ex.lastChild.textContent = 'Thinking…';
      try { await api('POST', `/api/doubts/${did}/explain`); reload(); } catch (err) { toast(err.message, 4000); ex.disabled = false; ex.lastChild.textContent = 'Explain'; }
    };
  });
  $('#doubtadd', drawer).onsubmit = async e => {
    e.preventDefault(); const v = $('#dnew', drawer).value.trim(); if (!v) return;
    await api('POST', `/api/problems/${p.id}/doubts`, { text: v }); reload();
  };
  $$('[data-adel]', drawer).forEach(b => b.onclick = async () => {
    if (!confirm('Delete this attempt and its screenshots?')) return;
    await api('DELETE', `/api/attempts/${b.closest('.att').dataset.aid}`); reload();
  });
  $('#pdel', drawer).onclick = async () => {
    if (!confirm(`Delete “${p.title}” with all ${p.attempts_count} attempts and screenshots?`)) return;
    await api('DELETE', `/api/problems/${p.id}`); closeDrawer(); toast('Deleted'); if ($('#plist')) { loadProblems(); loadHeat(); } refreshStats();
  };
  if (!location.hash.startsWith('#problem/')) history.replaceState(null, '', `#problem/${p.id}`);
}

// ---------------------------------------------------------------- review
async function viewReview() {
  let queue = await api('GET', '/api/words?due=1&sort=due&limit=50');
  let practice = false, i = 0, shown = false;
  const render = () => {
    if (i >= queue.length) {
      main.innerHTML = `<div class="head"><h1>Review</h1></div><div class="flash"><div class="empty" style="padding:24px 0">
        <div class="art"><i></i><i></i></div><b>${queue.length ? 'Session complete' : 'Nothing due right now'}</b>
        <p>Words come back on a spaced-repetition schedule.</p>
        <button class="btn primary" id="practice">${ico('play', 'sm')}Practice 10 random words</button></div></div>`;
      $('#practice').onclick = async () => {
        const all = await api('GET', '/api/words?limit=500');
        if (!all.length) return toast('Save a few words first');
        queue = all.sort(() => Math.random() - 0.5).slice(0, 10); practice = true; i = 0; shown = false; render();
      };
      refreshStats(); return;
    }
    const w = queue[i]; const s = w.latest_context?.sentence;
    main.innerHTML = `<div class="head"><h1>Review<span class="count">${i + 1} / ${queue.length}${practice ? ' · practice' : ''}</span></h1></div>
      <div class="progress" aria-hidden="true"><i style="width:${(i / queue.length) * 100}%"></i></div>
      <div class="flash">
        <p class="term ${isLong(w.word) ? 'long' : ''}">${esc(w.word)}</p>
        ${s ? `<div class="quote">${highlight(s, w.word)}</div>` : ''}
        ${shown ? `<div class="back"><div class="meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">${esc(w.ipa)}</span>` : ''}</div>
          <p class="meaning" style="font:18px/1.5 var(--serif)">${esc(w.meaning || 'No meaning yet')}</p>
          ${w.simple ? `<p class="hint">${esc(w.simple)}</p>` : ''}</div>
          <div class="grades">
            <button class="btn" data-g="again">Again <kbd>1</kbd></button><button class="btn" data-g="hard">Hard <kbd>2</kbd></button>
            <button class="btn primary" data-g="good">Good <kbd>3</kbd></button><button class="btn" data-g="easy">Easy <kbd>4</kbd></button>
          </div>`
        : `<div class="grades"><button class="btn primary" id="show">Show meaning <kbd>Space</kbd></button>
            <button class="icon-btn" id="say" aria-label="Pronounce">${ico('volume')}</button></div>`}
      </div>`;
    if (!shown) { $('#show').onclick = () => { shown = true; render(); }; $('#say').onclick = () => speak(w.word); $('#show').focus(); }
    else { $$('[data-g]', main).forEach(b => b.onclick = () => grade(b.dataset.g)); $('[data-g="good"]', main).focus(); }
  };
  const grade = async g => { await api('POST', `/api/words/${queue[i].id}/review`, { grade: g }); i++; shown = false; render(); };
  document.onkeydown = e => {
    if (e.target.matches('input,textarea,select')) return;
    if (!shown && e.key === ' ' && i < queue.length) { e.preventDefault(); shown = true; render(); }
    else if (shown && ['1', '2', '3', '4'].includes(e.key)) grade(['again', 'hard', 'good', 'easy'][+e.key - 1]);
  };
  render();
}

// ---------------------------------------------------------------- flashcards (game: flip, then "Know it" / "Still learning")
const fcOpts = { deck: '', size: 10 };
async function viewFlashcards() {
  let all = [], deck = [], i = 0, flipped = false, known = new Set(), learning = new Set(), round = 1;
  const setup = async () => {
    main.innerHTML = `<div class="head"><h1>Flashcards</h1></div>
      <div class="fc-setup">
        <div class="field"><label>Cards from</label><div class="seg" role="group" aria-label="Deck">
          ${[['', 'All words'], ['due', 'Due'], ['new', 'New'], ['learning', 'Learning']].map(([v, l]) => `<button data-d="${v}" aria-pressed="${fcOpts.deck === v}">${l}</button>`).join('')}</div></div>
        <div class="field"><label>How many</label><div class="seg" role="group" aria-label="Deck size">
          ${[[10, '10'], [20, '20'], [0, 'All']].map(([v, l]) => `<button data-n="${v}" aria-pressed="${fcOpts.size === v}">${l}</button>`).join('')}</div></div>
        <button class="btn primary" id="fcgo">${ico('play', 'sm')}Start</button>
        <p class="hint" id="fcmsg"></p>
      </div>`;
    $$('[data-d]', main).forEach(b => b.onclick = () => { fcOpts.deck = b.dataset.d; setup(); });
    $$('[data-n]', main).forEach(b => b.onclick = () => { fcOpts.size = +b.dataset.n; setup(); });
    $('#fcgo').onclick = start; $('#fcgo').focus();
  };
  const start = async () => {
    const p = new URLSearchParams({ limit: 500 });
    if (fcOpts.deck === 'due') { p.set('due', '1'); p.set('sort', 'due'); } else if (fcOpts.deck) p.set('mastery', fcOpts.deck);
    all = (await api('GET', '/api/words?' + p)).filter(w => w.meaning);
    if (!all.length) { $('#fcmsg').textContent = 'No words with meanings in this deck yet.'; return; }
    all.sort(() => Math.random() - 0.5);
    deck = fcOpts.size ? all.slice(0, fcOpts.size) : all;
    i = 0; flipped = false; known = new Set(); learning = new Set(); round = 1; render();
  };
  const card = () => {
    const w = deck[i], s = w.latest_context?.sentence;
    return `<div class="fc-stage">
      <button class="fc-card ${flipped ? 'flipped' : ''}" id="fccard" aria-label="${flipped ? 'Meaning shown. Click to see the word' : 'Click to see the meaning'}">
        <span class="fc-inner">
          <span class="fc-face fc-front">
            <span class="fc-tag">Term</span>
            <span class="term ${isLong(w.word) ? 'long' : ''}">${esc(w.word)}</span>
            ${w.ipa ? `<span class="ipa">${esc(w.ipa)}</span>` : ''}
            <span class="fc-tip">Click or press Space to flip</span>
          </span>
          <span class="fc-face fc-back">
            <span class="fc-tag">${w.pos ? esc(w.pos) : 'Meaning'}</span>
            <span class="fc-def">${esc(w.meaning)}</span>
            ${w.simple ? `<span class="hint">${esc(w.simple)}</span>` : ''}
            ${s ? `<span class="quote">${highlight(s, w.word)}</span>` : ''}
          </span>
        </span>
      </button></div>`;
  };
  const render = () => {
    if (i >= deck.length) return finish();
    main.innerHTML = `<div class="head"><h1>Flashcards<span class="count">${round > 1 ? `Round ${round}` : ''}</span></h1>
        <div class="row"><button class="icon-btn" id="fcsay" aria-label="Pronounce">${ico('volume')}</button>
          <button class="icon-btn" id="fcshuf" aria-label="Shuffle remaining">${ico('shuffle')}</button>
          <button class="btn ghost sm" id="fcquit">${ico('x', 'sm')}End</button></div></div>
      <div class="fc-bar"><span class="fc-pill bad">${ico('x', 'sm')}${learning.size}</span>
        <span class="fc-pos">${i + 1} / ${deck.length}</span>
        <span class="fc-pill good">${known.size}${ico('check', 'sm')}</span></div>
      <div class="progress" aria-hidden="true"><i style="width:${(i / deck.length) * 100}%"></i></div>
      ${card()}
      <div class="fc-actions">
        <button class="icon-btn" id="fcback" aria-label="Previous card" ${i ? '' : 'disabled'}>${ico('arrowL')}</button>
        <button class="btn fc-no" data-a="learning">${ico('x', 'sm')}Still learning <kbd>1</kbd></button>
        <button class="btn fc-yes" data-a="known">${ico('check', 'sm')}Know it <kbd>2</kbd></button>
      </div>`;
    $('#fccard').onclick = flip;
    $('#fcsay').onclick = () => speak(deck[i].word);
    $('#fcshuf').onclick = () => { const rest = deck.slice(i).sort(() => Math.random() - 0.5); deck = deck.slice(0, i).concat(rest); flipped = false; render(); };
    $('#fcquit').onclick = finish;
    $('#fcback').onclick = back;
    $$('[data-a]', main).forEach(b => b.onclick = () => answer(b.dataset.a));
  };
  const flip = () => { flipped = !flipped; const c = $('#fccard'); c.classList.toggle('flipped', flipped); };
  const answer = a => {
    const id = deck[i].id; known.delete(id); learning.delete(id);
    (a === 'known' ? known : learning).add(id);
    const c = $('#fccard'); c.classList.add(a === 'known' ? 'out-right' : 'out-left');
    setTimeout(() => { i++; flipped = false; render(); }, 220);
  };
  const back = () => { if (!i) return; i--; flipped = false; render(); };
  const finish = () => {
    const seen = known.size + learning.size, pct = seen ? Math.round((known.size / seen) * 100) : 0;
    const missed = deck.filter(w => learning.has(w.id));
    main.innerHTML = `<div class="head"><h1>Flashcards</h1></div>
      <div class="flash fc-done">
        <div class="fc-ring" style="--p:${pct}"><span>${pct}%</span></div>
        <b class="fc-big">${pct === 100 && seen ? 'Perfect round!' : pct >= 70 ? 'Nice work' : seen ? 'Keep going' : 'No cards answered'}</b>
        <p class="hint">${known.size} known · ${learning.size} still learning${seen < deck.length ? ` · ${deck.length - seen} skipped` : ''}</p>
        ${missed.length ? `<div class="fc-missed">${missed.map(w => `<span>${esc(w.word)}</span>`).join('')}</div>` : ''}
        <div class="grades">
          ${missed.length ? `<button class="btn primary" id="fcmiss">${ico('repeat', 'sm')}Study ${missed.length} missed</button>` : ''}
          <button class="btn ${missed.length ? '' : 'primary'}" id="fcnew">${ico('shuffle', 'sm')}New round</button>
          <button class="btn ghost" id="fcset">${ico('sliders', 'sm')}Change deck</button>
        </div>
      </div>`;
    if (missed.length) $('#fcmiss').onclick = () => { deck = missed.sort(() => Math.random() - 0.5); i = 0; flipped = false; known = new Set(); learning = new Set(); round++; render(); };
    $('#fcnew').onclick = start; $('#fcset').onclick = setup;
    ($('#fcmiss') || $('#fcnew')).focus();
  };
  document.onkeydown = e => {
    if (e.target.matches('input,textarea,select') || !$('#fccard')) return;
    if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); flip(); }
    else if (e.key === '1') answer('learning');
    else if (e.key === '2') answer('known');
    else if (e.key === 'ArrowLeft') back();
  };
  setup();
}

// ---------------------------------------------------------------- digests
async function viewDigests() {
  const [digests, tasks] = await Promise.all([api('GET', '/api/digests'), api('GET', '/api/schedule').catch(() => [])]);
  main.innerHTML = `<div class="head"><h1>Digests</h1>
      <button class="btn primary" id="runnow">${ico('sparkle', 'sm')}Write one now</button></div>
    <p class="hint" style="margin:-8px 0 20px">${tasks.length
      ? `Claude Code emails these to ${esc(settings.digest_email || 'you')} · ` + tasks.map(t => `next ${fmtDate(t.next)}`).join(' · ')
      : 'Not scheduled yet. Set times in Settings.'}</p>
    ${digests.length ? digests.map((d, k) => `<details class="digest" ${k === 0 ? 'open' : ''}><summary>${ico('mail', 'sm')}${esc(d.period)} digest · ${fmtDate(d.created_at)}</summary><div class="md">${md(d.content_md)}</div></details>`).join('')
      : `<div class="empty"><div class="art"><i></i><i></i></div><b>No digests yet</b>Claude Code writes them on your schedule.</div>`}`;
  $('#runnow').onclick = async e => {
    e.currentTarget.disabled = true;
    await api('POST', '/api/digest/run'); toast('Claude Code is writing your digest — it will show up here shortly', 4500);
  };
}

// ---------------------------------------------------------------- stats
async function viewStats() {
  const s = await api('GET', '/api/stats');
  const m = s.mastery || {};
  const tile = (n, l, i) => `<div class="tile"><div class="n">${n}</div><div class="l">${i ? ico(i, 'sm') : ''}${l}</div></div>`;
  main.innerHTML = `<div class="head"><h1>Stats</h1></div>
    <div class="tiles">
      ${tile(s.total, 'saved')}${tile(s.today, 'today')}${tile(s.week, 'last 7 days')}${tile(s.streak, 'day streak', 'flame')}
      ${tile(s.due, 'due for review', 'repeat')}${tile(s.notes_open, 'open notes', 'note')}
    </div>
    <h2>Progress</h2>
    <div class="tiles">${tile(m.new || 0, 'new')}${tile(m.learning || 0, 'learning')}${tile(m.known || 0, 'known')}</div>
    ${s.sources.length ? `<h2>Top sources</h2><table class="table">${s.sources.map(r => `<tr><td>${esc(r.source)}</td><td class="num">${r.c}</td></tr>`).join('')}</table>` : ''}`;
}

// ---------------------------------------------------------------- settings
async function viewSettings() {
  settings = await api('GET', '/api/settings');
  const s = settings;
  main.innerHTML = `<div class="settings"><div class="head"><h1>Settings</h1></div>
    <a class="fc-launch" href="#flashcards">
      <span class="fc-launch-art" aria-hidden="true"><i></i><i></i><i></i></span>
      <span><b>Flashcards</b><small>Flip through your saved words. Tap a card to see the meaning.</small></span>
      <span class="btn primary sm">${ico('play', 'sm')}Play</span>
    </a>
    <section><h2>${ico('key', 'sm')}Gemini</h2>
      <div class="field"><label for="key">API key</label><input class="input" id="key" type="password" placeholder="Paste your free key from aistudio.google.com/apikey" value="${esc(s.gemini_api_key)}"></div>
      <div class="row"><button class="btn" id="test">Test key</button><span id="keymsg" class="hint" role="status"></span></div>
      <div class="field"><label for="model">Model</label><select id="model" data-s="gemini_model">
          <option value="auto">Auto — fastest available</option>${s.gemini_model && s.gemini_model !== 'auto' ? `<option>${esc(s.gemini_model)}</option>` : ''}</select>
        <p class="hint">Auto uses quick “lite” models and switches to another one if Google says a model is busy or retired.${s.gemini_last_good ? ` Last used: ${esc(s.gemini_last_good)}.` : ''}</p></div>
      <div class="field"><label for="lang">Explain in</label><input id="lang" class="input" data-s="language" value="${esc(s.language)}"></div>
    </section>
    <section><h2>${ico('keyboard', 'sm')}Island</h2>
      <div class="field"><label for="hk">Capture shortcut</label><input id="hk" class="input" data-s="hotkey" value="${esc(s.hotkey)}"></div>
      <div class="field"><label for="vhk">Voice capture shortcut</label><input id="vhk" class="input" data-s="voice_hotkey" value="${esc(s.voice_hotkey)}"></div>
      <label class="switch"><input type="checkbox" data-sw="grab_selection" ${s.grab_selection !== '0' ? 'checked' : ''}> Grab selected text without copying</label>
      <p class="hint" style="margin:-4px 0 8px 52px">Never used in terminals or code editors, where Ctrl+C would stop a running program.</p>
      ${s.has_claude ? `<label class="switch"><input type="checkbox" data-sw="calendar_default" ${s.calendar_default === '1' ? 'checked' : ''}> Add reminders to Google Calendar</label>` : ''}
      ${s.has_forge ? `<div class="field"><label for="phk">Log a problem shortcut</label><input id="phk" class="input" data-s="problem_hotkey" value="${esc(s.problem_hotkey || 'Ctrl+Alt+P')}"></div>` : ''}
      <div class="field"><label for="nhk">Quick note shortcut</label><input id="nhk" class="input" data-s="note_hotkey" value="${esc(s.note_hotkey)}">
        <p class="hint">Examples: Ctrl+Shift+Space, Ctrl+Alt+N, Win+Shift+D. Restart the island to apply (tray icon → Quit, then start.cmd).</p></div>
      <div class="field"><label for="im">Resting island</label><select id="im" data-s="island_mode"><option value="always">Always visible</option><option value="autohide">Hidden until a shortcut</option></select></div>
      <div class="field"><label for="th">Vault theme</label><select id="th" data-s="theme"><option value="system">Match Windows</option><option value="dark">Dark</option><option value="light">Light</option></select></div>
      <label class="switch"><input type="checkbox" id="startup" ${s.launch_at_startup === '1' ? 'checked' : ''}> Start WordVault with Windows</label>
    </section>
    ${s.has_claude ? `<section><h2>${ico('mail', 'sm')}Claude Code digests</h2>
      <div class="field"><label for="em">Email to</label><input id="em" class="input" data-s="digest_email" type="email" value="${esc(s.digest_email)}"></div>
      <div class="field"><label for="times">Times (24h, comma separated)</label><input class="input" id="times" value="${esc(s.digest_times)}"></div>
      <div class="row"><button class="btn primary" id="sched">${ico('clock', 'sm')}Apply schedule</button><span id="schedmsg" class="hint" role="status"></span></div>
      <p class="hint">Windows Task Scheduler runs Claude Code with the WordVault tools and your Gmail connector. Missed runs happen when the PC wakes.</p>
    </section>` : ''}
    <section><h2>${ico('bell', 'sm')}Morning Word Story (phone)</h2>
      <p class="hint">Every morning your phone gets a short story that uses 10 of your words, with their meanings. Install the free <b>ntfy</b> app (Play Store / App Store), tap <b>+</b>, and subscribe to the topic below. The story is queued the evening before, so it arrives even when this PC is off.</p>
      <div class="field"><label for="ntopic">ntfy topic (keep it secret: anyone with the name can read it)</label>
        <div class="row"><input class="input" id="ntopic" data-s="ntfy_topic" value="${esc(s.ntfy_topic || '')}" placeholder="wordvault-…" style="flex:1"><button class="btn" id="ngen">Generate</button></div></div>
      <div class="field"><label for="stime">Arrives at (24h)</label><input class="input" id="stime" data-s="story_time" value="${esc(s.story_time || '07:00')}"></div>
      <label class="switch"><input type="checkbox" id="sen" ${s.story_enabled === '1' ? 'checked' : ''}> Send me a story every morning</label>
      <div class="row"><button class="btn" id="stest">${ico('play', 'sm')}Send test now</button><span id="smsg" class="hint" role="status"></span></div>
    </section>
    <section><h2>${ico('download', 'sm')}Export &amp; backup</h2>
      <div class="row">
        <a class="btn" href="/api/export/csv">CSV</a><a class="btn" href="/api/export/anki">Anki</a>
        <a class="btn" href="/api/export/md">Markdown</a><a class="btn" href="/api/export/json">JSON backup</a>
        <label class="btn">${ico('upload', 'sm')}Import<input type="file" id="imp" accept=".json" hidden></label>
      </div>
    </section>
    <section><h2>${ico('sparkle', 'sm')}Updates</h2>
      <p class="hint">You have WordVault ${esc(s.version || '')}. Updating keeps all your words and settings.</p>
      <div class="row"><button class="btn" id="upchk">Check for updates</button><span id="upmsg" class="hint" role="status"></span></div>
    </section></div>`;
  $$('select[data-s]', main).forEach(el => { el.value = s[el.dataset.s] || el.value; });
  const save = async obj => { settings = await api('POST', '/api/settings', obj); applyTheme(settings.theme); toast('Saved'); };
  $$('[data-s]', main).forEach(el => el.addEventListener('change', () => save({ [el.dataset.s]: el.value })));
  $('#key').addEventListener('change', e => save({ gemini_api_key: e.target.value.trim() }));
  $$('[data-sw]', main).forEach(el => el.addEventListener('change', () => save({ [el.dataset.sw]: el.checked ? '1' : '0' })));
  $('#startup').addEventListener('change', e => save({ launch_at_startup: e.target.checked ? '1' : '0' }).catch(err => toast(err.message)));
  $('#test').onclick = async () => {
    const msg = $('#keymsg'); msg.className = 'hint'; msg.textContent = 'Checking…';
    try {
      const k = $('#key').value.trim();
      const r = await api('POST', '/api/gemini/test', { key: k });
      if (k && !k.startsWith('•')) await save({ gemini_api_key: k });
      msg.className = 'hint ok'; msg.textContent = `Key works · ${r.models.length} models available`;
      const sel = $('#model'); let cur = settings.gemini_model || 'auto';
      if (cur !== 'auto' && !r.models.includes(cur)) { cur = 'auto'; await save({ gemini_model: 'auto' }); }
      sel.innerHTML = `<option value="auto" ${cur === 'auto' ? 'selected' : ''}>Auto — fastest available</option>` +
        r.models.map(m => `<option ${m === cur ? 'selected' : ''}>${esc(m)}</option>`).join('');
    } catch (e) { msg.className = 'hint err'; msg.textContent = e.message; }
  };
  $('#upchk').onclick = async e => {
    const btn = e.currentTarget, msg = $('#upmsg');
    if (btn.dataset.go) {
      btn.disabled = true; msg.className = 'hint'; msg.textContent = 'Updating… WordVault will close and open again in about a minute.';
      try { await api('POST', '/api/update'); } catch (err) { msg.className = 'hint err'; msg.textContent = err.message; btn.disabled = false; }
      return;
    }
    msg.className = 'hint'; msg.textContent = 'Checking…';
    try {
      const r = await api('GET', '/api/update');
      if (!r.available) { msg.className = 'hint ok'; msg.textContent = `You're up to date (${r.current})`; return; }
      msg.className = 'hint ok'; msg.textContent = `Version ${r.latest} is ready`;
      btn.dataset.go = '1'; btn.className = 'btn primary'; btn.textContent = `Update to ${r.latest}`;
    } catch (err) { msg.className = 'hint err'; msg.textContent = err.message; }
  };
  $('#sched')?.addEventListener('click', async () => {
    const msg = $('#schedmsg'); msg.className = 'hint'; msg.textContent = 'Scheduling…';
    try { const r = await api('POST', '/api/schedule', { times: $('#times').value }); msg.className = 'hint ok'; msg.textContent = r.applied.length ? `Daily at ${r.applied.join(', ')}` : 'Schedule cleared'; }
    catch (e) { msg.className = 'hint err'; msg.textContent = e.message; }
  });
  $('#ngen').onclick = async () => {
    const hex = [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
    $('#ntopic').value = `wordvault-${hex}`;
    await save({ ntfy_topic: $('#ntopic').value });
  };
  const smsg = (t, cls = '') => { const m = $('#smsg'); m.className = 'hint ' + cls; m.textContent = t; };
  $('#sen').onchange = async e => {
    if (e.target.checked && !$('#ntopic').value.trim()) { e.target.checked = false; return smsg('Set a topic first', 'err'); }
    smsg(e.target.checked ? 'Scheduling and writing the next story…' : 'Turning off…');
    try {
      const r = await api('POST', '/api/story/schedule', { on: e.target.checked });
      if (!r.on) return smsg('Morning story off');
      const err = (r.queued || []).find(x => x.error);
      const next = (r.queued || []).filter(x => x.when).map(x => `${x.forDate}: ${x.when}`).join(' · ');
      smsg(err ? `Scheduled, but writing failed: ${err.error}` : `On${next ? ' · ' + next : ''}`, err ? 'err' : 'ok');
    } catch (err) { smsg(err.message, 'err'); }
  };
  $('#stest').onclick = async () => {
    smsg('Writing a story…');
    try { const r = await api('POST', '/api/story/test'); smsg(`Sent “${r.title}” · check your phone`, 'ok'); }
    catch (err) { smsg(err.message, 'err'); }
  };
  $('#imp').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const r = await api('POST', '/api/import', JSON.parse(await f.text())); toast(`Imported ${r.added} new, ${r.merged} merged`); refreshStats(); }
    catch (err) { toast('Import failed: ' + err.message, 4000); }
  };
}

// ---------------------------------------------------------------- boot
(async () => {
  try { settings = await api('GET', '/api/settings'); applyTheme(settings.theme); } catch {}
  if (settings.version && !settings.has_key && !location.hash) history.replaceState(null, '', '#welcome');
  await refreshStats();
  route();
  setInterval(() => {
    refreshStats();
    if (document.activeElement && document.activeElement.matches('input,textarea,[contenteditable="plaintext-only"]')) return;
    if (!drawer.hidden) return;
    if (currentTab === 'words' && $('#list')) loadWords();
    if (currentTab === 'notes' && $('#nlist')) loadNotes();
    if (currentTab === 'problems' && $('#plist')) loadProblems();
  }, 15000);
})();
