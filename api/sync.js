// Phone sync store (Vercel serverless function + Upstash Redis free tier).
// It keeps one scrambled blob per laptop and a short queue of requests from the phone. The data is
// locked in the browser before it arrives here (see sync.js), so this function can't read it.
// Set up: Vercel project → Storage → add Upstash for Redis (free). That adds KV_REST_API_URL and
// KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN) to the project.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEEP_SECONDS = 60 * 24 * 3600; // a laptop that stops syncing is forgotten after 60 days
const MAX_STATE = 3_000_000, MAX_REQ = 20_000;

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
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const send = (code, obj) => res.status(code).json(obj);
  if (!URL_ || !TOKEN) return send(503, { error: 'Phone sync isn\'t set up on this site yet.' });
  const op = String(req.query.op || 'get'), id = String(req.query.id || '');
  if (!/^[A-Za-z0-9_-]{32}$/.test(id)) return send(400, { error: 'bad id' });
  const S = 'pat:s:' + id, R = 'pat:r:' + id;
  try {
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
    return send(502, { error: 'Sync store error: ' + e.message });
  }
};
