// The extension download link points here: it counts the download, then sends the browser to the zip on GitHub.
const { count } = require('./_store');
const ZIP = 'https://github.com/aldenooi/pokemon-auction-tracker/archive/refs/heads/main.zip';
module.exports = async (req, res) => {
  try { await count(req, 'download', req.query.from === 'update' ? 'update' : 'new'); } catch (e) { console.error('stats', e.message); }
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(302, { Location: ZIP });
  res.end();
};
