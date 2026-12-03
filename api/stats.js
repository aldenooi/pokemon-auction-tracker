// Numbers for the admin page. Only answers with a valid admin session cookie (see api/login.js).
const { redis, day, hasStore } = require('./_store');
const { signedIn } = require('./_auth');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!signedIn(req)) return res.status(401).json({ error: 'Sign in first.' });
  if (!hasStore()) return res.status(503).json({ error: 'No database connected. Add "Upstash for Redis" in the Vercel project\'s Storage tab, then redeploy.' });
  // The chosen range plus the same number of days before it, so the page can compare with the previous period.
  const n = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
  const days = [...Array(2 * n)].map((_, i) => day(Date.now() - (2 * n - 1 - i) * 864e5));
  try {
    const cmds = [];
    for (const d of days) cmds.push(['GET', `st:view:${d}`], ['PFCOUNT', `st:uv:${d}`], ['GET', `st:download:${d}`], ['HGETALL', `st:view:by:${d}`], ['HGETALL', `st:download:by:${d}`]);
    cmds.push(['GET', 'st:view:total'], ['GET', 'st:download:total'], ['PFCOUNT', ...days.slice(n).map(d => `st:uv:${d}`)], ['PFCOUNT', ...days.slice(0, n).map(d => `st:uv:${d}`)]);
    const out = await redis(cmds);
    const rows = days.map((d, i) => {
      const [v, u, dl, pages, kinds] = out.slice(i * 5, i * 5 + 5);
      const obj = a => { const o = {}; for (let j = 0; j < (a || []).length; j += 2) o[a[j]] = +a[j + 1]; return o; };
      return { day: d, views: +v || 0, visitors: +u || 0, downloads: +dl || 0, pages: obj(pages), downloadKinds: obj(kinds) };
    });
    const [tv, td, uv, uvPrev] = out.slice(days.length * 5);
    res.status(200).json({ range: n, days: rows.slice(n), previous: rows.slice(0, n), totals: { views: +tv || 0, downloads: +td || 0, visitorsInRange: +uv || 0, visitorsPrevious: +uvPrev || 0 } });
  } catch (e) {
    console.error('stats', e.message);
    res.status(502).json({ error: 'The database is having trouble. Try again in a minute.' });
  }
};
