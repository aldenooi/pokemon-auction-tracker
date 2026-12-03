const { setCookie, sameSite } = require('./_auth');
module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' || !sameSite(req)) return res.status(405).json({ error: 'Use POST.' });
  setCookie(res, '', 0);
  res.status(200).json({ ok: true });
};
