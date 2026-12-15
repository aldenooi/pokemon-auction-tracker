// Shared helper for the stats functions: talks to the Upstash Redis store connected in Vercel
// (Project → Storage → Upstash for Redis). Any env name ending in KV_REST_API_URL / UPSTASH_REDIS_REST_URL
// (with its matching _TOKEN) works, including names Vercel prefixes.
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
const STORE = findStore(process.env);
async function redis(commands) {
  if (!STORE) throw new Error('no store');
  const res = await fetch(STORE.url + '/pipeline', { method: 'POST', headers: { authorization: 'Bearer ' + STORE.token, 'content-type': 'application/json' }, body: JSON.stringify(commands) });
  if (!res.ok) throw new Error('store answered ' + res.status);
  const out = await res.json();
  const bad = out.find(r => r.error);
  if (bad) throw new Error(bad.error);
  return out.map(r => r.result);
}
// Days are counted in Sydney time, so "today" matches the owner's day.
const day = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
const KEEP = 400 * 24 * 3600; // daily counters are kept for about 13 months
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|curl|wget|python|node-fetch/i;
// Counts one event. "Unique visitors" uses a HyperLogLog of a one-way hash of the visitor's address and
// browser, salted with the day and a secret: Redis keeps only an estimate of how many different hashes it saw,
// not the hashes or the addresses, and the same person can't be linked across days.
async function count(req, kind, page) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || BOT.test(ua)) return;
  if (require('./_auth').isOwner(req)) return; // the site owner's own visits and downloads aren't counted
  const d = day();
  const cmds = [['INCR', `st:${kind}:${d}`], ['EXPIRE', `st:${kind}:${d}`, KEEP], ['INCR', `st:${kind}:total`]];
  if (page) cmds.push(['HINCRBY', `st:${kind}:by:${d}`, page, 1], ['EXPIRE', `st:${kind}:by:${d}`, KEEP]);
  if (kind === 'view') {
    const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const salt = process.env.STATS_SALT || process.env.ADMIN_PASSWORD || 'bidmon';
    const h = require('crypto').createHash('sha256').update(`${d}|${salt}|${ip}|${ua}`).digest('base64url').slice(0, 22);
    cmds.push(['PFADD', `st:uv:${d}`, h], ['EXPIRE', `st:uv:${d}`, KEEP]);
  }
  await redis(cmds);
}
module.exports = { redis, day, count, hasStore: () => !!STORE };
