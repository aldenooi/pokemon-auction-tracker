// Counts a page view. site.js calls this once per page load on bidmon.vercel.app.
// Nothing personal is stored: see the note in _store.js and privacy.html.
const { count } = require('./_store');
const PAGES = new Set(['/', '/index.html', '/app.html', '/guide.html', '/contact.html', '/privacy.html', '/terms.html', '/feedback.html', '/404.html']);
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const origin = String(req.headers.origin || '');
  if (req.method !== 'POST' || (origin && origin !== 'https://bidmon.vercel.app')) return res.status(204).end();
  let page = String(req.query.p || '/');
  if (page === '/') page = '/index.html';
  if (!PAGES.has(page)) page = 'other';
  try { await count(req, 'view', page); } catch (e) { console.error('stats', e.message); }
  res.status(204).end();
};
