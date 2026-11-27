// Gemini REST client (free-tier friendly). No SDK needed.
import fs from 'node:fs';
import { getSettings, setSettings, getMedia, mediaPath } from './db.mjs';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    lemma: { type: 'STRING', description: 'for a single word: dictionary base form, lowercase ("running" -> "run"). For a phrase, idiom or sentence: the whole text, lowercase, unchanged' },
    pos: { type: 'STRING', description: 'short type: noun, verb, adj., adv., phrase, idiom, phrasal verb, proverb, or sentence' },
    ipa: { type: 'STRING', description: 'IPA pronunciation between slashes for words and short phrases (max 5 words); empty string for longer text' },
    meaning: { type: 'STRING', description: 'what it means, in the simplest everyday words a 10-year-old knows. No jargon, no hard words, never use the word itself to explain it. Max 15 words for a word/phrase; max 30 words for a sentence' },
    meaning_in_context: { type: 'STRING', description: 'what it means in the given sentence, in simple words, max 20 words; empty string if no sentence' },
    simple: { type: 'STRING', description: 'a tiny everyday picture or comparison that makes it click (e.g. "Like a soap bubble: here one second, gone the next."), max 18 words' },
    synonyms: { type: 'ARRAY', items: { type: 'STRING' }, description: 'up to 5' },
    antonyms: { type: 'ARRAY', items: { type: 'STRING' }, description: 'up to 3, may be empty' },
    examples: { type: 'ARRAY', items: { type: 'STRING' }, description: '3 short, natural example sentences (max 14 words each) from everyday life, each using the exact word/phrase in a different situation' },
    image_query: { type: 'STRING', description: '2-4 word web image search phrase for a photo that SHOWS the meaning. For concrete things, the thing itself ("golden retriever"). For abstract words, a concrete scene ("ephemeral" -> "soap bubble popping", "jubilant" -> "people celebrating victory"). Return "none" if no photo could clearly show it (most adverbs, words about amount, degree or manner, grammar words, very abstract terms)' },
  },
  required: ['lemma', 'pos', 'ipa', 'meaning', 'meaning_in_context', 'simple', 'synonyms', 'antonyms', 'examples', 'image_query'],
};

export class GeminiError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function call(model, key, body, timeoutMs = 12000) {
  const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try { msg = JSON.parse(text).error?.message || text; } catch {}
    throw new GeminiError(msg.slice(0, 300), res.status);
  }
  return JSON.parse(text);
}

export async function listModels(key = getSettings().gemini_api_key) {
  if (!key) throw new GeminiError('No Gemini API key set', 401);
  const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000) });
  const j = await res.json();
  if (!res.ok) throw new GeminiError(j.error?.message || 'Key check failed', res.status);
  return (j.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace(/^models\//, ''))
    .filter(n => /gemini/.test(n) && !/(image|tts|audio|live|embedding|vision|thinking-exp|robotics|computer)/.test(n));
}

// Short dictionary answers don't need a big model. Lite models answer in ~1s on the free tier,
// while the newest full Flash models are often overloaded (503) or slow (thinking). Order = preference.
const PREFERRED = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-flash-latest'];

/** Ordered fallback list of models this key can use. */
export function rankModels(models) {
  const score = n => {
    const i = PREFERRED.indexOf(n); if (i >= 0) return 1000 - i * 10;
    const v = parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
    return (/flash/.test(n) ? 200 : 0) + (/lite/.test(n) ? 100 : 0) + v - (/(preview|exp)/.test(n) ? 50 : 0) - (/pro|omni|transcribe|nano|argon|customtools/.test(n) ? 500 : 0);
  };
  return [...models].sort((a, b) => score(b) - score(a)).filter(n => !/pro|omni|transcribe|nano|argon|customtools/.test(n));
}
export const pickDefaultModel = models => rankModels(models)[0];

let modelCache = { at: 0, key: '', list: [] };
async function availableModels(key) {
  if (modelCache.key === key && Date.now() - modelCache.at < 3600e3 && modelCache.list.length) return modelCache.list;
  const list = rankModels(await listModels(key));
  modelCache = { at: Date.now(), key, list };
  return list;
}

function friendly(e) {
  if (!e) return new GeminiError('Gemini did not respond', 502);
  const m = String(e.message || '');
  let msg = m;
  if (e.name === 'TimeoutError' || /aborted due to timeout/i.test(m)) msg = 'Gemini is slow right now — will retry automatically';
  else if (e.status === 503 || /high demand|overloaded/i.test(m)) msg = 'Gemini is busy right now — will retry automatically';
  else if (e.status === 429) msg = 'Free-tier limit reached for now — will retry automatically';
  else if (e.status === 401 || e.status === 403 || /api key/i.test(m)) msg = 'Gemini rejected the API key — check it in Settings';
  const err = new GeminiError(msg, e.status || (e.name === 'TimeoutError' ? 504 : 502));
  err.name = e.name === 'TimeoutError' ? 'TimeoutError' : 'GeminiError';
  return err;
}

function requireKey() {
  const s = getSettings();
  if (!s.gemini_api_key) throw new GeminiError('No Gemini API key set — add it in Vault → Settings', 401);
  return s;
}

/** Run a generateContent body against the text model chain with fallbacks. Returns the response text. */
async function generate(body, timeoutMs = 12000) {
  const s = requireKey();
  // Candidates: the model that worked last (or the user's pick) first, then the ranked fallbacks.
  const chosen = s.gemini_model && s.gemini_model !== 'auto' ? s.gemini_model : '';
  let candidates = [];
  try { candidates = await availableModels(s.gemini_api_key); } catch (e) { if (e.status === 400 || e.status === 401 || e.status === 403) throw friendly(e); }
  const last = s.gemini_last_good || '';
  const order = [...new Set([chosen, chosen ? '' : last, ...candidates, ...PREFERRED].filter(Boolean))].slice(0, 3);
  let out, lastErr;
  for (const model of order) {
    try {
      out = await call(model, s.gemini_api_key, body, timeoutMs);
      if (model !== last) setSettings({ gemini_last_good: model });
      break;
    } catch (e) {
      lastErr = e;
      // bad key -> stop; overloaded / retired / rate-limited / slow -> try the next model
      if (e.status === 401 || e.status === 403 || (e.status === 400 && /api key/i.test(e.message))) throw friendly(e);
    }
  }
  if (!out) throw friendly(lastErr);
  return out.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
}

/** Inline image parts for pasted media ids (max 3, ~4 MB each). */
export function imageParts(ids = []) {
  const parts = [];
  for (const id of (ids || []).slice(0, 3)) {
    const m = getMedia(id); if (!m || !m.mime.startsWith('image/')) continue;
    try {
      const buf = fs.readFileSync(mediaPath(m));
      if (buf.length > 4e6) continue;
      parts.push({ inlineData: { mimeType: m.mime, data: buf.toString('base64') } });
    } catch {}
  }
  return parts;
}

export async function enrich(word, sentence = '', media = []) {
  const s = requireKey();
  const imgs = imageParts(media);
  const text = await generate({
    systemInstruction: { parts: [{ text: `You are a learner's dictionary that explains things as simply as possible: short sentences, common words, no jargon. Write all explanations in ${s.language || 'English'}. Return only JSON.` }] },
    contents: [{ role: 'user', parts: [...imgs, { text: `Explain this exact text as a whole (it may be a word, a phrase, an idiom or a full sentence; do NOT pick out a single word from it): "${word}"\nSurrounding sentence for context: "${sentence || '(none)'}"${imgs.length ? '\nThe image(s) above are context the user attached.' : ''}` }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.2 },
  });
  let j;
  try { j = JSON.parse(text); } catch { throw new GeminiError('Gemini returned unreadable output', 502); }
  j.lemma = (j.lemma || word).toLowerCase().trim();
  j.examples = (Array.isArray(j.examples) ? j.examples : [j.example]).map(x => String(x || '').trim()).filter(Boolean).slice(0, 3);
  j.example = j.examples.join('\n');   // stored in the existing `example` column, one per line
  j.image_query = normImageQuery(j.image_query, j.lemma);
  return j;
}

const STORY_GENRES = ['mystery', 'adventure', 'comedy', 'science fiction', 'slice of life', 'fable', 'thriller', 'fantasy', 'school life', 'sports', 'travel', 'heist'];

/** A short story that uses every given word ({word, pos, meaning}). Returns {title, story} with the words in **bold**. */
export async function story(words) {
  const s = requireKey();
  const genre = STORY_GENRES[Math.floor(Math.random() * STORY_GENRES.length)];
  const list = words.map((w, i) => `${i + 1}. "${w.word}" (${w.pos || 'word'}) — meaning: ${w.meaning || '?'}`).join('\n');
  const text = await generate({
    systemInstruction: { parts: [{ text: `You write short, vivid, easy-to-read stories that help a learner remember vocabulary. Write in ${s.language || 'English'}. Return only JSON.` }] },
    contents: [{ role: 'user', parts: [{ text: `Write a ${genre} story of 150-200 words that uses ALL of these ${words.length} words/phrases, each one in the sense given, so a reader can guess the meaning from the story. Wrap each of them in **double asterisks** every time it appears. Use simple sentences for everything else. Short paragraphs.\n\n${list}` }] }],
    generationConfig: {
      responseMimeType: 'application/json', temperature: 0.9,
      responseSchema: { type: 'OBJECT', properties: { title: { type: 'STRING', description: 'catchy title, max 6 words' }, story: { type: 'STRING' } }, required: ['title', 'story'] },
    },
  }, 45000);
  let j;
  try { j = JSON.parse(text); } catch { throw new GeminiError('Gemini returned unreadable output', 502); }
  return { title: String(j.title || 'Today\'s story').trim(), story: String(j.story || '').trim() };
}

const normImageQuery = (q, fallback) => { q = String(q || '').trim(); return /^none\.?$/i.test(q) ? '-' : (q || fallback); };

/** Of the candidate pictures, the indexes that clearly show the word's meaning (best first). */
export async function pickImages(word, meaning, images) {
  const parts = [];
  images.forEach((im, i) => parts.push({ text: `Picture ${i}:` }, { inlineData: { mimeType: im.mime, data: im.b64 } }));
  parts.push({ text: `These pictures are for a vocabulary card.\nWord: "${word}"\nMeaning: ${meaning || '(unknown)'}\nWhich pictures would clearly help a learner understand this meaning? Reject pictures that only share the name (film posters, book covers, logos, band photos), documents, maps, charts, text-heavy scans, nudity or genitals, gore, and anything off-topic or disturbing. Return the good picture numbers, best first; an empty list is fine.` });
  const text = await generate({
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1, responseSchema: { type: 'OBJECT', properties: { good: { type: 'ARRAY', items: { type: 'INTEGER' } } }, required: ['good'] } },
  }, 25000);
  let j = {}; try { j = JSON.parse(text); } catch { throw new GeminiError('Gemini returned unreadable output', 502); }
  return [...new Set((j.good || []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < images.length))];
}

/** A web image search phrase that shows the meaning, or '-' when no photo would help. */
export async function imageQuery(word, meaning = '') {
  const text = await generate({
    contents: [{ role: 'user', parts: [{ text: `Word: "${word}"\nMeaning: ${meaning || '(unknown)'}\nGive a 2-4 word web image search phrase for a photo that SHOWS this meaning. Concrete things: the thing itself ("golden retriever"). Abstract words: a concrete scene ("ephemeral" -> "soap bubble popping"). Answer "none" if no photo could clearly show it: most adverbs, words about amount, degree or manner, grammar words, and very abstract terms.` }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.2, responseSchema: { type: 'OBJECT', properties: { image_query: { type: 'STRING' } }, required: ['image_query'] } },
  });
  let j = {}; try { j = JSON.parse(text); } catch {}
  return normImageQuery(j.image_query, word);
}

// ---------------------------------------------------------------- Ask (typed or spoken follow-ups)
const ASK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    heard: { type: 'STRING', description: "the user's question exactly as typed, or a faithful transcript of the spoken audio (in the language it was spoken)" },
    answer: { type: 'STRING', description: 'the answer to show on screen' },
    answer_language: { type: 'STRING', description: 'BCP-47 code of the main language of the answer, e.g. en, ta, hi' },
    speak: { type: 'STRING', description: 'the answer as it should be read aloud: same language, no romanization line, no symbols or markdown' },
  },
  required: ['heard', 'answer', 'answer_language', 'speak'],
};

/** question: typed text, or audioB64 (WAV) spoken by the user. history: [{q, a}] earlier turns about the same word. */
export async function ask({ question = '', audioB64 = '', word = '', sentence = '', enrichment = null, history = [], media = [] }) {
  const s = requireKey();
  const ctx = [
    word ? `Current word/phrase: "${word}"` : 'No word is selected; answer the question generally.',
    sentence ? `It was found in: "${sentence}"` : '',
    enrichment?.meaning ? `Its meaning (already shown to the user): ${enrichment.meaning}` : '',
  ].filter(Boolean).join('\n');
  const contents = [];
  for (const h of history.slice(-6)) {
    contents.push({ role: 'user', parts: [{ text: h.q }] });
    contents.push({ role: 'model', parts: [{ text: JSON.stringify({ heard: h.q, answer: h.a, answer_language: '', speak: '' }) }] });
  }
  const parts = [...imageParts(media)];
  if (parts.length) parts.push({ text: '(Image(s) above were attached by the user for context.)' });
  if (audioB64) parts.push({ inlineData: { mimeType: 'audio/wav', data: audioB64 } }, { text: 'The user asked this out loud (audio above). Transcribe it into "heard", then answer it.' });
  else parts.push({ text: question });
  contents.push({ role: 'user', parts });
  const text = await generate({
    systemInstruction: { parts: [{ text:
      `You are a friendly vocabulary tutor living inside a tiny popup on the user's desktop. Default language: ${s.language || 'English'}.\n` +
      `${ctx}\n` +
      'Keep answers short (under 80 words) unless the user asks for more. Plain text, no markdown.\n' +
      'If the user asks for another language (e.g. "tell me in Tamil"), answer fully in that language using its native script, ' +
      'then add one line starting with "(" that gives a romanized reading for non-Latin scripts. Put only the native-script answer in "speak".\n' +
      'If the user mixes languages when speaking (e.g. Tamil and English), understand both.' }] },
    contents,
    generationConfig: { responseMimeType: 'application/json', responseSchema: ASK_SCHEMA, temperature: 0.4 },
  }, audioB64 ? 25000 : 15000);
  let j;
  try { j = JSON.parse(text); } catch { throw new GeminiError('Gemini returned unreadable output', 502); }
  return { heard: (j.heard || question).trim(), answer: (j.answer || '').trim(), lang: (j.answer_language || 'en').toLowerCase(), speak: (j.speak || j.answer || '').trim() };
}

// ---------------------------------------------------------------- Vision: what word does the user want from this image?
export async function vision(media = []) {
  requireKey();
  const imgs = imageParts(media);
  if (!imgs.length) throw new GeminiError('No image to read', 400);
  const text = await generate({
    contents: [{ role: 'user', parts: [...imgs, { text:
      'The user pasted this image into a vocabulary app because it contains something they want to learn.\n' +
      '- If the image has text and a word/phrase is highlighted, selected, underlined or circled, return exactly that as "term".\n' +
      '- Otherwise, if it has text, return the single most unusual / advanced word or idiom in it as "term".\n' +
      '- If there is no text, return the precise English name of the main object or scene as "term".\n' +
      '"sentence": the full sentence from the image that contains the term (empty if none). "kind": text or object.' }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.2, responseSchema: {
      type: 'OBJECT', properties: { term: { type: 'STRING' }, sentence: { type: 'STRING' }, kind: { type: 'STRING' } }, required: ['term', 'sentence', 'kind'] } },
  }, 20000);
  try { const j = JSON.parse(text); return { term: (j.term || '').trim(), sentence: (j.sentence || '').trim(), kind: j.kind || '' }; }
  catch { throw new GeminiError('Gemini returned unreadable output', 502); }
}

// ---------------------------------------------------------------- Sentence: which sentence on screen did the user pick this word from?
// The screenshot is used only for this call and never stored.
export async function findSentence(png, word = '') {
  requireKey();
  word = String(word || '').trim().slice(0, 80);
  if (!png?.length || !word) return { sentence: '' };
  const text = await generate({
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }, { text:
      `This is a screenshot of the window the user was reading. They selected the text "${word}" (it is usually shown highlighted).\n` +
      `Return, copied exactly as written on screen, the one full sentence that contains that selected occurrence of "${word}". ` +
      'If it appears more than once, choose the highlighted one. If the sentence continues across lines, join it into one line. ' +
      'If the text is not visible, or it is not part of a sentence (a title, button, menu, code), return an empty string.' }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1, responseSchema: {
      type: 'OBJECT', properties: { sentence: { type: 'STRING' } }, required: ['sentence'] } },
  }, 15000);
  try { return { sentence: (JSON.parse(text).sentence || '').replace(/\s+/g, ' ').trim() }; }
  catch { throw new GeminiError('Gemini returned unreadable output', 502); }
}

// ---------------------------------------------------------------- Problems: read a screenshot of a problem the user just solved
export async function extractProblem(media = [], hint = '') {
  requireKey();
  const imgs = imageParts(media);
  if (!imgs.length) throw new GeminiError('No image to read', 400);
  const text = await generate({
    contents: [{ role: 'user', parts: [...imgs, { text:
      'This is a screenshot of a problem the user just solved or studied (coding site like LeetCode/GeeksforGeeks/Codeforces, a YouTube tutorial, or a college/textbook problem).\n' +
      `Window title (may help): "${hint || '(none)'}"\n` +
      '"title": the problem\'s own name exactly as shown (e.g. "Two Sum", "1. Two Sum", or for a college problem a short descriptive name like "Projectile max height"). Never include the site name.\n' +
      '"platform": one of leetcode, gfg, codeforces, hackerrank, codechef, neetcode, youtube, college, other.\n' +
      '"difficulty": Easy, Medium or Hard if shown, else "".\n' +
      '"tags": up to 4 short topic tags in lowercase (e.g. array, hash map, dp, kinematics).' }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1, responseSchema: {
      type: 'OBJECT', properties: { title: { type: 'STRING' }, platform: { type: 'STRING' }, difficulty: { type: 'STRING' },
        tags: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['title', 'platform', 'difficulty', 'tags'] } },
  }, 20000);
  try { const j = JSON.parse(text); return { title: (j.title || '').trim(), platform: (j.platform || '').toLowerCase().trim(), difficulty: (j.difficulty || '').trim(), tags: (j.tags || []).slice(0, 4) }; }
  catch { throw new GeminiError('Gemini returned unreadable output', 502); }
}

/** Explain a point the user didn't understand about a problem. */
export async function explainDoubt({ title, platform = '', doubt, media = [] }) {
  const s = requireKey();
  const imgs = imageParts(media);
  return (await generate({
    systemInstruction: { parts: [{ text: `You are a patient tutor. Answer in ${s.language || 'English'}. Plain text, no markdown headings. Under 180 words. Use a tiny example if it helps.` }] },
    contents: [{ role: 'user', parts: [...imgs, { text: `Problem: "${title}"${platform ? ` (${platform})` : ''}.${imgs.length ? ' The screenshot above shows it.' : ''}\nWhat I don't understand: ${doubt}` }] }],
    generationConfig: { temperature: 0.3 },
  }, 30000)).trim();
}

// ---------------------------------------------------------------- Voice capture: one spoken command -> word | note | question
export async function voiceCommand(audioB64) {
  const s = requireKey();
  const text = await generate({
    systemInstruction: { parts: [{ text:
      `You are the voice input of a vocabulary + quick-notes app. The user pressed a "voice capture" key and spoke once. Default language: ${s.language || 'English'}. Today is ${new Date().toString()}.\n` +
      'Decide the intent:\n' +
      '- "word": they want to save/learn a word, phrase or idiom (e.g. "serendipity", "save the word ubiquitous", "what\'s the phrase... standing on the shoulders of giants"). Put ONLY the word/phrase in "term".\n' +
      '- "note": a reminder / to-do / something to remember (e.g. "remind me to call mom at 6", "buy milk tomorrow"). Put the note in "note_text" written as a short to-do in the user\'s words (keep any time words like "tomorrow at 6pm").\n' +
      '- "question": they ask something (e.g. "what does ephemeral mean in Tamil?"). Answer it in "answer" (short, under 80 words; if they ask for a language, answer in that language\'s native script plus one romanized line in parentheses) and put the read-aloud version (native script only) in "speak".\n' +
      'Always fill "heard" with a faithful transcript. The user may mix Tamil and English.' }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: audioB64 } }, { text: 'Spoken command above.' }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.3, responseSchema: {
      type: 'OBJECT',
      properties: {
        heard: { type: 'STRING' }, intent: { type: 'STRING', enum: ['word', 'note', 'question', 'none'] },
        term: { type: 'STRING' }, note_text: { type: 'STRING' },
        answer: { type: 'STRING' }, answer_language: { type: 'STRING' }, speak: { type: 'STRING' },
      },
      required: ['heard', 'intent', 'term', 'note_text', 'answer', 'answer_language', 'speak'] } },
  }, 25000);
  try { return JSON.parse(text); } catch { throw new GeminiError('Gemini returned unreadable output', 502); }
}

// ---------------------------------------------------------------- Speech (Gemini TTS, any language)
const TTS_MODELS = ['gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
/** Returns { pcm: Buffer (16-bit mono), rate } */
export async function tts(text) {
  const s = requireKey();
  let lastErr;
  for (const model of TTS_MODELS) {
    try {
      const out = await call(model, s.gemini_api_key, {
        contents: [{ parts: [{ text: `Say clearly and warmly: ${text}` }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
      }, 30000);
      const data = out.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData;
      if (!data) throw new GeminiError('No audio returned', 502);
      const rate = Number((data.mimeType.match(/rate=(\d+)/) || [])[1] || 24000);
      return { pcm: Buffer.from(data.data, 'base64'), rate };
    } catch (e) {
      lastErr = e;
      if (e.status === 401 || e.status === 403) break;
    }
  }
  throw friendly(lastErr);
}
export function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
