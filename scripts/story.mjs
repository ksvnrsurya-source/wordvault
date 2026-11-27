// Scheduled by Task Scheduler ("WordVault Story"): queue today's/tomorrow's morning word story on ntfy.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../server/db.mjs';
import { runDue, makeStory } from '../server/story.mjs';

const logDir = path.join(DATA_DIR, 'logs');
fs.mkdirSync(logDir, { recursive: true });
const d = new Date(), p = n => String(n).padStart(2, '0');
const logFile = path.join(logDir, `story-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.log`);
const log = s => { fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${s}\n`); console.log(s); };

try {
  const r = process.argv.includes('--now') ? [await makeStory({ test: true })] : await runDue();
  for (const x of r) log(JSON.stringify(x));
  process.exit(0);
} catch (e) {
  log('ERROR ' + (e.stack || e.message));
  process.exit(1);
}
