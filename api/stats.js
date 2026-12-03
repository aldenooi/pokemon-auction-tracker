// Numbers for the admin page. Needs the ADMIN_PASSWORD environment variable set in Vercel
// (Project → Settings → Environment Variables), sent by admin.html as a Bearer token.
const crypto = require('crypto');
const { redis, day, hasStore } = require('./_store');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const pass = process.env.ADMIN_PASSWORD || '';
  if (!pass) return res.status(503).json({ error: 'Set ADMIN_PASSWORD in the Vercel project (Settings → Environment Variables), then redeploy.' });
  const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!same(given, pass)) { await new Promise(r => setTimeout(r, 800)); return res.status(401).json({ error: 'Wrong password.' }); }
  if (!hasStore()) return res.status(503).json({ error: 'No database connected. Add "Upstash for Redis" in the Vercel project\'s Storage tab, then redeploy.' });
  const n = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const days = [...Array(n)].map((_, i) => day(Date.now() - (n - 1 - i) * 864e5));
  try {
    const cmds = [];
    for (const d of days) cmds.push(['GET', `st:view:${d}`], ['PFCOUNT', `st:uv:${d}`], ['GET', `st:download:${d}`], ['HGETALL', `st:view:by:${d}`], ['HGETALL', `st:download:by:${d}`]);
    cmds.push(['GET', 'st:view:total'], ['GET', 'st:download:total'], ['PFCOUNT', ...days.map(d => `st:uv:${d}`)]);
    const out = await redis(cmds);
    const rows = days.map((d, i) => {
      const [v, u, dl, pages, kinds] = out.slice(i * 5, i * 5 + 5);
      const obj = a => { const o = {}; for (let j = 0; j < (a || []).length; j += 2) o[a[j]] = +a[j + 1]; return o; };
      return { day: d, views: +v || 0, visitors: +u || 0, downloads: +dl || 0, pages: obj(pages), downloadKinds: obj(kinds) };
    });
    const [tv, td, uv] = out.slice(days.length * 5);
    res.status(200).json({ days: rows, totals: { views: +tv || 0, downloads: +td || 0, visitorsInRange: +uv || 0 } });
  } catch (e) {
    console.error('stats', e.message);
    res.status(502).json({ error: 'The database is having trouble. Try again in a minute.' });
  }
};
