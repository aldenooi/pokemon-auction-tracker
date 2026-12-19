// Admin sign-in: a signed, HttpOnly session cookie. The signing key comes from ADMIN_PASSWORD, so changing
// the password in Vercel signs everyone out. Nothing about the session is readable by page scripts.
const crypto = require('crypto');
const COOKIE = '__Host-bm_admin';
const MAX_AGE = 7 * 24 * 3600; // stay signed in for a week
const MIN_LENGTH = 10;
const pass = () => process.env.ADMIN_PASSWORD || '';
const key = () => crypto.createHash('sha256').update('bidmon-admin-session|' + pass()).digest();
const sign = s => crypto.createHmac('sha256', key()).update(s).digest('base64url');
const eq = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim(); });
  return out;
}
function makeSession() {
  const body = Date.now() + MAX_AGE * 1000 + '.' + crypto.randomBytes(12).toString('base64url');
  return body + '.' + sign(body);
}
function signedIn(req) {
  if (pass().length < MIN_LENGTH) return false;
  const t = cookies(req)[COOKIE] || '';
  const i = t.lastIndexOf('.');
  if (i < 0) return false;
  const body = t.slice(0, i), mac = t.slice(i + 1);
  if (!eq(mac, sign(body))) return false;
  return +body.split('.')[0] > Date.now();
}
const setCookie = (res, value, maxAge) => res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`);
// "Don't count my visits": a plain cookie (middleware.js reads it too, to skip the owner's page views) that the
// owner's browsers get on admin sign-in. "1" = not counted, "0" = the owner switched it off on the admin page.
// Browsers cap cookies at 400 days; the admin page renews it on every visit.
const NOTRACK = 'bm_notrack';
const NOTRACK_AGE = 400 * 24 * 3600;
const notrackCookie = v => `${NOTRACK}=${v}; Path=/; Max-Age=${NOTRACK_AGE}; Secure; SameSite=Lax`;
const notrackPref = req => cookies(req)[NOTRACK] || '';
// The owner's own visits and downloads: marked browsers, plus any browser signed in to the admin page (unless switched off).
const isOwner = req => { const p = notrackPref(req); return p === '1' || (p !== '0' && signedIn(req)); };
const clientIp = req => String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
// Requests that change something must come from this site's own pages (same host as the request).
const sameSite = req => { const o = String(req.headers.origin || ''); if (!o) return true; try { return new URL(o).host === String(req.headers.host || ''); } catch { return false; } };
module.exports = { pass, eq, signedIn, makeSession, setCookie, notrackCookie, notrackPref, isOwner, clientIp, sameSite, MAX_AGE, MIN_LENGTH };
