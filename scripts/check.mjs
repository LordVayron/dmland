// Health check: is DMLand on, reading comments and answering them? Read only: it sends and changes nothing.
// Usage: npm run check   (exit code: 0 all good, 1 there are problems)
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let env = '';
try { env = readFileSync(join(root, '.env'), 'utf8'); } catch { /* no .env yet */ }
const setting = (k) => process.env[k] || env.match(new RegExp(`^${k}\\s*=\\s*["']?([^"'\\r\\n]+)`, 'm'))?.[1];
const file = setting('DB_FILE') || join(root, 'data', 'app.db');
const port = Number(setting('PORT')) || 3000;
if (!existsSync(file)) { console.log('No database yet: start DMLand once with npm start.'); process.exit(1); }
process.env.DB_FILE = ':memory:'; // the src/ modules must not touch the real database; it is opened below, read only
const { matches, parseMetaTime, parseDbTime } = await import('../src/engine.mjs');
const { apiFor } = await import('../src/platform.mjs');

const db = new DatabaseSync(file, { readOnly: true });
const all = (q, ...p) => db.prepare(q).all(...p);
const now = Date.now(), H = 3600e3;
const MAX_WAIT = { instagram: 0.5 * H, facebook: 12 * H }; // Pages are paced slowly on purpose
const problems = [], info = [];
const ago = (ms) => (ms < H ? `${Math.round(ms / 60e3)} min` : `${(ms / H).toFixed(1)} h`);

// 1) Is it on?
try { await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(8000) }); } // a 401 also counts: it is alive
catch { problems.push(`DMLand is off: nothing answers on port ${port}`); }

// 2) Comments that should have an answer and do not
for (const ch of all("SELECT * FROM channels WHERE token IS NOT NULL AND ig_user_id NOT LIKE 'demo_%'")) {
  const type = ch.type === 'facebook' ? 'facebook' : 'instagram';
  const queue = all('SELECT * FROM automations WHERE channel_id=? AND active=1 AND media_id IS NOT NULL', ch.id);
  const waiting = [], broken = [];
  const read = async (a) => {
    let after = null;
    for (let page = 0; page < 10; page++) {
      const r = await apiFor(type).listComments(ch.host, ch.token, a.media_id, 50, after);
      for (const c of r.data || []) {
        const t = parseMetaTime(c.timestamp);
        const own = (c.username && c.username === ch.username) || (c.from?.id && String(c.from.id) === String(ch.ig_user_id));
        if (own || now - t > 7 * 24 * H || t < parseDbTime(a.since) || !matches(a, c.text)) continue;
        if (!all('SELECT 1 FROM runs WHERE automation_id=? AND comment_id=?', a.id, String(c.id)).length) waiting.push(t);
      }
      after = r.paging?.next ? r.paging?.cursors?.after : null;
      if (!after) break;
    }
  };
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let a; (a = queue.shift());) { try { await read(a); } catch (e) { broken.push(`"${a.name}" (${e.message.slice(0, 80)})`); } }
  }));
  const name = `${type === 'facebook' ? 'Facebook' : 'Instagram'} @${ch.username}`;
  const lastHour = (st) => all(`SELECT COUNT(*) n FROM runs r JOIN automations a ON a.id=r.automation_id
    WHERE a.channel_id=? AND r.status=? AND r.created_at >= datetime('now','-1 hour')`, ch.id, st)[0].n;
  info.push(`${name}: ${lastHour('done')} answered in the last hour, ${waiting.length} waiting`);
  const oldest = waiting.length ? now - Math.min(...waiting) : 0;
  if (oldest > MAX_WAIT[type]) problems.push(`${name}: ${waiting.length} unanswered comments, the oldest from ${ago(oldest)} ago`);
  if (lastHour('error')) problems.push(`${name}: ${lastHour('error')} DMs failed in the last hour`);
  if (broken.length) problems.push(`${name}: Meta does not let us read ${broken.length} posts: ${broken.slice(0, 5).join('; ')}`);
}

// 3) Pauses by Meta
const pauses = all("SELECT note FROM events WHERE ts >= datetime('now','-1 hour') AND (note LIKE 'Meta paused sending%' OR note LIKE 'Meta restricted messages%')");
if (pauses.length) problems.push(`Meta paused sending ${pauses.length} times in the last hour: ${pauses.at(-1).note.slice(0, 140)}`);

console.log(problems.length ? `PROBLEMS (${problems.length})` : 'ALL GOOD');
for (const x of problems) console.log(`- ${x}`);
for (const x of info) console.log(`  ${x}`);
process.exitCode = problems.length ? 1 : 0;
