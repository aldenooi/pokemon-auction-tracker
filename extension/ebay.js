/* Reads eBay's sold-listings search page and works out the average sold price.
   Used by the eBay page script and by the tests. */
(function (root) {
  const strip = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;|&#160;/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  const STOP = /^(the|and|of|holo|card|cards|pokemon|pokémon|tcg|x|1|a|with|in|for|new)$/;

  function searchUrl(query, site = 'au') {
    const host = site === 'us' ? 'www.ebay.com' : 'www.ebay.com.au';
    return `https://${host}/sch/i.html?_nkw=${encodeURIComponent(query)}&LH_Sold=1&LH_Complete=1&_sop=13&_ipg=60${/\.com\.au$/.test(host) ? '&LH_PrefLoc=1' : ''}`;
  }

  // Card numbers written differently are the same number: "117 / 84", "(117/84)", "117/084" all read "117/84".
  const num = s => s.replace(/(\d)\s*\/\s*0*(\d)/g, '$1/$2').replace(/(^|[^\d])0+(\d+\/)/g, '$1$2');

  // A listing counts as the same item when it has the grade (if any) and most of the search words.
  function matcher(query, grade) {
    const g = (grade || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const q = (query || '').toLowerCase();
    const words = num(q.replace(g, ' ')).split(/[^a-z0-9/#é]+/).filter(w => w.length > 1 && !STOP.test(w));
    return title => {
      const t = num(title.toLowerCase().replace(/\s+/g, ' '));
      // The grade, written "PSA 9" or "PSA9".
      if (g && !new RegExp(`\\b${g.replace('.', '\\.').replace(' ', '\\s*')}(?![\\d.])`).test(t)) return false;
      // A number in the search ("151", "117/84") must be in the title as a whole number ("151C" is another product).
      // Leading zeros don't matter ("005", "#5", "05/165").
      const numRe = w => new RegExp(`(^|[^a-z0-9])${w.replace(/^0+(?=\d)/, '').replace(/[^\w]/g, '\\$&').replace(/^/, '0*').replace(/\\\/(?=\d)/, '\\/0*')}(?![a-z0-9])`);
      if (words.some(w => /\d/.test(w) && !numRe(w).test(t))) return false;
      // Another language's product ("Chinese 151C" when searching a Japanese or English box) isn't the same item.
      const LANG = /\b(japanese|chinese|korean|thai|indonesian|german|french|italian|spanish)\b/g;
      const want = (q.match(LANG) || []);
      if ((t.match(LANG) || []).some(l => !want.includes(l))) return false;
      if (want.length && /\benglish\b/.test(t)) return false;
      if (!words.length) return true;
      return words.filter(w => t.includes(w)).length / words.length >= 0.6;
    };
  }

  // What the buyer paid for delivery on top of the price: "+AU $13.44 delivery", "+$5.00 postage", "Free delivery" (0).
  // null when the listing doesn't say (e.g. local pickup only).
  function shipping(text) {
    const m = text.match(/\+\s*(?:AU|US|A|C)?\s*\$\s*([\d,]+(?:\.\d{1,2})?)\s*(?:delivery|postage|shipping)/i);
    if (m) return parseFloat(m[1].replace(/,/g, ''));
    if (/\bfree\s+(?:delivery|postage|shipping)\b/i.test(text)) return 0;
    return null;
  }

  // soldPage: the search was filtered to sold listings (LH_Sold=1), so a listing whose sold date can't be read
  // still counts when no listing on the page has a readable date (eBay keeps changing how it writes them).
  function parseSold(html, query, grade, opts = {}) {
    const ok = matcher(query, grade);
    // Each result is an <li>: "s-item" (old), "s-card" (2025) or "su-item-card" (Dec 2026).
    const chunks = html.split(/<li\b[^>]*class="[^"]*\b(?:s-item|s-card|su-item-card)\b/).slice(1);
    const sales = [], undated = [];
    const diag = { listings: 0, matched: 0, dated: 0 };
    for (const chunk of chunks) {
      const titleM = chunk.match(/class="[^"]*\b(?:s-item|s-card|su-item-card)__title\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|h3|a)>/);
      const priceM = chunk.match(/class="[^"]*\b(?:s-item|s-card|su-item-card)__price\b[^"]*"[^>]*>([\s\S]*?)<\/span>/);
      if (!titleM || !priceM) continue;
      const title = strip(titleM[1]).replace(/^New listing\s*/i, '');
      const priceText = strip(priceM[1]);
      if (/shop on ebay/i.test(title)) continue;
      diag.listings++;
      if (/\bto\b/i.test(priceText) || !ok(title)) continue;
      diag.matched++;
      const price = parseFloat((priceText.match(/[\d,]+(?:\.\d{2})?/) || [''])[0].replace(/,/g, ''));
      if (!price) continue;
      const text = strip(chunk);
      const dateM = text.match(/Sold\s*(?:on\s*)?:?\s*((?:\d{1,2}\s+[A-Z][a-z]{2,8}\.?,?\s+\d{4})|(?:[A-Z][a-z]{2,8}\.?\s+\d{1,2},?\s+\d{4})|(?:\d{1,2}\/\d{1,2}\/\d{2,4}))/i);
      // A crossed-out price is the asking price of a "Best offer accepted" sale: eBay hides what it really sold for.
      // Kept, but marked, so it's only used when there are no sales with a real price.
      const bestOffer = /strikethrough|line-through|<s>|<del>|<s\s|<del\s/i.test(priceM[0] + priceM[1]) || /best offer accepted/i.test(text);
      const linkM = chunk.match(/href="(https:\/\/www\.ebay\.com(?:\.au)?\/itm\/[^"?]+)/);
      const sale = { title, price, currency: /US\s*\$/.test(priceText) ? 'USD' : 'AUD', soldDate: dateM ? dateM[1] : '', url: linkM ? linkM[1] + '?nordt=true&orig_cvip=true' : '' };
      if (bestOffer) sale.bestOffer = true;
      const ship = shipping(text);
      if (ship != null) sale.ship = ship;
      // Only sold listings count: one without a "Sold <date>" mark is a live listing eBay mixed in.
      if (dateM) { diag.dated++; sales.push(sale); } else undated.push(sale);
    }
    const out = !sales.length && opts.soldPage ? undated : sales;
    out.diag = diag;
    return out;
  }

  // Average of the most recent sales (up to 10). With 5 or more, the highest and lowest are
  // left out so one odd sale doesn't skew it.
  // Sales with a real price come first; "Best offer accepted" sales (asking price only) are used only when there are none.
  function summarise(all) {
    const real = all.filter(s => !s.bestOffer);
    const sales = real.length ? real : all;
    const recent = sales.slice(0, 10);
    if (!recent.length) return { count: 0 };
    let prices = recent.map(s => s.price).sort((a, b) => a - b);
    if (prices.length >= 5) prices = prices.slice(1, -1);
    const average = Math.round(prices.reduce((t, p) => t + p, 0) / prices.length);
    return { count: recent.length, average, price: average, latest: recent[0].price, soldDate: recent[0].soldDate, title: recent[0].title, itemUrl: recent[0].url, currency: recent[0].currency, ...(real.length ? {} : { bestOffer: true }) };
  }

  const api = { searchUrl, parseSold, summarise, matcher, shipping };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EbaySold = api;
})(typeof self !== 'undefined' ? self : globalThis);
