/* The Facebook auction groups the tracker is built for. The post reader (parser.js) was trained on
   these groups' post templates, so posts from other groups can be read wrong and aren't tracked.
   To add a group: read a good sample of its posts into test/posts, make them pass, then list it here
   with its web address name and its number id (both appear in Facebook links). */
(function (root) {
  const GROUPS = [
    { name: 'Pokemon Australia Auctions', slug: 'pokemonauctionsaustralia', id: '4724686894233910' },
  ];
  // The group a Facebook link (or page path) belongs to: its slug or number, or null if it isn't a group link.
  const groupOf = url => ((String(url || '').match(/\/groups\/([^/?#]+)/) || [])[1] || null);
  const find = g => g && GROUPS.find(x => x.slug.toLowerCase() === String(g).toLowerCase() || x.id === String(g)) || null;
  // true / false for a group we can tell, null when the link names no group (or only Facebook's mixed feed).
  const isSupported = urlOrGroup => {
    const g = /\//.test(String(urlOrGroup || '')) ? groupOf(urlOrGroup) : urlOrGroup;
    if (!g || /^(feed|discover|joins|create)$/i.test(g)) return null;
    return !!find(g);
  };
  // The group named in a page title or link text ("Pokemon Australia Auctions | Facebook"), in case
  // Facebook shows the group under an address that isn't listed above.
  const byName = text => GROUPS.find(x => String(text || '').toLowerCase().includes(x.name.toLowerCase())) || null;
  root.PatGroups = { GROUPS, groupOf, find, isSupported, byName, names: GROUPS.map(g => g.name).join(', ') };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.PatGroups;
})(typeof window !== 'undefined' ? window : globalThis);
