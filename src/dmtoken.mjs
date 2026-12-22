// Which route Instagram DMs take: /{Page}/messages with the token of the linked Facebook Page.
// Through /{Instagram account}/messages every DM uses up the app-wide limit (x-app-usage header, 1 h window),
// which also measures processing time: a few dozen DMs exhaust it and Meta answers #4.
// The Page route keeps working while the app is limited.
import { all, get, logEvent } from './db.mjs';
import { call } from './meta.mjs';

const RECHECK_MS = 3600e3;
const linked = new Map(); // Instagram account id -> { page: channel id of the Page | null, until }
export const resetDmTokens = () => linked.clear();

async function pageFor(igId, now) {
  const hit = linked.get(igId);
  if (hit && hit.until > now) return hit.page ? get('SELECT * FROM channels WHERE id=? AND token IS NOT NULL', hit.page) || null : null;
  let page = null;
  for (const c of all("SELECT * FROM channels WHERE type='facebook' AND token IS NOT NULL ORDER BY id")) {
    try {
      const r = await call(c.host, 'GET', `/${c.ig_user_id}?fields=instagram_business_account`, c.token);
      if (String(r.instagram_business_account?.id ?? '') === String(igId)) { page = c; break; }
    } catch { /* this Page cannot answer now: try the next one */ }
  }
  linked.set(igId, { page: page?.id ?? null, until: now + RECHECK_MS });
  return page;
}

// Runs send(token, id) through the linked Page; without one, through the account itself.
// If Meta rejects the Page route without sending anything, it is repeated through the account: 3, 190 and 200
// (token or permission) also stop using the Page for 1 h; 100 (invalid parameter) may be just that comment.
export async function withDmToken(host, token, igId, send, now = Date.now()) {
  const page = host === 'graph.facebook.com' ? await pageFor(String(igId), now) : null;
  if (!page) return send(token, igId);
  try { return await send(page.token, page.ig_user_id); }
  catch (e) {
    if (![3, 100, 190, 200].includes(e.code)) throw e;
    if (e.code !== 100) linked.set(String(igId), { page: null, until: now + RECHECK_MS });
    logEvent('warn', `The Page route did not work for an Instagram DM (${e.message}); using the account's route${e.code === 100 ? '' : ' for 1 h'}`);
    return send(token, igId);
  }
}
