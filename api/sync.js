// Phone sync store (Vercel serverless function + Upstash Redis free tier).
// It keeps one scrambled blob per laptop and a short queue of requests from the phone. The data is
// locked in the browser before it arrives here (see sync.js), so this function can't read it.
// Set up: Vercel project → Storage → add Upstash for Redis (free). That adds KV_REST_API_URL and
// KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN) to the project.
// Vercel can add a prefix to these names when the store is connected (STORAGE_KV_REST_API_URL…), so any
// name ending the same way is accepted, as long as its matching token is there too.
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
const FOUND = findStore(process.env);
const URL_ = FOUND && FOUND.url;
const TOKEN = FOUND && FOUND.token;
// Why sync isn't working yet, in words the site owner can act on.
const NOT_SET_UP = Object.keys(process.env).some(n => /REDIS_URL$/.test(n))
  ? 'Phone sync isn\'t set up on this site yet: the connected database isn\'t an Upstash one (it has no REST address). Connect "Upstash for Redis" in the Vercel project\'s Storage tab and redeploy.'
  : 'Phone sync isn\'t set up on this site yet: no database is connected. Connect "Upstash for Redis" in the Vercel project\'s Storage tab and redeploy.';
const KEEP_SECONDS = 60 * 24 * 3600; // a laptop that stops syncing is forgotten after 60 days
const MAX_STATE = 3_000_000, MAX_REQ = 20_000;
// Rate limit: each internet address gets this many calls a minute. A laptop and a phone each call about
// once a minute, so normal use never comes close; a script hammering the store is turned away.
const RATE_LIMIT = 60, RATE_WINDOW = 60;
// Only the tracker's own pages (and the Chrome extension) may call this from a browser.
const ALLOWED_ORIGINS = new Set(['https://bidmon.vercel.app', 'https://aldenooi.github.io']);
const originAllowed = o => ALLOWED_ORIGINS.has(o) || /^chrome-extension:\/\/[a-p]{32}$/.test(o);
const clientIp = req => String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';

async function redis(commands, atomic) {
  const res = await fetch(URL_ + (atomic ? '/multi-exec' : '/pipeline'), { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(commands) });
  if (!res.ok) throw new Error('store answered ' + res.status);
  const out = await res.json();
  const bad = out.find(r => r.error);
  if (bad) throw new Error(bad.error);
  return out.map(r => r.result);
}
async function readBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return JSON.stringify(req.body);
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > MAX_STATE + 1) break; }
  return s;
}

module.exports = async (req, res) => {
  const origin = String(req.headers.origin || '');
  if (originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (code, obj) => res.status(code).json(obj);
  // A browser page from another website is refused outright (pages with no Origin, like the extension's
  // background worker on older Chrome, still get through: they're held back by the rate limit and the secret id).
  if (origin && !originAllowed(origin)) return send(403, { error: 'not allowed from this site' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!URL_ || !TOKEN) return send(503, { error: NOT_SET_UP });
  const op = String(req.query.op || 'get'), id = String(req.query.id || '');
  if (!['get', 'put', 'req', 'take', 'del'].includes(op)) return send(400, { error: 'unknown op' });
  if (!/^[A-Za-z0-9_-]{32}$/.test(id)) return send(400, { error: 'bad id' });
  const S = 'pat:s:' + id, R = 'pat:r:' + id;
  try {
    // One counter per address per minute (one extra store command per call; the counter cleans itself up).
    const rl = 'pat:rl:' + clientIp(req) + ':' + Math.floor(Date.now() / (RATE_WINDOW * 1000));
    const [hits] = await redis([['INCR', rl]]);
    if (hits === 1) await redis([['EXPIRE', rl, RATE_WINDOW * 2]]);
    if (hits > RATE_LIMIT) { res.setHeader('Retry-After', String(RATE_WINDOW)); return send(429, { error: 'Too many requests. Try again in a minute.' }); }
    if (op === 'get' && req.method === 'GET') {
      const [v] = await redis([['GET', S]]);
      return send(200, v ? JSON.parse(v) : { data: null });
    }
    if (req.method !== 'POST') return send(405, { error: 'use POST' });
    const body = await readBody(req);
    if (op === 'put') {
      if (!body || body.length > MAX_STATE || !/^[A-Za-z0-9+/=]+$/.test(body)) return send(413, { error: 'too large or not sealed' });
      const at = new Date().toISOString();
      await redis([['SET', S, JSON.stringify({ data: body, at }), 'EX', KEEP_SECONDS]]);
      return send(200, { ok: true, at });
    }
    if (op === 'req') {
      if (!body || body.length > MAX_REQ || !/^[A-Za-z0-9+/=]+$/.test(body)) return send(413, { error: 'too large or not sealed' });
      await redis([['RPUSH', R, body], ['LTRIM', R, -50, -1], ['EXPIRE', R, KEEP_SECONDS]]);
      return send(200, { ok: true });
    }
    if (op === 'take') {
      const [items] = await redis([['LRANGE', R, 0, -1], ['DEL', R]], true); // together, so no request is lost
      return send(200, { items: items || [] });
    }
    if (op === 'del') { await redis([['DEL', S, R]]); return send(200, { ok: true }); }
    return send(400, { error: 'unknown op' });
  } catch (e) {
    console.error('sync store error', e); // details stay in the Vercel logs, not in the answer
    return send(502, { error: 'The sync store is having trouble. Try again in a minute.' });
  }
};
