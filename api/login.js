// Admin sign-in. Wrong passwords are limited: 5 per address per 15 minutes, and 30 per hour from everyone
// together, so the password can't be guessed by trying lots of them.
const { pass, eq, makeSession, setCookie, notrackCookie, notrackPref, clientIp, sameSite, MAX_AGE, MIN_LENGTH } = require('./_auth');
const { redis, hasStore } = require('./_store');
const PER_IP = 5, PER_IP_WINDOW = 15 * 60, ALL = 30, ALL_WINDOW = 3600;
async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let s = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!s) for await (const c of req) { s += c; if (s.length > 2000) break; }
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const send = (code, obj) => res.status(code).json(obj);
  if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
  if (!sameSite(req)) return send(403, { error: 'Not allowed.' });
  if (!pass()) return send(503, { error: 'Admin isn\'t set up yet: add ADMIN_PASSWORD in Vercel (Settings → Environment Variables), then redeploy.' });
  if (pass().length < MIN_LENGTH) return send(503, { error: `ADMIN_PASSWORD in Vercel is too short. Use at least ${MIN_LENGTH} characters, then redeploy.` });
  if (!hasStore()) return send(503, { error: 'No database connected. Add "Upstash for Redis" in the Vercel project\'s Storage tab, then redeploy.' });
  const ipKey = 'st:login:ip:' + clientIp(req), allKey = 'st:login:all';
  const [ipFails, allFails] = await redis([['GET', ipKey], ['GET', allKey]]);
  if (+ipFails >= PER_IP || +allFails >= ALL) {
    res.setHeader('Retry-After', String(+ipFails >= PER_IP ? PER_IP_WINDOW : ALL_WINDOW));
    return send(429, { error: 'Too many wrong passwords. Sign-in is locked for a while; try again later.' });
  }
  const { password } = await readBody(req);
  if (typeof password === 'string' && password.length <= 200 && eq(password, pass())) {
    await redis([['DEL', ipKey]]);
    setCookie(res, makeSession(), MAX_AGE);
    // Stop counting the owner's own visits on this browser, unless they switched that off on the admin page.
    if (notrackPref(req) !== '0') res.setHeader('Set-Cookie', [res.getHeader('Set-Cookie'), notrackCookie('1')]);
    return send(200, { ok: true });
  }
  const [ipN, allN] = await redis([['INCR', ipKey], ['INCR', allKey]]);
  const exp = [];
  if (ipN === 1) exp.push(['EXPIRE', ipKey, PER_IP_WINDOW]);
  if (allN === 1) exp.push(['EXPIRE', allKey, ALL_WINDOW]);
  if (exp.length) await redis(exp);
  await new Promise(r => setTimeout(r, 600));
  const left = Math.max(0, PER_IP - (+ipFails + 1));
  return send(401, { error: left ? `Wrong password. ${left} ${left === 1 ? 'try' : 'tries'} left before sign-in locks for 15 minutes.` : 'Wrong password. Sign-in is now locked for 15 minutes.' });
};
