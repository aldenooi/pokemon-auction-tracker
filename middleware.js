// Counts page views on the server, as each page is served on bidmon.vercel.app (Vercel Routing Middleware).
// This replaces the old browser ping to /api/hit, which ad blockers and privacy browsers (Brave, uBlock) often
// stopped, so those visitors went uncounted. It writes the same keys as api/_store.js, so the admin page is unchanged.
// Nothing personal is stored: unique visitors are a daily-salted one-way hash fed into a HyperLogLog estimate.
// The page is always served, even if counting fails.

export const config = {
  matcher: ['/', '/index.html', '/app.html', '/guide.html', '/contact.html', '/privacy.html', '/terms.html'],
};

const HOST = 'bidmon.vercel.app';
const KEEP = 400 * 24 * 3600; // same as api/_store.js
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|curl|wget|python|node-fetch/i;

function findStore(env) {
  const names = Object.keys(env).sort((a, b) => a.length - b.length);
  for (const n of names) {
    const m = /^(.*?)(KV_REST_API|UPSTASH_REDIS_REST|REDIS_REST)_URL$/.exec(n);
    if (!m || !/^https:\/\//.test(env[n] || '')) continue;
    const token = env[m[1] + m[2] + '_TOKEN'];
    if (token) return { url: env[n].replace(/\/+$/, ''), token };
  }
  return null;
}

const day = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
const enc = new TextEncoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = async s => crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s);

function cookies(header) {
  const out = {};
  String(header || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim(); });
  return out;
}

// Same rule as isOwner() in api/_auth.js: browsers marked "don't count me", or signed in to the admin page.
async function isOwner(c, pass) {
  const pref = c.bm_notrack || '';
  if (pref === '1') return true;
  if (pref === '0' || pass.length < 10) return false;
  const t = c['__Host-bm_admin'] || '';
  const i = t.lastIndexOf('.');
  if (i < 0) return false;
  const body = t.slice(0, i), mac = t.slice(i + 1);
  try {
    const keyBytes = await sha256('bidmon-admin-session|' + pass);
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const want = b64url(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
    return want === mac && +body.split('.')[0] > Date.now();
  } catch { return false; }
}

export function shouldCount(request) {
  const url = new URL(request.url);
  const h = request.headers;
  if (request.method !== 'GET' || url.hostname !== HOST) return false;
  const ua = h.get('user-agent') || '';
  if (!ua || BOT.test(ua)) return false;
  if (/prefetch|prerender/i.test((h.get('sec-purpose') || '') + (h.get('purpose') || '') + (h.get('x-purpose') || ''))) return false;
  const dest = h.get('sec-fetch-dest');
  if (dest && dest !== 'document') return false;
  if (!/text\/html/.test(h.get('accept') || '')) return false;
  return true;
}

export async function countView(request, env = process.env, fetchFn = fetch) {
  const store = findStore(env);
  if (!store || !shouldCount(request)) return false;
  const h = request.headers;
  const pass = env.ADMIN_PASSWORD || '';
  if (await isOwner(cookies(h.get('cookie')), pass)) return false;
  let page = new URL(request.url).pathname;
  if (page === '/') page = '/index.html';
  const d = day();
  const ua = h.get('user-agent') || '';
  const ip = (h.get('x-real-ip') || h.get('x-forwarded-for') || '').split(',')[0].trim();
  const salt = env.STATS_SALT || pass || 'bidmon';
  const visitor = b64url(await sha256(`${d}|${salt}|${ip}|${ua}`)).slice(0, 22);
  const cmds = [
    ['INCR', `st:view:${d}`], ['EXPIRE', `st:view:${d}`, KEEP], ['INCR', 'st:view:total'],
    ['HINCRBY', `st:view:by:${d}`, page, 1], ['EXPIRE', `st:view:by:${d}`, KEEP],
    ['PFADD', `st:uv:${d}`, visitor], ['EXPIRE', `st:uv:${d}`, KEEP],
  ];
  const res = await fetchFn(store.url + '/pipeline', { method: 'POST', headers: { authorization: 'Bearer ' + store.token, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  return res.ok;
}

export default async function middleware(request, context) {
  const job = countView(request).catch(e => { console.error('stats', e && e.message); });
  // Count in the background when the platform allows it, so the page isn't held up; otherwise wait briefly.
  if (context && typeof context.waitUntil === 'function') context.waitUntil(job);
  else await job;
  // Returning nothing lets Vercel serve the page as normal.
}
