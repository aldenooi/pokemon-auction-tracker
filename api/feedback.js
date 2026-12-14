// Feedback from the website's form (feedback.html), read on the admin page.
//   POST   anyone: saves one message. Limited to 5 per visitor per hour and 300 a day from everyone together.
//   GET    admin only: the saved messages, newest first.
//   DELETE admin only: ?id=... removes one message once it's been dealt with.
// Stored: the message, its type, the optional contact the person typed, the page they came from and their
// rough browser ("Chrome on Windows"). Not stored: IP addresses. The rate limit uses a one-way hash of the
// address that expires after an hour. See privacy.html.
const crypto = require('crypto');
const { redis, hasStore } = require('./_store');
const { signedIn, sameSite, clientIp } = require('./_auth');

const LIST = 'fb:items', KEEP_ITEMS = 500;
const PER_IP = 5, PER_IP_WINDOW = 3600, ALL = 300, ALL_WINDOW = 24 * 3600;
const KINDS = new Set(['bug', 'idea', 'other']);
const MAX_MESSAGE = 2000, MAX_CONTACT = 120;

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let s = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!s) for await (const c of req) { s += c; if (s.length > 10000) break; }
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
function browserOf(ua) {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other browser';
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'other';
  return b + ' on ' + os;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const send = (code, obj) => res.status(code).json(obj);
  if (!hasStore()) return send(503, { error: 'Feedback can\'t be saved right now. Please try again later.' });

  if (req.method === 'GET') {
    if (!signedIn(req)) return send(401, { error: 'Sign in first.' });
    try {
      const raw = await redis([['LRANGE', LIST, 0, KEEP_ITEMS - 1]]);
      const items = (raw[0] || []).map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
      return send(200, { items });
    } catch (e) { console.error('feedback', e.message); return send(502, { error: 'The database is having trouble. Try again in a minute.' }); }
  }

  if (req.method === 'DELETE') {
    if (!signedIn(req)) return send(401, { error: 'Sign in first.' });
    if (!sameSite(req)) return send(403, { error: 'Not allowed.' });
    const id = clean(req.query.id, 40);
    try {
      const [all] = await redis([['LRANGE', LIST, 0, KEEP_ITEMS - 1]]);
      const hit = (all || []).find(s => { try { return JSON.parse(s).id === id; } catch { return false; } });
      if (hit) await redis([['LREM', LIST, 1, hit]]);
      return send(200, { ok: true });
    } catch (e) { console.error('feedback', e.message); return send(502, { error: 'The database is having trouble. Try again in a minute.' }); }
  }

  if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
  if (!sameSite(req)) return send(403, { error: 'Not allowed.' });
  const body = await readBody(req);
  // Bots fill in every box, including one people never see. Pretend it worked so they don't retry.
  if (clean(body.website, 200)) return send(200, { ok: true });
  const kind = KINDS.has(body.kind) ? body.kind : 'other';
  const message = clean(body.message, MAX_MESSAGE + 1);
  const contact = clean(body.contact, MAX_CONTACT + 1);
  if (message.length < 3) return send(400, { error: 'Please write a little more before sending.' });
  if (message.length > MAX_MESSAGE) return send(400, { error: `Please keep it under ${MAX_MESSAGE} characters.` });
  if (contact.length > MAX_CONTACT) return send(400, { error: `The contact box takes up to ${MAX_CONTACT} characters.` });
  let page = clean(body.page, 100);
  if (!/^\/[\w\-./]*$/.test(page)) page = '';

  const ipHash = crypto.createHash('sha256').update('bidmon-feedback|' + (process.env.STATS_SALT || process.env.ADMIN_PASSWORD || '') + '|' + clientIp(req)).digest('base64url').slice(0, 22);
  const ipKey = 'fb:rl:' + ipHash, allKey = 'fb:rl:all';
  try {
    const [ipN, allN] = await redis([['INCR', ipKey], ['INCR', allKey]]);
    const exp = [];
    if (ipN === 1) exp.push(['EXPIRE', ipKey, PER_IP_WINDOW]);
    if (allN === 1) exp.push(['EXPIRE', allKey, ALL_WINDOW]);
    if (exp.length) await redis(exp);
    if (ipN > PER_IP || allN > ALL) {
      res.setHeader('Retry-After', String(ipN > PER_IP ? PER_IP_WINDOW : ALL_WINDOW));
      return send(429, { error: 'Thanks, that\'s a lot of feedback at once. Please try again in an hour.' });
    }
    const item = {
      id: Date.now().toString(36) + crypto.randomBytes(4).toString('hex'),
      at: new Date().toISOString(),
      kind, message, contact, page,
      browser: browserOf(String(req.headers['user-agent'] || '')),
    };
    await redis([['LPUSH', LIST, JSON.stringify(item)], ['LTRIM', LIST, 0, KEEP_ITEMS - 1], ['INCR', 'fb:total']]);
    return send(200, { ok: true });
  } catch (e) {
    console.error('feedback', e.message);
    return send(502, { error: 'Your feedback couldn\'t be saved just now. Please try again in a minute.' });
  }
};
