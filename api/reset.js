// Admin "Reset stats": deletes every visit and download count so counting starts again from zero.
// Sign-in lockout counters (st:login:*) are left alone. Only answers a signed-in admin, from this site's own pages.
const { redis, hasStore } = require('./_store');
const { signedIn, sameSite } = require('./_auth');
const PATTERNS = ['st:view:*', 'st:download:*', 'st:uv:*'];
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' || !sameSite(req)) return res.status(405).json({ error: 'Use POST.' });
  if (!signedIn(req)) return res.status(401).json({ error: 'Sign in first.' });
  if (!hasStore()) return res.status(503).json({ error: 'No database connected.' });
  try {
    const keys = new Set();
    for (const p of PATTERNS) {
      let cursor = '0', rounds = 0;
      do {
        const [[next, found]] = await redis([['SCAN', cursor, 'MATCH', p, 'COUNT', 1000]]);
        (found || []).forEach(k => keys.add(k));
        cursor = String(next);
      } while (cursor !== '0' && ++rounds < 200);
    }
    const list = [...keys];
    for (let i = 0; i < list.length; i += 500) await redis([['DEL', ...list.slice(i, i + 500)]]);
    res.status(200).json({ ok: true, deleted: list.length });
  } catch (e) {
    console.error('reset', e.message);
    res.status(502).json({ error: 'The database is having trouble. Nothing may have been reset; try again in a minute.' });
  }
};
