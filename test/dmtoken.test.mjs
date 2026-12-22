import assert from 'node:assert/strict';
process.env.DB_FILE = ':memory:';
const { run, all } = await import('../src/db.mjs');
const { realSender } = await import('../src/engine.mjs');
const { resetDmTokens } = await import('../src/dmtoken.mjs');
run("INSERT INTO brands(name) VALUES ('T')");
run("INSERT INTO channels(brand_id, type, ig_user_id, username, token, host) VALUES (1,'instagram','IG1','ig','SYS','graph.facebook.com')");
run("INSERT INTO channels(brand_id, type, ig_user_id, username, token, host) VALUES (1,'facebook','PG9','other','OTHER','graph.facebook.com')");
run("INSERT INTO channels(brand_id, type, ig_user_id, username, token, host) VALUES (1,'facebook','PG1','page','PAGE','graph.facebook.com')");
let calls = [], fail = null;
globalThis.fetch = async (url, o = {}) => {
  const token = o.headers.Authorization.slice(7), path = String(url).replace(/^.*\/v[\d.]+/, '');
  calls.push([o.method, path.split('?')[0], token]);
  const out = (status, j) => ({ ok: status < 400, status, text: async () => JSON.stringify(j) });
  if (o.method === 'GET') return out(200, { instagram_business_account: { id: path.startsWith('/PG1') ? 'IG1' : 'IG_OTHER' } });
  if (fail && token === 'PAGE') return out(400, { error: fail });
  return out(200, { recipient_id: 'U1' });
};
const posts = () => calls.filter((c) => c[0] === 'POST').map((c) => c[2]);
const s = realSender('graph.facebook.com', 'SYS', 'IG1');
await s.privateReplyText('c1', 'x'); await s.privateReplyButton('c2', 'x', 'a', 'https://x.com');
assert.deepEqual(calls.filter((c) => c[0] === 'POST').map((c) => c[1]), ['/PG1/messages', '/PG1/messages'], 'through the Page address');
assert.deepEqual(posts(), ['PAGE', 'PAGE'], 'DMs use the token of the linked Page (not of another one)');
assert.equal(calls.filter((c) => c[0] === 'GET').length, 2, 'the link is looked up only once');
calls = []; await s.replyToComment('c1', 'x');
assert.deepEqual(posts(), ['SYS'], 'the public reply does not change');
// a rate limit is not repeated with another token
calls = []; fail = { code: 4, message: 'Application request limit reached' };
await assert.rejects(s.privateReplyText('c3', 'x')); assert.deepEqual(posts(), ['PAGE']);
// invalid parameter: repeated through the account, but the Page stays in use
calls = []; fail = { code: 100, message: 'Invalid parameter' }; await s.privateReplyText('c3b', 'x');
assert.deepEqual(calls.map((c) => c[1]), ['/PG1/messages', '/IG1/messages']); calls = []; fail = null; await s.privateReplyText('c3c', 'x'); assert.deepEqual(posts(), ['PAGE']);
// rejected token: the account's is used, and the Page is no longer tried
calls = []; fail = { code: 190, message: 'expired token' };
await s.privateReplyText('c4', 'x'); await s.privateReplyText('c5', 'x');
assert.deepEqual(posts(), ['PAGE', 'SYS', 'SYS']);
assert.equal(all("SELECT COUNT(*) n FROM events WHERE kind='warn'")[0].n, 2);
// no linked Page: the account's own route
resetDmTokens(); calls = []; fail = null; run("DELETE FROM channels WHERE type='facebook'");
await s.privateReplyText('c6', 'x'); assert.deepEqual(posts(), ['SYS']);
// Facebook always uses its own token
calls = []; await realSender('graph.facebook.com', 'FBT', 'PG1', 'facebook').privateReplyText('c7', 'x'); assert.deepEqual(posts(), ['FBT']);
console.log('OK: DM route tests passed');
