#!/usr/bin/env node
// WordVault MCP server — gives Claude Code direct access to the word vault (works even if the app is closed).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as db from '../server/db.mjs';

db.openDb();
const server = new McpServer({ name: 'wordvault', version: '1.0.0' });
const ok = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const slim = w => w && ({
  id: w.id, word: w.word, lemma: w.lemma, pos: w.pos, ipa: w.ipa, meaning: w.meaning, meaning_in_context: w.meaning_in_context,
  simple: w.simple, synonyms: w.synonyms, example: w.example, tags: w.tags, notes: w.notes, mastery: w.mastery,
  due_at: w.due_at, created_at: w.created_at, enriched: !!w.enriched,
  contexts: (w.contexts || (w.latest_context ? [w.latest_context] : [])).map(c => ({ sentence: c.sentence, source: c.source_title, at: c.captured_at })),
  times_seen: w.context_count,
});

server.registerTool('list_words', {
  description: 'List saved words with meanings and the sentence(s) they were found in. Filter by date range (ISO timestamps), tag, mastery (new|learning|known), or only due-for-review.',
  inputSchema: {
    since: z.string().optional().describe('ISO date/time; only words first saved at or after this'),
    until: z.string().optional(), tag: z.string().optional(),
    mastery: z.enum(['new', 'learning', 'known']).optional(),
    due: z.boolean().optional(), sort: z.enum(['newest', 'oldest', 'az', 'seen', 'due']).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
}, async (a) => ok(db.listWords({ ...a, limit: a.limit ?? 200 }).map(w => slim(db.getWord(w.id)))));

server.registerTool('get_word', {
  description: 'Get one word (by id or text) with full details and every saved sentence + source.',
  inputSchema: { word: z.string().describe('word text or numeric id') },
}, async ({ word }) => ok(slim(db.getWord(word)) || { error: 'not found' }));

server.registerTool('search_words', {
  description: 'Full-text search across words, meanings, notes, sentences and source titles.',
  inputSchema: { query: z.string(), limit: z.number().int().optional() },
}, async ({ query, limit }) => ok(db.listWords({ q: query, limit: limit ?? 50 }).map(slim)));

server.registerTool('add_word', {
  description: 'Save a word (optionally with the sentence it appeared in and a source). The meaning is filled in automatically by the WordVault service via Gemini.',
  inputSchema: { word: z.string(), sentence: z.string().optional(), source: z.string().optional(), tags: z.array(z.string()).optional() },
}, async (a) => ok(slim(db.addWord({ ...a, source: a.source || 'Claude Code' }))));

server.registerTool('update_word', {
  description: 'Edit fields of a saved word (meaning, notes, tags, mastery, etc.).',
  inputSchema: {
    id: z.number().int(),
    fields: z.object({
      word: z.string(), pos: z.string(), ipa: z.string(), meaning: z.string(), meaning_in_context: z.string(), simple: z.string(),
      synonyms: z.array(z.string()), antonyms: z.array(z.string()), example: z.string(), tags: z.array(z.string()), notes: z.string(),
      mastery: z.enum(['new', 'learning', 'known']),
    }).partial(),
  },
}, async ({ id, fields }) => ok(slim(db.updateWord(id, fields))));

server.registerTool('delete_word', {
  description: 'Permanently delete a word and its sentences.',
  inputSchema: { id: z.number().int() },
}, async ({ id }) => ok({ deleted: db.deleteWord(id) }));

server.registerTool('get_due_reviews', {
  description: 'Words due for spaced-repetition review right now.',
  inputSchema: { limit: z.number().int().optional() },
}, async ({ limit }) => ok(db.listWords({ due: true, sort: 'due', limit: limit ?? 50 }).map(slim)));

server.registerTool('get_stats', {
  description: 'Vault statistics: totals, today/this week, streak, due count, mastery breakdown, top sources.',
  inputSchema: {},
}, async () => ok(db.getStats()));

server.registerTool('get_digest_context', {
  description: 'Everything needed to write an AM/PM digest: words saved since the previous digest (or last 24h), words due for review, stats, and the email address digests go to.',
  inputSchema: { period: z.enum(['AM', 'PM']).optional() },
}, async ({ period }) => {
  const since = db.lastDigestAt() || new Date(Date.now() - 864e5).toISOString();
  const s = db.getSettings();
  return ok({
    period: period || (new Date().getHours() < 12 ? 'AM' : 'PM'),
    now: new Date().toString(), since,
    new_words: db.listWords({ since, sort: 'oldest', limit: 500 }).map(w => slim(db.getWord(w.id))),
    due_for_review: db.listWords({ due: true, sort: 'due', limit: 15 }).map(slim),
    stats: db.getStats(),
    open_notes: db.listNotes({ status: 'open', limit: 20 }).map(noteOut),
    // Problem tracking moved to DSA Forge (its own MCP server "dsaforge" and morning email).
    email_to: s.digest_email,
  });
});

// Problem tracking moved to DSA Forge: use the "dsaforge" MCP server (get_problem_history, list_recent_attempts, ...).
const noteOut = n => n && ({ ...n, done: !!n.done, when: n.remind_at ? db.fmtWhen(n.remind_at) : '' });
server.registerTool('list_notes', {
  description: 'Quick notes / reminders the user jotted in the WordVault island (e.g. "Make a cup of coffee tomorrow"). status: open (default), done, or all.',
  inputSchema: { status: z.enum(['open', 'done', 'all']).optional() },
}, async ({ status }) => ok(db.listNotes({ status: status || 'open' }).map(noteOut)));

server.registerTool('add_note', {
  description: 'Add a quick note/reminder. remind_at is an ISO time; if omitted, a time is parsed from the text ("tomorrow", "at 5pm", "in 2 hours").',
  inputSchema: { text: z.string(), remind_at: z.string().optional() },
}, async ({ text, remind_at }) => ok(noteOut(db.addNote({ text, remind_at: remind_at || db.parseWhen(text).remind_at }))));

server.registerTool('update_note', {
  description: 'Edit a note: change text, reminder time (ISO, or null to clear), or mark done.',
  inputSchema: { id: z.number().int(), text: z.string().optional(), remind_at: z.string().nullable().optional(), done: z.boolean().optional() },
}, async ({ id, ...f }) => ok(noteOut(db.updateNote(id, f))));

server.registerTool('delete_note', {
  description: 'Delete a note permanently.',
  inputSchema: { id: z.number().int() },
}, async ({ id }) => ok({ deleted: db.deleteNote(id) }));

server.registerTool('save_digest', {
  description: 'Store a digest (Markdown) so it appears in the WordVault app Digests tab.',
  inputSchema: { period: z.string(), markdown: z.string() },
}, async ({ period, markdown }) => ok(db.saveDigest(period, markdown)));

server.registerTool('list_digests', {
  description: 'Previously generated digests, newest first.',
  inputSchema: { limit: z.number().int().optional() },
}, async ({ limit }) => ok(db.listDigests(limit ?? 10)));

server.registerTool('send_story', {
  description: 'Write a short story using 10 saved words (with their meanings) and push it to the user\'s phone via ntfy right now. Does not affect the scheduled 7 AM story.',
  inputSchema: {},
}, async () => {
  const { makeStory } = await import('../server/story.mjs');
  try { return ok(await makeStory({ test: true })); } catch (e) { return ok({ error: e.message }); }
});

await server.connect(new StdioServerTransport());
