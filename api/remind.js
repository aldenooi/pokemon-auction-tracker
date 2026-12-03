// Email reminders before an auction closes (Vercel serverless function).
//
//   POST /api/remind?op=set     {email, minutes, endsAt, title, postUrl, tz} → schedules the email, answers {id, fireAt}
//   POST /api/remind?op=cancel  {id}                                         → cancels a scheduled email
//   POST /api/remind?op=fire    (called by Upstash QStash at the chosen time) → sends the email with Brevo
//
// Nothing is kept on this site: the reminder waits inside QStash (a delayed message) until it's due.
// Set up, in the Vercel project (Settings → Environment Variables), then redeploy:
//   QSTASH_TOKEN, QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY  from Upstash QStash (free).
//     Connecting QStash from Vercel's Storage / Marketplace tab adds these by itself (any prefix is fine).
//   BREVO_API_KEY      from Brevo (free, 300 emails a day): SMTP & API → API keys.
//   REMIND_FROM_EMAIL  the sender address you verified in Brevo (Senders, domains & dedicated IPs → Senders).
const crypto = require('crypto');

// Vercel can add a prefix to variable names when a store is connected (STORAGE_QSTASH_TOKEN…).
function env(name) {
  if (process.env[name]) return process.env[name];
  const k = Object.keys(process.env).sort((a, b) => a.length - b.length).find(n => n.endsWith('_' + name) && process.env[n]);
  return k ? process.env[k] : '';
}
const QSTASH_URL = (env('QSTASH_URL') || 'https://qstash.upstash.io').replace(/\/+$/, '');
const MAX_AHEAD_MS = 7 * 24 * 3600e3 - 10 * 60e3; // QStash's free plan holds a message for at most 7 days
const MIN_AHEAD_MS = 30e3;

const ALLOWED_ORIGINS = new Set(['https://bidmon.vercel.app', 'https://aldenooi.github.io']);
const originOk = o => ALLOWED_ORIGINS.has(o) || /^chrome-extension:\/\/[a-p]{32}$/.test(o);
const clientIp = req => String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';

// A rough brake on one address setting lots of reminders (per running copy of this function).
const hits = new Map();
function tooMany(ip) {
  const hour = Math.floor(Date.now() / 3600e3), k = ip + ':' + hour;
  if (hits.size > 5000) hits.clear();
  const n = (hits.get(k) || 0) + 1;
  hits.set(k, n);
  return n > 30;
}

async function readBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 20000) break; }
  return s;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validEmail = e => typeof e === 'string' && e.length <= 254 && /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[A-Za-z]{2,}$/.test(e);
const cleanText = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const fbUrl = u => { try { const x = new URL(String(u)); return x.protocol === 'https:' && /(^|\.)facebook\.com$/.test(x.hostname) ? x.href.slice(0, 500) : ''; } catch { return ''; } };
const validTz = tz => { try { if (!tz) return 'Australia/Sydney'; new Intl.DateTimeFormat('en-AU', { timeZone: tz }); return tz; } catch { return 'Australia/Sydney'; } };

function leadText(min) {
  if (min % 1440 === 0) return min === 1440 ? '1 day' : `${min / 1440} days`;
  if (min % 60 === 0) return min === 60 ? '1 hour' : `${min / 60} hours`;
  if (min > 60) return `${Math.floor(min / 60)} h ${min % 60} min`;
  return min === 1 ? '1 minute' : `${min} minutes`;
}
function whenText(iso, tz) {
  return new Date(iso).toLocaleString('en-AU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' });
}

// QStash signs each delivery with a short JWT (HS256) that includes a hash of the body.
function verifyQstash(token, body, url) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  const keys = [env('QSTASH_CURRENT_SIGNING_KEY'), env('QSTASH_NEXT_SIGNING_KEY')].filter(Boolean);
  const ok = keys.some(key => {
    const sig = crypto.createHmac('sha256', key).update(parts[0] + '.' + parts[1]).digest('base64url');
    return sig.length === parts[2].length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(parts[2]));
  });
  if (!ok) return false;
  let claims;
  try { claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return false; }
  const now = Date.now() / 1000;
  if (claims.iss !== 'Upstash' || (claims.exp && now > claims.exp + 60) || (claims.nbf && now < claims.nbf - 60)) return false;
  if (url && claims.sub && claims.sub.split('?')[0] !== url.split('?')[0]) return false;
  const hash = crypto.createHash('sha256').update(body).digest('base64url');
  return String(claims.body || '').replace(/=+$/, '') === hash;
}

function emailHtml(r) {
  const when = whenText(r.endsAt, r.tz);
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f3ee;font-family:Arial,Helvetica,sans-serif;color:#1d1b18">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;border:1px solid #e6dfd4">
<p style="margin:0 0 8px;font-size:13px;color:#8a7f70;letter-spacing:.04em;text-transform:uppercase">Bidmon reminder</p>
<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${esc(r.title)}</h1>
<p style="margin:0 0 16px;font-size:16px">This auction closes in about <strong>${esc(leadText(r.minutes))}</strong>, at <strong>${esc(when)}</strong>.</p>
${r.postUrl ? `<p style="margin:0 0 20px"><a href="${esc(r.postUrl)}" style="display:inline-block;background:#e4572e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:bold">Open the Facebook post</a></p>` : ''}
<p style="margin:0;font-size:12px;color:#8a7f70">Anti-snipe rules can push the end time back. Check the post for the latest bids.<br>You got this because a reminder was set for this address on <a href="https://bidmon.vercel.app/" style="color:#8a7f70">Bidmon</a>. If that wasn't you, you can ignore it: each reminder is sent once.</p>
</div></body></html>`;
}

module.exports = async (req, res) => {
  const origin = String(req.headers.origin || '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const originAllowed = o => originOk(o) || o === 'https://' + host; // the site's own pages, previews included
  if (originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  const send = (code, obj) => res.status(code).json(obj);
  if (origin && !originAllowed(origin)) return send(403, { error: 'not allowed from this site' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return send(405, { error: 'use POST' });
  const op = String(req.query.op || '');
  const body = await readBody(req);

  if (op === 'fire') {
    if (!verifyQstash(req.headers['upstash-signature'], body, `https://${host}/api/remind`)) return send(401, { error: 'bad signature' });
    let r;
    try { r = JSON.parse(body); } catch { return send(400, { error: 'bad body' }); }
    const key = env('BREVO_API_KEY'), from = env('REMIND_FROM_EMAIL');
    if (!key || !from) { console.error('remind: BREVO_API_KEY or REMIND_FROM_EMAIL missing'); return send(503, { error: 'email not set up' }); }
    const out = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: from, name: 'Bidmon' },
        to: [{ email: r.email }],
        subject: `⏰ Closes in ${leadText(r.minutes)}: ${r.title}`.slice(0, 150),
        htmlContent: emailHtml(r),
        textContent: `${r.title}\nThis auction closes in about ${leadText(r.minutes)}, at ${whenText(r.endsAt, r.tz)}.\n${r.postUrl || ''}\n\nSent by Bidmon (https://bidmon.vercel.app/) because a reminder was set for this address.`,
        tags: ['auction-reminder'],
      }),
    });
    if (!out.ok) { console.error('remind: Brevo answered', out.status, await out.text().catch(() => '')); return send(502, { error: 'email service failed' }); } // QStash retries
    return send(200, { ok: true });
  }

  const token = env('QSTASH_TOKEN');
  const ready = token && env('QSTASH_CURRENT_SIGNING_KEY') && env('BREVO_API_KEY') && env('REMIND_FROM_EMAIL');
  if (!ready) return send(503, { error: 'Email reminders aren\'t switched on for this site yet.' });
  let j;
  try { j = JSON.parse(body || '{}'); } catch { return send(400, { error: 'bad body' }); }

  if (op === 'cancel') {
    const id = String(j.id || '');
    if (!/^[A-Za-z0-9_=-]{1,200}$/.test(id)) return send(400, { error: 'bad id' });
    const r = await fetch(`${QSTASH_URL}/v2/messages/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: 'Bearer ' + token } });
    // 404: already sent or already cancelled, which is fine.
    if (!r.ok && r.status !== 404) { console.error('remind cancel', r.status, await r.text().catch(() => '')); return send(502, { error: 'Couldn\'t cancel the reminder. Try again in a minute.' }); }
    return send(200, { ok: true });
  }

  if (op === 'set') {
    if (tooMany(clientIp(req))) return send(429, { error: 'Too many reminders from here. Try again later.' });
    const email = String(j.email || '').trim();
    if (!validEmail(email)) return send(400, { error: 'That email address doesn\'t look right.' });
    const minutes = Math.round(Number(j.minutes));
    if (!(minutes >= 1 && minutes <= 7 * 1440)) return send(400, { error: 'Pick between 1 minute and 7 days before the end.' });
    const ends = Date.parse(j.endsAt);
    if (!Number.isFinite(ends)) return send(400, { error: 'This auction has no end time.' });
    const fireAt = ends - minutes * 60e3, now = Date.now();
    if (fireAt < now + MIN_AHEAD_MS) return send(400, { error: 'That time has already passed. Pick a shorter time before the end.' });
    if (fireAt > now + MAX_AHEAD_MS) return send(400, { error: 'Reminders can be set up to 7 days ahead. Pick a longer time before the end, or come back closer to the day.' });
    const r = { email, minutes, endsAt: new Date(ends).toISOString(), title: cleanText(j.title, 120) || 'Your tracked auction', postUrl: fbUrl(j.postUrl), tz: validTz(String(j.tz || '')) };
    const dest = `https://${host}/api/remind?op=fire`;
    const out = await fetch(`${QSTASH_URL}/v2/publish/${dest}`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'text/plain', 'Upstash-Not-Before': String(Math.floor(fireAt / 1000)), 'Upstash-Retries': '3' },
      body: JSON.stringify(r),
    });
    const o = await out.json().catch(() => ({}));
    if (!out.ok || !o.messageId) { console.error('remind set', out.status, o); return send(502, { error: 'Couldn\'t set the reminder. Try again in a minute.' }); }
    return send(200, { id: o.messageId, fireAt: new Date(fireAt).toISOString() });
  }
  return send(400, { error: 'unknown op' });
};
