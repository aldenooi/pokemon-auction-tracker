/* Pokémon Auction Tracker: auction list, storage and the eBay comparison. Parsing lives in parser.js. */
(function () {
  // On the website, the extension is reached through bridge.js; inside the extension, directly.
  const chrome = window.patBridge || window.chrome;
  const P = window.AuctionParser;
  // Bump with every change to the website, so you can see which version you have open.
  const SITE_VERSION = '0.52.0';
  const $ = id => document.getElementById(id);
  // The browser can keep an older copy of the page for a few minutes after an update, while this code is
  // always the newest: if the page is older than this code expects, load the page again fresh (once).
  const PAGE_VERSION = '12';
  const pageMeta = document.querySelector('meta[name="pat-page"]');
  if (location.protocol.startsWith('http') && (!pageMeta || pageMeta.content !== PAGE_VERSION)) {
    let tried = null; try { tried = sessionStorage.getItem('patFresh'); } catch {}
    if (tried !== PAGE_VERSION) { try { sessionStorage.setItem('patFresh', PAGE_VERSION); } catch {} location.replace(location.pathname + (location.search ? location.search + '&' : '?') + 'fresh=' + Date.now() + location.hash); return; }
  }
  const ZONE_CHOICES = [
    ['QLD', 'QLD'],
    ['NSW', 'NSW / ACT'],
    ['VIC', 'VIC'],
    ['TAS', 'TAS'],
    ['SA', 'SA'],
    ['NT', 'NT'],
    ['WA', 'WA'],
    ['NZ', 'New Zealand'],
  ];
  // The example always ends tomorrow, so a first-time visitor sees a live auction rather than an ended one.
  const exampleDate = (() => { const d = new Date(Date.now() + 864e5); return [d.getDate(), d.getMonth() + 1].map(n => String(n).padStart(2, '0')).join('/') + '/' + d.getFullYear(); })();
  const dropHint = matchMedia('(pointer: coarse)').matches ? 'Card photo: tap to choose a photo or screenshot' : 'Card photo: paste a screenshot (Ctrl/Cmd+V), drop an image, or tap to choose';
  { const dt = document.getElementById('dropText'); if (dt) dt.textContent = dropHint; }
  const EXAMPLE = `HUGE AUCTION! - ENDS 9:00pm QLD TIME 🔥
⭐️ MINT CONDITION PSA 10 GENGAR !!!! ⭐️
😮 NO RESERVE 😮
📦 POSTAGE - $15 TRACKED POSTAGE
📈 Bidding Rules:
➡️ Minimum $1 increments up to $50
➡️ Minimum $5 increments after $50
🕒 Auction ends:
📅 ${exampleDate}
QLD - 9:00pm
⚠️ Anti-snipe rule in place:
⏱️ +5 mins within the last 5 mins
Alex Carter
 ·
500
Reply
Jamie O'Brien
 ·
F
Reply`;

  let auctions = [];
  // False until the saved auctions have arrived (from the extension, or this browser), so the page
  // shows loading cards instead of flashing "Nothing tracked yet" on every refresh.
  let loaded = false;
  let store = null;
  let pendingImage = null;
  let parsed = null;
  let benchUrl = ''; // the Facebook link that came with a shared post, saved as the auction's link

  /* ---------- sharing from a phone ----------
     The tracker can be opened with a post in its address (app.html?text=…&url=…). Android's share sheet
     does this once the tracker is installed (manifest.webmanifest share_target), and an iPhone Shortcut
     does the same from the iOS share sheet. Sharing a post that's already tracked updates its bid. */
  // Phone sync was removed: forget any pairing a phone saved.
  try { localStorage.removeItem('pat.phoneSync'); localStorage.removeItem('pat.phoneSync.overlay'); } catch {}
  const FB_LINK = /https?:\/\/(?:[\w-]+\.)?(?:facebook\.com|fb\.com|fb\.me|fb\.watch)\/[^\s<>"']+/i;
  const shared = (() => {
    const q = new URLSearchParams(location.search);
    const text = (q.get('text') || '').trim(), url = (q.get('url') || '').trim(), title = (q.get('title') || '').trim();
    if (!text && !url && !title) return null;
    try { history.replaceState(null, '', location.pathname + location.hash); } catch {}
    const link = (FB_LINK.exec(url) || FB_LINK.exec(text) || FB_LINK.exec(title) || [''])[0];
    // A shared link on its own carries no post text, so don't paste just the link into the box.
    const body = [title, text].filter(Boolean).join('\n').replace(FB_LINK, '').trim();
    return { text: body.length > 15 ? body : '', url: link || (/^https?:/.test(url) ? url : '') };
  })();
  // The post's opening words identify it, so pasting the same post again finds the one already tracked.
  const postKey = raw => { const k = String(raw || '').toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^a-z0-9$]+/g, '').slice(0, 120); return k.length >= 40 ? k : ''; };
  function findTracked(raw, url) {
    const key = postKey(raw);
    return auctions.find(a => !a.dismissed && ((url && a.postUrl === url) || (key && postKey(a.raw) === key))) || null;
  }
  async function readClipboard() {
    try { return await navigator.clipboard.readText(); } catch { return null; }
  }

  /* ---------- storage: the artifact's shared database when available, else this browser ---------- */
  const LS_KEY = 'slabwatch.auctions.v1';
  function localStore() {
    const read = () => { try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; } };
    const write = list => { try { localStorage.setItem(LS_KEY, JSON.stringify(list)); return true; } catch { return false; } };
    let listener = () => {};
    return {
      kind: 'local',
      subscribe(cb) { listener = cb; cb(read()); },
      async save(a) {
        const list = read().filter(x => x.id !== a.id); list.push(a);
        if (!write(list)) throw new Error('This browser would not save. The photo may be too large, or storage is blocked.');
        listener(list);
      },
      async remove(id) { const list = read().filter(x => x.id !== id); write(list); listener(list); },
    };
  }
  function dbStore(db) {
    const col = db.collection('auctions');
    return {
      kind: 'db',
      subscribe(cb, onErr) { col.onSnapshot(s => cb(s.docs.map(d => ({ ...d.data(), id: d.id }))), onErr); },
      save(a) { const { id, ...body } = a; return col.doc(id).set(JSON.parse(JSON.stringify(body))); },
      remove(id) { return col.doc(id).delete(); },
    };
  }
  // Chrome extension: one storage key per auction, so the dashboard and background never overwrite each other.
  function chromeStore() {
    const area = chrome.storage.local;
    const all = async () => Object.entries(await area.get(null)).filter(([k]) => k.startsWith('auction:')).map(([, v]) => v);
    return {
      kind: 'chrome',
      async subscribe(cb) {
        cb(await all());
        chrome.storage.onChanged.addListener(async (_c, name) => { if (name === 'local') cb(await all()); });
      },
      save(a) { return area.set({ ['auction:' + a.id]: a }); },
      // Change only these fields on the saved auction, so a change made meanwhile (an eBay or
      // PriceCharting result, new bids) isn't overwritten by this page's older copy.
      async patch(id, patch) { const k = 'auction:' + id; const cur = (await area.get(k))[k]; if (cur) await area.set({ [k]: { ...cur, ...patch } }); },
      remove(id) { return area.remove('auction:' + id); },
    };
  }
  const inExtension = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && chrome.runtime && chrome.runtime.id;

  async function initStore() {
    if (inExtension) return chromeStore();
    if (window.claude && typeof window.claude.use === 'function') {
      try {
        const db = await Promise.race([window.claude.use('db'), new Promise(r => setTimeout(() => r(null), 8000))]);
        if (db) return dbStore(db);
      } catch { /* fall through to this browser */ }
    }
    return localStore();
  }

  /* ---------- helpers ---------- */
  const money = v => v == null || isNaN(v) ? '—' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 2 });
  const numOrNull = v => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Links built from saved auction data only ever point at a web page (never javascript: or data:).
  const safeHref = u => { const t = String(u ?? '').trim(); return esc(/^https?:\/\//i.test(t) ? t : '#'); };
  const zoneOf = label => P.ZONES[label] || P.ZONES.QLD;

  // datetime-local value (wall clock in the post's zone) <-> ISO instant
  function wallToIso(value, zoneLabel) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || '');
    if (!m) return null;
    const off = P.zoneOffset(zoneOf(zoneLabel), +m[1], +m[2] - 1, +m[3]);
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - off * 60000).toISOString();
  }
  function isoToWall(iso, zoneLabel) {
    if (!iso) return '';
    const t = new Date(iso);
    const z = zoneOf(zoneLabel);
    let off = P.zoneOffset(z, t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    const w = new Date(t.getTime() + off * 60000);
    const pad = n => String(n).padStart(2, '0');
    return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}T${pad(w.getUTCHours())}:${pad(w.getUTCMinutes())}`;
  }
  function zoneTimeText(iso, zoneLabel) {
    const wall = isoToWall(iso, zoneLabel);
    if (!wall) return '';
    const [d, t] = wall.split('T');
    const [y, mo, da] = d.split('-').map(Number);
    let [h, mi] = t.split(':').map(Number);
    const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
    const day = new Date(Date.UTC(y, mo - 1, da)).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `${day}, ${h}:${String(mi).padStart(2, '0')}${ap} ${zoneLabel}`;
  }
  // The viewer's own region, named the way sellers write it (NSW, QLD...), from the computer's time zone.
  const REGION_BY_TZ = {
    'Australia/Sydney': 'NSW', 'Australia/Canberra': 'ACT', 'Australia/ACT': 'ACT', 'Australia/NSW': 'NSW', 'Australia/Melbourne': 'VIC', 'Australia/Victoria': 'VIC',
    'Australia/Hobart': 'TAS', 'Australia/Tasmania': 'TAS', 'Australia/Brisbane': 'QLD', 'Australia/Queensland': 'QLD', 'Australia/Lindeman': 'QLD',
    'Australia/Adelaide': 'SA', 'Australia/South': 'SA', 'Australia/Broken_Hill': 'NSW', 'Australia/Darwin': 'NT', 'Australia/North': 'NT',
    'Australia/Perth': 'WA', 'Australia/West': 'WA', 'Pacific/Auckland': 'NZ',
  };
  const viewerTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
  const viewerRegion = REGION_BY_TZ[viewerTz] || '';
  function localTimeText(iso) {
    const t = new Date(iso);
    const day = t.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
    const time = t.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, '').toLowerCase();
    const where = viewerRegion || t.toLocaleTimeString('en-AU', { timeZoneName: 'short' }).split(' ').pop();
    return `${day}, ${time} ${where}`;
  }
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
  }
// Photos you removed with "Not this post" in the photo viewer stay hidden.
const photoKey = u => String(u).split('?')[0].split('/').pop();
// Not the post's own photos (saved by older versions): video/reel thumbnails, stories, Instagram, ads,
// profile pictures, and previews of links to other sites.
const NOT_PHOTO = /\/\/external[.-]|safe_image|\/t15\.|\/t51\.|\/t45\.|\/t39\.30808-1\/|\/t1\.30497-1\//;
const photos = a => (a.images && a.images.length ? a.images : a.image ? [a.image] : []).filter(u => !NOT_PHOTO.test(String(u)) && !(a.hiddenPhotos || []).includes(photoKey(u)));

function countdownText(iso) {
    if (!iso) return { text: 'No end time', soon: false, ended: false };
    let s = Math.floor((new Date(iso) - Date.now()) / 1000);
    if (s <= 0) return { text: 'Ended', soon: false, ended: true };
    const d = Math.floor(s / 86400); s %= 86400;
    const h = Math.floor(s / 3600); s %= 3600;
    const m = Math.floor(s / 60); s %= 60;
    const text = d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s` : `${m}m ${String(s).padStart(2, '0')}s`;
    return { text, soon: !d && !h && m < 10, ended: false };
  }

  // Price you'd actually pay (bid + postage) against the last eBay sale.
  // A price typed in by hand wins over the automatic eBay lookup.
  // Market value: a value you typed in Fix details wins; then the eBay AU average of recent sales;
  // then PriceCharting (in AUD) when there's no eBay average. Times the quantity.
  // eBay AU sold by default; switch a card to PriceCharting with the buttons on it when its eBay price
  // looks wrong. A card on eBay with no eBay price yet uses PriceCharting if it has one.
  // One card of a several-card auction, priced on its own (eBay AU sold, saved per card).
  const itemAuction = (a, i) => ({ ...a, multi: false, items: null, cardName: a.items[i].name, cardNumber: a.items[i].number, setName: a.items[i].set, ebayQuery: null, qty: 1, ebayAuto: (a.ebayItems || {})[i] || {}, itemIndex: i });
  const multiMarket = a => { const each = a.items.map((_, i) => ebayMarket(itemAuction(a, i))); return each.every(Boolean) ? { average: each.reduce((t, x) => t + x.average, 0), each } : { average: null, each }; };
  // Several cards in one listing ("Seq Set Pikachu PSA 10", "set of 3", "trio", "x3 slabs"): no one market price.
  // "4x ETB" is sealed product priced per item, so a count only counts here when it isn't sealed product.
  const SEVERAL_CARDS = /\b((sars?|sirs?|irs?|ars?|chr|csr|full\s*arts?|alt\s*arts?|holos?|slabs?|cards?|singles)\s*(collection|binder)|seq(uential)?\.?\s*set|sequential|complete\s*set|master\s*set|set\s*of\s*\d+|trio|duo|pair|\d+\s*(slabs|cards|singles)|slabs)\b/i;
  // "30/30" with "full set" in the post: every card of the set, not card number 30.
  // How many of a set's cards a lot has ("30/30", "18/30 cards"), or null. A raw "30/30" saved before the
  // parser knew this is read the same way (a graded slab keeps its number).
  const setCountOf = a => {
    if (a.setCount) return a.setCount;
    const m = !a.grade && String(a.cardNumber || '').match(/^(\d+)\/(\d+)$/);
    return m && +m[1] === +m[2] ? { have: +m[1], of: +m[2] } : null;
  };
  const fullSet = a => !!setCountOf(a);
  const setCountLabel = c => c.have === c.of ? `Full set (${c.of} cards)` : `${c.have} of ${c.of} cards (lot)`;
  const severalCards = a => !!(a.multi || a.wholeLot || fullSet(a) || SEVERAL_CARDS.test(a.cardName || '') || SEVERAL_CARDS.test(a.title || '') ||
    (!productKind(a.cardName) && /\b\d+\s*x\b|\bx\s*\d+\b/i.test(a.cardName || '')));
  const marketSource = a => {
    if (a.ebaySold != null) return 'typed';
    if (severalCards(a)) return null; // several cards: no one market price to compare with
    if (a.wholeLot) return null;
    if (a.priceSource === 'pc') return pcPrice(a) ? 'pc' : tcgPrice(a) ? 'tcg' : null;
    return ebayMarket(a) ? 'ebay' : pcPrice(a) ? 'pc' : tcgPrice(a) ? 'tcg' : null;
  };
  const marketPrice = a => {
    const src = marketSource(a);
    if (src === 'typed') return a.ebaySold;
    if (src === 'multi') return multiMarket(a).average;
    if (src === 'ebay') return ebayMarket(a).average * qtyOf(a);
    if (src === 'pc') return pcPrice(a).aud * qtyOf(a);
    if (src === 'tcg') return tcgPrice(a).aud * qtyOf(a);
    return null;
  };
  // Google Lens with the auction's photo: finds the exact card or product when the title isn't enough.
  const lensUrl = u => `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(u)}`;
  const qtyOf = a => (a.qty > 1 ? a.qty : 1);

  // Pokémon names (vendor/pokemon-names.json, the list the photo reader uses), to tell which Pokémon an eBay title is about.
  // Names are looked up word by word (one Map lookup per word, pair and triple of words), and each title's
  // answer is remembered: the average is worked out for every card on every render.
  let monNames = null;
  const monCache = new Map();
  const monNorm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’.]/g, '').replace(/[^a-z0-9♀♂]+/g, ' ').trim();
  async function loadMonNames() {
    try {
      const list = await (await fetch(new URL('vendor/pokemon-names.json', document.baseURI))).json();
      const map = new Map();
      for (const n of list) { const k = monNorm(n); if (k.length >= 3 && k.split(' ').length <= 3) map.set(k, n.toLowerCase()); }
      monNames = map; monCache.clear();
      render();
    } catch { /* no list (e.g. inside the extension): sales aren't checked by Pokémon */ }
  }
  function monsIn(t) {
    if (!monNames) return [];
    const key = String(t || '');
    let hit = monCache.get(key);
    if (hit) return hit;
    const w = monNorm(key).split(' '), found = new Set();
    for (let i = 0; i < w.length; i++) for (let len = 1; len <= 3 && i + len <= w.length; len++) { const n = monNames.get(w.slice(i, i + len).join(' ')); if (n) found.add(n); }
    hit = [...found];
    if (monCache.size > 5000) monCache.clear();
    monCache.set(key, hit);
    return hit;
  }

  // eBay AU average, worked out from the sales the extension saved (with their sold dates):
  // the 10 most recent sales from the 90 days before the auction was posted (widened to 180 or
  // 365 days if there are fewer than 3), dropping the highest and lowest when there are 5 or more.
  const DAY = 86400e3;
  // eBay sends an ended listing's link on to the seller's live copy of it unless told not to ("nordt"), so a
  // sale's link opens the sold record itself.
  const soldLink = u => /\/itm\//.test(u) && !/nordt=/.test(u) ? u + (u.includes('?') ? '&' : '?') + 'nordt=true&orig_cvip=true' : u;
  function ebayMarket(a) {
    const auto = a.ebayAuto || {};
    let all = (auto.sales || []).filter(s => s.currency !== 'USD' && s.price > 0).map(s => ({ ...s, paid: s.price + (s.ship > 0 ? s.ship : 0), title: String(s.title || '').replace(/\s*Opens in a new (window or tab|tab or window)\s*$/i, ''), t: Date.parse(s.soldDate) || null }));
    // Sales you marked "Not this item" on the card are left out for good.
    const excluded = new Set(a.ebayExcluded || []);
    const removed = all.filter(s => excluded.has(saleKey(s))).length;
    if (removed) all = all.filter(s => !excluded.has(saleKey(s)));
    // Only sold listings: one saved without a sold date was a live listing on the page (older extension versions kept them).
    if (all.some(s => s.t)) all = all.filter(s => s.t);
    // Only sales of this exact card, when its number is known (eBay also lists near matches).
    let sales = a.cardNumber ? all.filter(s => sameNumber(s.title || '', a.cardNumber)) : all;
    // Only sales of this Pokémon: a "Machamp Base Set Holo" search also brings up Lapras, Electrode and Moltres
    // from the same set. A title naming 3 or more Pokémon is a lot.
    const mons = productKind(a.cardName) && !isSingleCard(a) ? [] : monsIn(singleName(a));
    if (mons.length) sales = sales.filter(s => { const m = monsIn(s.title || ''); return m.length < 3 && mons.some(x => m.includes(x)); });
    // Raw card: leave out graded copies. Graded card: keep only the same grade (e.g. PSA 10).
    const gm = (a.grade || '').match(/^(\w+)\s*([\d.]+)$/);
    const before = sales.length;
    if (gm) sales = sales.filter(s => new RegExp(`\\b${gm[1]}\\s*${gm[2].replace('.', '\\.')}(?![\\d.])`, 'i').test(s.title || ''));
    else if (isSingleCard(a) || mons.length) sales = sales.filter(s => !GRADED_TITLE.test(s.title || ''));
    const otherGrade = before - sales.length;
    // Sealed product: only the same kind (a booster box's average leaves out ETBs, bundles and packs).
    const kind = !isSingleCard(a) && productKind(a.cardName);
    const beforeKind = sales.length;
    if (kind) sales = sales.filter(s => productKind(s.title) === kind);
    // Sealed product: leave out sales that name another set ("Sealed Mega Evolution box" isn't priced from Pitch Black or
    // Delta Reign boxes), and "Enhanced" boxes unless this one is.
    if (kind) {
      const mine = a.cardName + ' ' + (a.setName || '') + ' ' + (a.title || '');
      // The sets this auction names ("Mega Evolutions" is the Mega Evolution set, not also XY "Evolutions").
      let own = setsIn(mine);
      own = own.filter(n => !own.some(o => o !== n && (o + 's').includes(n)));
      const strong = own.filter(n => !seriesNames.has(n));
      // A series name in the title ("Mega Evolution: Pitch Black") doesn't count against it; another set's name does.
      const other = s => setsIn(s.title || '').some(n => !seriesNames.has(n) && !own.some(o => o.includes(n) || n.includes(o)));
      const named = s => !strong.length || setsIn(s.title || '').some(n => strong.includes(n));
      const same = sales.filter(s => (!own.length || (!other(s) && named(s))) && (/enhanced/i.test(mine) || !/enhanced/i.test(s.title || '')));
      if (same.length) sales = same;
    }
    // Sealed product from a named set: only that set (a "Pitch Black" box isn't priced from a "Base Set Enhanced" box).
    const setWords = kind && a.setName ? (a.setName.toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length > 2 && !/^(pokemon|tcg|the|and|set|english|japanese|mega|evolution|scarlet|violet|sword|shield)$/.test(w)) : [];
    if (setWords.length) { const same = sales.filter(s => setWords.every(w => (s.title || '').toLowerCase().includes(w))); if (same.length) sales = same; }
    const otherKind = beforeKind - sales.length;
    // Searched as one item (a lot's price is one item's times the quantity): leave out lots and bundles ("3 ETBs total", "x2", "bundle"), which inflate the average.
    const beforeLots = sales.length;
    sales = sales.filter(s => !LOT_TITLE.test(s.title || '') && !lotQty(s.title || ''));
    const lots = beforeLots - sales.length;
    // "Best offer accepted" sales only show the asking price (eBay hides what was paid): used only when there's nothing better.
    const real = sales.filter(s => !s.bestOffer);
    const bestOffer = !real.length && sales.length > 0;
    if (real.length) sales = real;
    if ((a.cardNumber || mons.length) && all.length && !sales.length) return null;
    if (!sales.length) return auto.average && auto.currency !== 'USD' ? { average: auto.average, count: auto.count, legacy: true } : null;
    const ref = new Date(a.addedAt || auto.checkedAt || Date.now()).getTime();
    let days = null, pool = [];
    for (const w of [90, 180, 365]) { pool = sales.filter(s => s.t && s.t >= ref - w * DAY); days = w; if (pool.length >= 3) break; }
    if (pool.length < 3) { pool = sales; days = null; }
    const used = [...pool].sort((x, y) => (y.t || 0) - (x.t || 0)).slice(0, 10);
    const byPrice = [...used].sort((x, y) => x.paid - y.paid);
    const dropped = byPrice.length >= 5 ? [byPrice[0], byPrice[byPrice.length - 1]] : [];
    const kept = byPrice.length >= 5 ? byPrice.slice(1, -1) : byPrice;
    const average = Math.round(kept.reduce((t, x) => t + x.paid, 0) / kept.length);
    // Delivery: each sale counts what the buyer paid in all (price + delivery), like the auction's bid + postage.
    const withShip = kept.filter(x => x.ship != null);
    const shipAvg = withShip.length ? Math.round(withShip.reduce((t, x) => t + x.ship, 0) / withShip.length * 100) / 100 : null;
    const times = used.map(x => x.t).filter(Boolean);
    return { average, used, kept, dropped, days, otherCards: all.length - sales.length - otherGrade - otherKind - lots, otherGrade, otherKind, kind, lots, older: sales.length - pool.length, skipped: pool.length - used.length,
      from: times.length ? Math.min(...times) : null, to: times.length ? Math.max(...times) : null, count: used.length, bestOffer, mons, removed, shipKnown: withShip.length, shipAvg };
  }
  // A sale's id, to remember the ones you marked "Not this item": its eBay link, or its title, date and price.
  const saleKey = s => s.url ? String(s.url).replace(/[?#].*$/, '') : `${s.title}|${s.soldDate}|${s.price}`;

  // How far to trust a market price: 'high', 'medium' or 'low', with the reasons. The tool picks eBay sales by
  // their titles, so it can match the wrong ones: a low-confidence price is shown muted, never as a strong signal.
  function confidence(a) {
    const src = marketSource(a);
    if (!src || src === 'typed') return null;
    if (src === 'pc') return { level: 'medium', reasons: ['PriceCharting is a US price guide converted to AUD, not Australian sales.'] };
    if (src === 'tcg') return { level: 'low', reasons: ['From an overseas price list (TCGplayer or Cardmarket), not Australian sales of this card.'] };
    const m = ebayMarket(a);
    if (m.legacy) return { level: 'low', reasons: ['Worked out before sale dates were saved. Open "eBay AU sold" again to check the matches.'] };
    const caps = [];
    const cap = (level, why) => caps.push({ level, why });
    if (m.count < 3) cap('low', `Only ${m.count} matching sale${m.count === 1 ? '' : 's'}.`);
    else if (m.count < 5) cap('medium', `Only ${m.count} matching sales.`);
    if (!m.days && m.count >= 3) cap('low', 'Fewer than 3 matching sales in the last year, so older sales were used.');
    else if (m.days > 90) cap('medium', `Not enough recent sales: they go back ${m.days} days.`);
    if (m.bestOffer) cap('medium', 'These sold by best offer, so eBay only shows asking prices.');
    const lo = m.kept.length ? m.kept[0].paid : 0, hi = m.kept.length ? m.kept[m.kept.length - 1].paid : 0;
    if (lo > 0 && hi / lo > 2) cap('low', `Matched prices vary a lot (${money(lo)} to ${money(hi)}), so some may be a different item.`);
    else if (lo > 0 && hi / lo > 1.5) cap('medium', `Matched prices vary (${money(lo)} to ${money(hi)}).`);
    if (!a.cardNumber && !m.kind && !productKind(a.cardName)) cap('medium', 'No card number, so sales of other printings of this card may be mixed in.');
    if (qtyOf(a) > 1) cap('medium', `Priced as one item × ${qtyOf(a)}.`);
    const level = caps.some(c => c.level === 'low') ? 'low' : caps.length ? 'medium' : 'high';
    const reasons = caps.filter(c => level === 'medium' || c.level === 'low').map(c => c.why);
    if (level === 'high') reasons.push(`${m.count} recent sales of ${a.cardNumber ? 'this card number' : 'this item'}${a.grade ? ' in ' + a.grade : ''}, with prices close together.`);
    return { level, reasons };
  }
  const CONF_LABEL = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };
  const confChip = c => c ? `<span class="conf ${c.level}" title="${esc(c.reasons.join(' '))}">${CONF_LABEL[c.level]}</span>` : '';
  const shortDate = t => new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  // Delivery costs show their cents ("$8.50", not "$8.5").
  const cents = v => Number.isInteger(v) ? money(v) : '$' + Number(v).toFixed(2);
  // How delivery went into the eBay average.
  function shipNote(m) {
    const n = m.kept.length;
    if (!m.shipKnown) return `These sales were saved before the tracker read eBay delivery costs, so they count the sold price only. Open "eBay AU sold" again to include delivery.`;
    const avg = m.shipAvg > 0 ? ` (delivery averaged ${cents(m.shipAvg)})` : ' (all free delivery)';
    return m.shipKnown === n
      ? `Each sale counts its price plus the delivery the buyer paid${avg}, so it compares fairly with this auction's bid plus postage.`
      : `Each sale counts its price plus the delivery the buyer paid${avg}. ${n - m.shipKnown} of ${n} didn't show delivery, so they count the price only.`;
  }
  function ebayExplain(a) {
    const m = ebayMarket(a);
    if (!m) return '';
    const q = qtyOf(a);
    const total = q > 1 ? ` × ${q} items = <strong>${money(m.average * q)}</strong>` : '';
    if (m.legacy) return `<span class="hint">eBay AU average <strong>${money(m.average)}</strong>${total} from the last ${m.count} sold. Open "eBay AU sold" again to recalculate it using sale dates.</span>`;
    const span = m.from ? `${shortDate(m.from)} – ${shortDate(m.to)}` : 'dates unknown';
    const how = [
      m.days ? `Used the ${m.count} most recent eBay AU sales from the ${m.days} days before this auction was posted (${span}).` : `Fewer than 3 sales in the last year, so used all ${m.count} found (${span}).`,
      m.otherGrade ? `Left out ${m.otherGrade} ${a.grade ? `sale${m.otherGrade === 1 ? '' : 's'} that weren't ${esc(a.grade)}` : `graded sale${m.otherGrade === 1 ? '' : 's'} (this card is ungraded)`}.` : '',
      m.otherKind ? `Left out ${m.otherKind} sale${m.otherKind === 1 ? '' : 's'} of other products (not a ${({ etb: 'Elite Trainer Box', bundle: 'booster bundle', case: 'booster case', box: 'booster box', tin: 'tin', blister: 'blister', collection: 'collection box', pack: 'pack' })[m.kind]}).` : '',
      m.lots ? `Left out ${m.lots} lot${m.lots === 1 ? '' : 's'} or bundle${m.lots === 1 ? '' : 's'} with more than one item.` : '',
      m.otherCards ? `Left out ${m.otherCards} sale${m.otherCards === 1 ? '' : 's'} of other cards (not ${a.cardNumber ? esc(hashNo(a.cardNumber)) : esc(m.mons.map(x => x.replace(/(^|[\s-])([a-z])/g, (q, b, c) => b + c.toUpperCase())).join(' or '))}).` : '',
      m.older ? `Left out ${m.older} older sale${m.older === 1 ? '' : 's'}.` : '',
      m.skipped ? `Left out ${m.skipped} more from that period beyond the 10 most recent.` : '',
      m.dropped.length ? `Dropped the highest (${money(m.dropped[1].paid)}) and lowest (${money(m.dropped[0].paid)}) so one odd sale doesn't skew it.` : '',
      m.bestOffer ? `All of these sold by best offer, so eBay shows only their asking prices and hides what was paid. The real value is likely a bit lower.` : '',
      shipNote(m),
      `Average of the remaining ${m.kept.length}: ${money(m.average)}.`,
      q > 1 ? `This lot has ${q} items, so the market value is ${money(m.average)} × ${q} = ${money(m.average * q)}.` : '',
    ].filter(Boolean).join(' ');
    const item = x => `<li${m.dropped.includes(x) ? ' class="dropped" title="Highest or lowest: left out of the average"' : ''}>${x.t ? shortDate(x.t) : '?'} · ${money(x.price)}${x.ship > 0 ? ` + ${cents(x.ship)} delivery` : x.ship === 0 ? ' + free delivery' : ''} · ${x.url ? `<a href="${safeHref(soldLink(x.url))}" target="_blank" rel="noopener">${esc(x.title || 'listing')}</a>` : esc(x.title || '')}${a.itemIndex == null ? ` <button type="button" class="not-this" data-act="exclude-sale" data-key="${esc(saleKey(x))}" title="Leave this sale out of the average">Not this item</button>` : ''}</li>`;
    const removedNote = m.removed ? `<p class="hint">You left out ${m.removed} sale${m.removed === 1 ? '' : 's'} as not this item. <button type="button" class="not-this" data-act="restore-sales">Put back</button></p>` : '';
    return `<span class="hint">eBay AU average <strong>${money(m.average)}</strong>${total}${m.shipKnown ? ' incl. delivery' : ''} · ${m.count} sales, ${span}${m.bestOffer ? ' · best offers, asking prices only' : ''}</span>
      <details class="how matched"><summary>Matched sales (${m.used.length}): check they're the same item</summary><ol class="sales">${m.used.map(item).join('')}</ol>${removedNote}<p class="hint">${how}</p></details>`;
  }
  const endOf = a => a.extendedTo || a.endsAt;
  function verdict(a) {
    const market = marketPrice(a);
    // No bids yet counts as $0, so the card still compares against the eBay price.
    const bid = a.currentBid ?? a.startBid ?? (market ? 0 : null);
    if (bid == null) return { cls: 'none', text: 'No bids yet', ratio: null };
    const st = a.ebayAuto && a.ebayAuto.status;
    if (!market) return { cls: 'none', text: st === 'checking' ? 'Checking eBay…' : inExtension ? 'No market price yet' : 'Add a market value to compare', ratio: null };
    // What you'd actually pay: the bid plus the seller's postage (eBay sales count their delivery too).
    const post = a.postage > 0 ? a.postage : 0;
    const total = bid + post;
    const ratio = total / market;
    const pct = Math.round(Math.abs(1 - ratio) * 100);
    const gap = money(Math.abs(market - total));
    const conf = confidence(a);
    // Low confidence: the price may come from the wrong sales, so no green or red, and it says so.
    if (conf && conf.level === 'low') return { cls: 'none', text: `Low confidence: ${gap} ${ratio < 1 ? 'under' : 'over'}`, ratio, total, post, conf };
    if (ratio < 0.85) return { cls: 'good', text: `Under market by ${gap} (${pct}%)`, ratio, total, post, conf };
    if (ratio <= 1.05) return { cls: 'warn', text: ratio < 1 ? `Near market: ${gap} under (${pct}%)` : `At market: ${gap} over (${pct}%)`, ratio, total, post, conf };
    return { cls: 'bad', text: `Over market by ${gap} (${pct}%)`, ratio, total, post, conf };
  }

  // The number as sellers write it in eBay titles: "RC22" for lettered numbers, "113/114" otherwise.
  // Sealed product, lots and other things that aren't one card: no card number to look for.
  const notACard = a => !!a.wholeLot || /\b(etb|elite trainer|booster|box|bundle|tin|collection|pack|sealed|blister|case|display|lot|binder|bulk|cards|sleeves?|playmat|deck)\b|\b\d+\s*x\b|\bx\s*\d+\b/i.test(a.cardName || '');
  // A single card (graded or with a card number), rather than sealed product like an ETB or booster box.
  const isSingleCard = a => !!(a.grade || a.cardNumber) && !/\b(etb|elite trainer|booster|box|bundle|tin|collection box|case|pack|sealed)\b/i.test(a.cardName || '');
  // eBay titles of graded copies: used to keep raw and graded sales apart.
  const GRADED_TITLE = /\b(PSA|BGS|CGC|TAG|ACE|SGC|Beckett|graded|slab(bed)?)\b/i;
  // Sealed product kinds, so a booster box is only compared with booster boxes (not ETBs, bundles or packs).
  const productKind = t => {
    t = String(t || '').toLowerCase();
    if (/elite\s*trainer|\betbs?\b/.test(t)) return 'etb';
    if (/booster\s*bundle|\bbundle\b/.test(t)) return 'bundle';
    if (/\b(booster\s*)?case\b/.test(t)) return 'case';
    if (/booster\s*box|\bdisplay\b|\bbb\b/.test(t)) return 'box';
    if (/\btins?\b/.test(t)) return 'tin';
    if (/blister/.test(t)) return 'blister';
    if (/collection|premium|\bupc\b|\bbox\b/.test(t)) return 'collection';
    if (/\b(booster\s*)?packs?\b|sleeved\s*booster/.test(t)) return 'pack';
    return null;
  };
  // Set names (from TCGdex), to tell sealed product from different sets apart in eBay titles.
  let setNames = [], seriesNames = new Set();
  const normSet = t => ' ' + String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const setsIn = t => { const n = normSet(t); return setNames.filter(x => n.includes(' ' + x + ' ') || n.includes(' ' + x + 's ')); };
  async function loadSetNames() {
    try {
      const get = async url => { const r = window.patBridge || inExtension ? await fetchPage(url) : { text: await (await fetch(url)).text() }; return JSON.parse(r && r.text || '[]'); };
      const list = await get('https://api.tcgdex.net/v2/en/sets');
      seriesNames = new Set((await get('https://api.tcgdex.net/v2/en/series').catch(() => [])).map(x => normSet(x.name).trim()));
      // Long, distinctive names only: "Base Set", "Promo" or "151" would match all sorts of titles.
      setNames = [...new Set(list.map(x => normSet(x.name).trim()).filter(n => n.length >= 6 && !/^(base( set)?( 2)?|promos?|wizards black star promos|.*promos?|mcdonald.*|trainer kit.*|pop series.*)$/.test(n)))];
      if (setNames.length) render();
    } catch { /* no set names: sealed sales aren't split by set */ }
  }
  const LOT_TITLE = /\b(lot|bundle|bulk|joblot|job lot|set of \d+|\d+\s*(etbs|boxes|tins|packs|cards)|total|combo)\b|\b(and|&|\+)\s+\w+.*\b(etb|box)\b.*\b(etb|box)\b/i;
  const searchNo = n => !n ? '' : /[a-z]/i.test(n) ? n.split('/')[0] : n;
  // Card name plus its number; without a number, the set name narrows it down instead.
  // The name of one item: without the seller's lot label ("Lot 3") or the quantity ("3x", "x3", "Lot of 3"),
  // so eBay and PriceCharting are searched for a single one and the price is multiplied by the quantity.
  const LOT_LABEL = /^\s*(?:auction\s*)?lot\s*#?\s*\d{1,3}\b\s*[-–:.)]?\s*/i;
  const singleName = a => (a.cardName || '').replace(LOT_LABEL, '').replace(/\blot of \d{1,2}\b/i, '').replace(/(^|\s)\d{1,2}\s*[x×](?=\s)/i, ' ').replace(/\s[x×]\s?\d{1,2}\b/i, ' ').replace(/\s+/g, ' ').trim();
  // A Japanese card is searched as Japanese: eBay titles say so, and English copies of the card are a different price.
  const langOf = a => ([a.cardName, a.setName].join(' ').match(/\b(japanese|chinese|korean)\b/i) || (a.photoId && a.photoId.slab && a.photoId.slab.japanese ? ['', 'Japanese'] : []))[1] || '';
  function ebayQuery(a) {
    if (a.ebayQuery) return a.ebayQuery.replace(/\s+/g, ' ').trim();
    const base = `${singleName(a)} ${a.cardNumber ? searchNo(a.cardNumber) : a.setName || ''}`;
    const lang = langOf(a) && !new RegExp(`\\b${langOf(a)}\\b`, 'i').test(base) ? langOf(a) : '';
    return `${base} ${lang} ${a.grade || ''}`.replace(/\s+/g, ' ').trim();
  }
  // Does an eBay listing title show this card's number? ("RC22/RC25" matches "RC22", "rc 22", "RC22/RC25")
  function sameNumber(title, n) {
    const [first, second] = n.split('/');
    const lm = first.match(/^([A-Z]*)0*(\d+)$/i);
    if (!lm) return true;
    const [, letters, digits] = lm;
    if (letters) return new RegExp(`(^|[^a-z])${letters}\\s?0*${digits}(?!\\d)`, 'i').test(title);
    const sm = second && second.match(/^([A-Z]*)0*(\d+)$/i);
    return new RegExp(`(^|[^\\d])0*${digits}\\s*\\/\\s*${sm ? sm[1] + '0*' + sm[2] : '\\d'}|#\\s*0*${digits}(?!\\d)`, 'i').test(title);
  }
  function marketLinks(a) {
    const q = encodeURIComponent(ebayQuery(a));
    return [
      // Opening eBay AU sold listings also saves their average to the card (read by the extension on that page).
      // Individual trading cards, filtered to graded (slabs) or ungraded (raw) sales to match this card.
      ['eBay AU sold', `https://www.ebay.com.au/sch/${isSingleCard(a) ? '183454/' : ''}i.html?_nkw=${q}&LH_Sold=1&LH_Complete=1&LH_PrefLoc=1&_sop=13&_ipg=60${isSingleCard(a) ? '&Graded=' + (a.grade ? 'Yes' : 'No') : ''}${inExtension ? '#pat=' + a.id + (a.itemIndex != null ? '&pi=' + a.itemIndex : '') : ''}`],
      // Opening PriceCharting from here also saves its price to the card (read by the extension on that page).
      ['PriceCharting', (a.pc && a.pc.status === 'ok' && a.pc.url ? a.pc.url : pcSearchUrl(a)) + (inExtension ? '#pat=' + a.id : '')],
    ];
  }

  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, 420 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.8));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not an image this browser can read.')); };
      img.src = url;
    });
  }

  /* ---------- the add-auction bench ---------- */
  function fillZoneSelect(sel, value) {
    sel.innerHTML = ZONE_CHOICES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    const label = (zoneOf(value) || {}).label;
    sel.value = ZONE_CHOICES.some(([v]) => v === label) ? label : (label === 'ACT' ? 'NSW' : 'QLD');
  }

  function readBench() {
    parsed = $('raw').value.trim() ? P.parse($('raw').value) : null;
    const f = parsed || {};
    $('fCard').value = f.cardName || '';
    $('fGrade').value = f.grade || '';
    $('fBid').value = f.currentBid ?? '';
    $('fBidder').value = f.topBidder || '';
    $('fReserve').value = f.hasReserve === false ? 'No reserve' : f.reserve != null ? String(f.reserve) : f.hasReserve ? 'Yes, amount not stated' : '';
    $('fPost').value = f.postage ?? '';
    fillZoneSelect($('fZone'), f.zone || 'QLD');
    $('fEnds').value = isoToWall(f.endsAt, $('fZone').value);
    const notes = [];
    if (parsed) {
      notes.push(`${f.bidCount} bid${f.bidCount === 1 ? '' : 's'} found in ${f.commentCount} comment${f.commentCount === 1 ? '' : 's'}`);
      // The parser flags reads it isn't sure of, so they can be checked before saving.
      for (const w of f.warnings || []) notes.push(w.message.charAt(0).toLowerCase() + w.message.slice(1));
      if (window.PatGroups && benchUrl && PatGroups.isSupported(benchUrl) === false) notes.unshift(`This post is from a group the tracker isn't made for (it reads ${PatGroups.names}), so check every field`);
    }
    const same = parsed && findTracked($('raw').value, benchUrl);
    $('saveBtn').textContent = same ? 'Update bid' : 'Add to tracker';
    if (same) notes.unshift(`Already tracked as ${same.cardName || 'an auction'}, so this updates its bid`);
    $('parseNote').textContent = notes.join(' · ');
  }

  function setPendingImage(dataUrl) {
    pendingImage = dataUrl;
    $('drop').innerHTML = dataUrl ? `<img src="${dataUrl}" alt="Card photo"><span>Tap to change</span>` : `<span id="dropText">${dropHint}</span>`;
  }

  function resetBench() {
    $('raw').value = ''; benchUrl = ''; setPendingImage(null);
    ['fSeller', 'fSold'].forEach(id => { $(id).value = ''; });
    readBench();
  }

  async function addAuction() {
    const raw = $('raw').value.trim();
    if (!raw && !$('fCard').value.trim()) { $('parseNote').textContent = 'Paste a post first.'; return; }
    const f = parsed || {};
    const same = parsed && findTracked(raw, benchUrl);
    if (same) return updateTracked(same, f, raw);
    const reserveText = $('fReserve').value.trim();
    const reserveNum = numOrNull(reserveText);
    const a = {
      id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      addedAt: new Date().toISOString(),
      raw,
      title: f.title || '',
      cardName: $('fCard').value.trim(),
      grade: $('fGrade').value.trim(),
      currentBid: numOrNull($('fBid').value),
      topBidder: $('fBidder').value.trim() || null,
      bidCount: f.bidCount || 0,
      startBid: f.startBid ?? null,
      buyNow: f.buyNow ?? null,
      hasReserve: !reserveText ? f.hasReserve ?? null : !/^no/i.test(reserveText),
      reserve: reserveNum,
      postage: numOrNull($('fPost').value),
      zone: $('fZone').value,
      endsAt: wallToIso($('fEnds').value, $('fZone').value),
      antiSnipe: !!f.antiSnipe,
      seller: $('fSeller').value.trim(),
      ebaySold: numOrNull($('fSold').value),
      image: pendingImage,
      postUrl: benchUrl || undefined,
    };
    $('saveBtn').disabled = true;
    try { await store.save(a); resetBench(); $('parseNote').textContent = `Added ${a.cardName || 'auction'}.`; }
    catch (e) { $('parseNote').textContent = 'Not saved: ' + (e.message || e.code || 'try again.'); }
    finally { $('saveBtn').disabled = false; }
  }

  // A newer copy of a tracked post: take its bid and end time, keep everything you set by hand.
  async function updateTracked(a, f, raw) {
    const patch = { raw, lastUpdated: new Date().toISOString() };
    const typed = numOrNull($('fBid').value);
    const bid = typed ?? f.currentBid;
    if (bid != null) Object.assign(patch, { currentBid: bid, manualBid: typed != null && typed !== f.currentBid, topBidder: $('fBidder').value.trim() || f.topBidder || null, bidCount: f.bidCount || a.bidCount || 0 });
    if (f.endsAt && !(a.edited && a.edited.endsAt)) Object.assign(patch, { endsAt: f.endsAt, zone: f.zone || a.zone, extendedTo: null });
    if (benchUrl && !a.postUrl) patch.postUrl = benchUrl;
    if (pendingImage && !a.image) patch.image = pendingImage;
    const before = a.currentBid, name = a.cardName || 'auction';
    $('saveBtn').disabled = true;
    try {
      await (store.patch ? store.patch(a.id, patch) : store.save({ ...a, ...patch }));
      resetBench();
      $('parseNote').textContent = bid == null ? `Updated ${name}. No bid found in what you pasted; copy the comments too to get the bid.`
        : bid === before ? `${name}: still ${money(bid)}.` : `${name}: bid updated from ${money(before)} to ${money(bid)}.`;
    } catch (e) { $('parseNote').textContent = 'Not saved: ' + (e.message || e.code || 'try again.'); }
    finally { $('saveBtn').disabled = false; }
  }

  /* ---------- the list ---------- */
  /* ---------- PriceCharting ----------
     The extension reads PriceCharting's page for this item (the site blocks reading it from here
     directly), and this page picks the matching product and the price for its grade. Prices are in
     US dollars and converted to AUD. Results are saved on the auction and refreshed every 12 hours. */
  const PC_LABELS = { used_price: 'Ungraded', complete_price: 'Grade 7', new_price: 'Grade 8', graded_price: 'Grade 9', box_only_price: 'Grade 9.5', manual_only_price: 'PSA 10' };
  let audPerUsd = null, audRateNote = '';
  async function loadRate() {
    for (const [url, get] of [['https://api.frankfurter.dev/v1/latest?base=USD&symbols=AUD', j => j.rates.AUD], ['https://open.er-api.com/v6/latest/USD', j => j.rates.AUD]]) {
      try { const r = await get(await (await fetch(url)).json()); if (r > 0.5 && r < 5) { audPerUsd = r; audRateNote = `US$1 = A$${r.toFixed(2)} today`; return; } } catch {}
    }
    audPerUsd = 1.52; audRateNote = 'US$1 ≈ A$1.52 (rate service unavailable)';
  }
  function pcQuery(a) {
    if (a.pcQuery) return a.pcQuery;
    const name = singleName(a).replace(/\b(PSA|BGS|CGC|TAG|ACE|SGC)\s*[\d.]+\b/gi, '').replace(/\bETB\b/i, 'Elite Trainer Box').replace(/\b(factory sealed|sealed|brand new|english)\b/gi, '');
    // PriceCharting writes card numbers as "#RC22" or "#113", so only the first part is searched.
    return `${name} ${a.cardNumber ? a.cardNumber.split('/')[0] : ''}`.replace(/\s+/g, ' ').trim();
  }
  const pcSearchUrl = a => `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(pcQuery(a))}`;
  const usd = t => { const n = parseFloat(String(t || '').replace(/[^\d.]/g, '')); return n > 0 ? n : null; };
  // One product page: its name, set, and the price under each column (Ungraded, Grade 9, PSA 10…).
  function pcReadProduct(doc, url) {
    const table = doc.querySelector('#price_data') || doc;
    if (doc.querySelector('#games_table') || !doc.querySelector('[id$="_price"]')) return null; // a search results page
    const heads = table === doc ? [] : [...table.querySelectorAll('thead th, tr:first-child th')].map(th => th.textContent.replace(/\s+/g, ' ').trim());
    const prices = {};
    const cells = [...table.querySelectorAll('td[id$="_price"]')].filter(td => PC_LABELS[td.id] || table !== doc);
    cells.forEach((td, i) => {
      const label = (heads.length === cells.length ? heads[i] : '') || PC_LABELS[td.id] || td.id;
      const v = usd((td.querySelector('.price, .js-price') || td).textContent);
      if (v && !(label in prices)) prices[label] = v;
    });
    const h1 = doc.querySelector('h1#product_name, #product_name, h1');
    const set = h1 && h1.querySelector('a') ? h1.querySelector('a').textContent.trim() : '';
    const name = h1 ? h1.childNodes[0].textContent.replace(/\s+/g, ' ').trim() : '';
    return { name, set, url, prices };
  }
  // Search results: pick the row that matches the card number, then the most words of the title and set.
  function pcPickRow(doc, a) {
    const rows = [...doc.querySelectorAll('#games_table tbody tr, table.hoverable-rows tbody tr')].map(tr => {
      const link = tr.querySelector('td.title a, a[href*="/game/"]');
      return link && { tr, href: new URL(link.getAttribute('href'), 'https://www.pricecharting.com').href, title: link.textContent.trim(), set: (tr.querySelector('td.console') || {}).textContent || '' };
    }).filter(Boolean).filter(r => /pokemon/i.test(r.href + r.set));
    const words = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) || [];
    const want = new Set(words(pcQuery(a)).concat(words(a.setName)));
    let best = null;
    for (const r of rows) {
      if (a.cardNumber && !sameNumber(r.title, a.cardNumber)) continue;
      const have = new Set(words(r.title + ' ' + r.set));
      let score = 0; want.forEach(w => { if (have.has(w)) score++; });
      if (!isSingleCard(a) && /\b(etb|elite trainer)\b/i.test(a.cardName || '') !== /elite trainer/i.test(r.title)) score -= 3;
      if (/japanese|chinese|korean/i.test(r.set) && !/japanese|chinese|korean/i.test(a.cardName + ' ' + a.setName)) score -= 2;
      if (!best || score > best.score) best = { ...r, score };
    }
    return best;
  }
  // A search results row's own prices (the columns after the title), so opening PriceCharting's search page is enough.
  function pcRowProduct(doc, row, a) {
    const heads = [...doc.querySelectorAll('#games_table thead th, table.hoverable-rows thead th')].map(th => th.textContent.replace(/\s+/g, ' ').replace(/\s*price\s*$/i, '').trim());
    const single = isSingleCard(a);
    const byClass = { used_price: 'Ungraded', cib_price: single ? 'Grade 9' : 'Complete', new_price: single ? 'PSA 10' : 'New', graded_price: 'Grade 9', manual_only_price: 'PSA 10' };
    const prices = {};
    [...row.tr.children].forEach((td, i) => {
      if (!/price/i.test(td.className)) return;
      const key = Object.keys(byClass).find(k => td.classList.contains(k));
      const label = heads[i] ? (/^loose$/i.test(heads[i]) ? 'Ungraded' : heads[i]) : key && byClass[key];
      const v = usd((td.querySelector('.js-price, .price') || td).textContent);
      if (label && v && !(label in prices)) prices[label] = v;
    });
    return Object.keys(prices).length ? { name: row.title, set: row.set.trim(), url: row.href, prices } : null;
  }
  function pcGradeLabel(a, prices) {
    const labels = Object.keys(prices);
    const find = re => labels.find(l => re.test(l));
    const gm = (a.grade || '').match(/^(\w+)\s*([\d.]+)$/);
    if (gm) {
      const [, co, n] = gm;
      return find(new RegExp(`^${co}\\s*${n.replace('.', '\\.')}$`, 'i')) || (n === '10' ? null : find(new RegExp(`^grade\\s*${n.replace('.', '\\.')}$`, 'i'))) || null;
    }
    if (!isSingleCard(a)) return find(/sealed|^new/i) || find(/ungraded|loose/i) || labels[0] || null;
    return find(/ungraded|loose/i) || null;
  }
  // The PriceCharting price for this auction (one item), or null.
  function pcPrice(a) {
    const pc = a.pc;
    if (!pc || pc.status !== 'ok' || !pc.prices) return null;
    const label = pcGradeLabel(a, pc.prices);
    if (!label || !audPerUsd && !pc.rate) return null;
    const rate = audPerUsd || pc.rate;
    return { label, usd: pc.prices[label], aud: Math.round(pc.prices[label] * rate), rate };
  }
  const fetchPage = url => window.patBridge && window.patBridge.fetchPage ? window.patBridge.fetchPage(url) : chrome.runtime.sendMessage({ type: 'pc-fetch', url });
  const pcBusy = new Set();
  async function pcLookup(a) {
    if (!inExtension || pcBusy.has(a.id)) return;
    pcBusy.add(a.id);
    const save = async pc => { const r = await chrome.storage.local.get('auction:' + a.id); const cur = r['auction:' + a.id]; if (cur) await chrome.storage.local.set({ ['auction:' + a.id]: { ...cur, pc } }); };
    const query = pcQuery(a);
    try {
      const get = async url => { const r = await fetchPage(url); if (!r || typeof r !== 'object') throw new Error('old-extension'); if (r.error || r.status >= 400) throw new Error(r.error || 'PriceCharting answered ' + r.status); return { doc: new DOMParser().parseFromString(r.text, 'text/html'), url: r.url || url }; };
      let { doc, url } = await get(pcSearchUrl(a));
      let product = pcReadProduct(doc, url);
      if (!product) {
        const row = pcPickRow(doc, a);
        if (!row) { await save({ status: 'none', query, checkedAt: new Date().toISOString() }); return; }
        ({ doc, url } = await get(row.href));
        product = pcReadProduct(doc, url);
      }
      if (!product || !Object.keys(product.prices).length) { await save({ status: 'none', query, url, checkedAt: new Date().toISOString() }); return; }
      await save({ status: 'ok', query, ...product, rate: audPerUsd, checkedAt: new Date().toISOString() });
    } catch (e) {
      if (e.message === 'old-extension') { a.pcOld = true; return; }
      await save({ status: / 403$/.test(e.message) ? 'blocked' : 'error', query, error: e.message, checkedAt: new Date().toISOString() });
    } finally { pcBusy.delete(a.id); }
  }
  // A PriceCharting page you opened from a card: the extension saved its price table, read it here.
  async function pcFromPage(a) {
    const pg = a.pcPage;
    if (!pg || (a.pc && a.pc.pageAt === pg.at)) return;
    const doc = new DOMParser().parseFromString(pg.html || '', 'text/html');
    let product = pcReadProduct(doc, pg.url);
    if (!product) { const row = pcPickRow(doc, a); if (row) product = pcRowProduct(doc, row, a); }
    const base = { source: 'page', pageAt: pg.at, query: pcQuery(a), checkedAt: pg.at };
    const pc = product && Object.keys(product.prices).length ? { status: 'ok', ...base, ...product, rate: audPerUsd }
      : { status: 'pick', ...base, url: pg.url };
    const r = await chrome.storage.local.get('auction:' + a.id); const cur = r['auction:' + a.id];
    if (cur) await chrome.storage.local.set({ ['auction:' + a.id]: { ...cur, pc } });
  }
  // Card price lists (TCGplayer and Cardmarket) from TCGdex: the fallback when there's no eBay AU or PriceCharting
  // price. Works with every extension version (TCGdex was already allowed for reading card photos) and needs no
  // eBay page to be opened. Ungraded single cards with a number only, since these are raw card prices.
  let audPerEur = null;
  async function loadEurRate() {
    for (const [url, get] of [['https://api.frankfurter.dev/v1/latest?base=EUR&symbols=AUD', j => j.rates.AUD], ['https://open.er-api.com/v6/latest/EUR', j => j.rates.AUD]]) {
      try { const r = await get(await (await fetch(url)).json()); if (r > 0.8 && r < 5) { audPerEur = r; return; } } catch {}
    }
    audPerEur = 1.65;
  }
  // TCGdex prices are for English cards only.
  const tcgWanted = a => isSingleCard(a) && !a.grade && !!a.cardNumber && !severalCards(a) && !a.example && !a.wholeLot &&
    !/\b(japanese|jpn?|chinese|korean|thai|indonesian)\b/i.test([a.cardName, a.setName, a.title].join(' '));
  // When the auction names its set, the TCGdex card's set has to share a word with it ("30th Celebration" isn't "XY Trainer Kit").
  const tcgSetWords = n => (String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/g) || []).filter(w => w.length > 2 && !/^(set|the|and|pokemon|tcg|english|japanese|series|expansion|edition)$/.test(w));
  const tcgSetAgrees = (a, setName) => { const want = tcgSetWords(a.setName); if (!want.length) return true; const have = tcgSetWords(setName); return want.some(w => have.includes(w)); };
  const tcgQuery = a => `${singleName(a).replace(/\b(ex|gx|v|vmax|vstar)\b.*$/i, '$1')}|${a.cardNumber}`;
  function tcgPrice(a) {
    const t = a.tcg;
    if (!tcgWanted(a) || !t || t.status !== 'ok' || t.query !== tcgQuery(a) || !tcgSetAgrees(a, t.set)) return null;
    if (t.usd && (audPerUsd || t.rateUsd)) return { aud: Math.round(t.usd * (audPerUsd || t.rateUsd)), from: 'TCGplayer', local: t.usd, unit: 'US', label: t.variant };
    if (t.eur && (audPerEur || t.rateEur)) return { aud: Math.round(t.eur * (audPerEur || t.rateEur)), from: 'Cardmarket', local: t.eur, unit: '€', label: '30-day average' };
    return null;
  }
  // Pick the card: same Pokémon, same number, from the set with that many cards ("117/84" → a set of 84).
  async function tcgLookup(a) {
    const getJson = async url => {
      const r = window.patBridge || inExtension ? await fetchPage(url) : { status: 200, text: await (await fetch(url)).text() };
      if (!r || r.error || r.status >= 400) throw new Error((r && r.error) || 'TCGdex answered ' + (r && r.status));
      return JSON.parse(r.text);
    };
    const query = tcgQuery(a);
    const [first, second] = a.cardNumber.split('/');
    const lm = first.match(/^([A-Z]*)0*(\d+)$/i);
    const mon = (singleName(a).match(/[A-Za-zÀ-ÿ'.-]{3,}/) || [''])[0];
    let tcg;
    try {
      if (!lm || !mon) throw new Error('no number');
      const list = await getJson(`https://api.tcgdex.net/v2/en/cards?name=${encodeURIComponent(mon)}`);
      const sameNo = c => { const m = String(c.localId || '').match(/^([A-Z]*)0*(\d+)$/i); return m && m[1].toLowerCase() === lm[1].toLowerCase() && m[2] === lm[2]; };
      const nameWords = singleName(a).toLowerCase().match(/[a-z0-9é]+/g) || [];
      let cands = (Array.isArray(list) ? list : []).filter(sameNo);
      // "ex" / "V" in the auction's name has to be in the card's name too, and the other way round.
      const suffix = n => (n.toLowerCase().match(/\b(ex|gx|v|vmax|vstar|break)\b/) || [''])[0];
      const sameKind = cands.filter(c => suffix(c.name) === suffix(nameWords.join(' ')));
      if (sameKind.length) cands = sameKind;
      const details = [];
      for (const c of cands.slice(0, 6)) details.push(await getJson(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(c.id)}`));
      const sm = second && second.match(/^[A-Z]*0*(\d+)$/i);
      let pick = details.filter(d => (!sm || (d.set && d.set.cardCount && +d.set.cardCount.official === +sm[1])) && tcgSetAgrees(a, d.set && d.set.name));
      if (pick.length !== 1 && a.setName) pick = (pick.length ? pick : details).filter(d => d.set && tcgSetAgrees(a, d.set.name) && new RegExp(d.set.name.replace(/[^\w ]/g, '.'), 'i').test(a.setName));
      const d = pick.length === 1 ? pick[0] : null;
      if (!d) tcg = { status: 'none', query };
      else {
        const tp = (d.pricing && d.pricing.tcgplayer) || {}, cm = (d.pricing && d.pricing.cardmarket) || {};
        const variant = ['holofoil', 'normal', 'unlimited-holofoil', '1st-edition-holofoil', 'reverse-holofoil'].find(k => tp[k] && tp[k].marketPrice > 0);
        const eur = cm['avg30'] > 0 ? cm['avg30'] : cm.trend > 0 ? cm.trend : null;
        tcg = variant || eur ? { status: 'ok', query, id: d.id, name: d.name, set: d.set && d.set.name, variant: variant || null, usd: variant ? tp[variant].marketPrice : null, eur,
          rateUsd: audPerUsd, rateEur: audPerEur, url: tp[variant] && tp[variant].productId ? `https://www.tcgplayer.com/product/${tp[variant].productId}` : null } : { status: 'none', query, id: d.id };
      }
    } catch (e) { tcg = { status: 'error', query, error: String(e.message || e) }; }
    await store.patch(a.id, { tcg: { ...tcg, checkedAt: new Date().toISOString() } });
  }
  let tcgRunning = false;
  async function tcgQueue() {
    if (!inExtension || tcgRunning || !store || !store.patch) return;
    tcgRunning = true;
    try {
      if (!audPerUsd) await loadRate();
      if (!audPerEur) await loadEurRate();
      // Only cards with no eBay AU or PriceCharting price; checked again after a day, or when the name or number changes.
      const due = auctions.filter(a => isTracked(a) && tcgWanted(a) && !ebayMarket(a) && !pcPrice(a) &&
        (!a.tcg || a.tcg.query !== tcgQuery(a) || Date.now() - Date.parse(a.tcg.checkedAt) > 24 * 3600e3));
      for (const a of due.slice(0, 20)) { await tcgLookup(a); await new Promise(r => setTimeout(r, 500)); }
    } finally { tcgRunning = false; }
  }
  function tcgExplain(a) {
    const p = tcgPrice(a);
    if (!p) return '';
    const t = a.tcg, q = qtyOf(a);
    const what = `${esc(t.name)}${t.set ? ', ' + esc(t.set) : ''}`;
    return `<span class="hint">${p.from} price <strong>${money(p.aud)}</strong>${q > 1 ? ` × ${q} = <strong>${money(p.aud * q)}</strong>` : ''} (${p.unit}${p.unit === '€' ? '' : '$'}${p.local.toFixed(2)}, ${esc(p.label || '')}) for ${t.url ? `<a href="${safeHref(t.url)}" target="_blank" rel="noopener">${what}</a>` : what}. Used because there are no eBay AU sales or PriceCharting price yet. Open "eBay AU sold" for Australian prices.</span>`;
  }
  // Look up tracked auctions that have no PriceCharting price yet, or one older than 12 hours, one at a time.
  let pcRunning = false;
  async function pcQueue() {
    if (!inExtension || pcRunning) return;
    if (!audPerUsd) await loadRate();
    for (const a of auctions) if (a.pcPage) await pcFromPage(a);
    const extVer = (chrome.runtime.getManifest().version || '0').split('.').map(Number);
    if (extVer[0] === 0 && extVer[1] < 16) return; // needs extension 0.16.0
    pcRunning = true;
    try {
      if (!audPerUsd) await loadRate();
      // Prices read from a page you opened, or checks PriceCharting refused, wait until the search words change.
      const due = auctions.filter(a => isTracked(a) && !a.example && !a.wholeLot && (!a.pc || a.pc.query !== pcQuery(a) ||
        (a.pc.source !== 'page' && a.pc.status !== 'blocked' && !/ 403$/.test(a.pc.error || '') && Date.now() - Date.parse(a.pc.checkedAt) > 12 * 3600e3)));
      for (const a of due) { await pcLookup(a); await new Promise(r => setTimeout(r, 1500)); }
    } finally { pcRunning = false; }
  }
  // Card name from the photo: reads the text on the first photos (free, in this browser) and looks the
  // card number up in the Pokémon TCG card list. Each auction is read once, again only if its photos change.
  const photoIdKey = a => photos(a).slice(0, 2).map(photoKey).join('|');
  let photoIdRunning = false, photoIdOff = false;
  async function photoIdQueue() {
    if (!inExtension || !window.PhotoId || photoIdRunning || photoIdOff) return;
    photoIdRunning = true;
    try {
      const due = auctions.filter(a => isTracked(a) && !a.example && a.source === 'facebook' && photos(a).some(u => /^https:/.test(u)) &&
        (!a.photoId || (a.photoId.key !== photoIdKey(a) && a.photoId.status !== 'error') || (a.photoId.v || 1) < 13 || (a.photoId.status === 'partial' && Date.now() - Date.parse(a.photoId.at) > 6 * 3600e3) || (a.photoId.status === 'error' && ((a.photoId.v || 1) < 13 || Date.now() - Date.parse(a.photoId.at) > 15 * 60e3))));
      for (const a of due) {
        let result;
        try {
          const imgs = [];
          for (const u of photos(a).filter(u => /^https:/.test(u)).slice(0, 2)) {
            const r = await fetchPage(u);
            if (r && r.error === 'not allowed') { photoIdOff = true; return; } // extension older than 0.20.0
            if (r && r.dataUrl) imgs.push(r.dataUrl);
          }
          if (!imgs.length) throw new Error("photos couldn't be downloaded");
          const fetchJson = async url => { const r = await fetchPage(url); if (!r || r.error || r.status >= 400) throw new Error((r && r.error) || 'card list answered ' + (r && r.status)); return JSON.parse(r.text); };
          const title = a.lotText || a.cardName || '';
          // The set the post names ("30th Classic coll") keeps picture matches to that set.
          if (window.PhotoId.setPostText) window.PhotoId.setPostText(((a.sellerTitle || '') + ' ' + title + ' ' + (a.raw || '').split('\n').slice(0, 15).join(' ')));
          // The text printed on the photo, then the picture itself.
          const fetchImg = async url => { const r = await fetchPage(url); if (!r || !r.dataUrl) throw new Error('picture'); return r.dataUrl; };
          // Several cards named in the title ("Mew & Mewtwo"): each is found in the photos on its own.
          const mons = /&|\+|,|\/|\band\b|\bwith\b/i.test(title) ? await window.PhotoId.pokemonAll(title) : [];
          if (mons.length >= 2 && mons.length <= 4) result = await window.PhotoId.identifyMany(imgs, mons, fetchJson, fetchImg, []);
          else result = await window.PhotoId.identify(imgs, fetchJson, title, fetchImg);
        } catch (e) { result = { status: 'error', error: String(e.message || e) }; }
        await store.patch(a.id, { photoId: { ...result, v: 13, key: photoIdKey(a), at: new Date().toISOString() } });
        if (result.status === 'ok') chrome.runtime.sendMessage({ type: 'ebay-check', id: a.id, force: true });
      }
    } finally { photoIdRunning = false; }
  }
  function pcExplain(a) {
    const pc = a.pc;
    if (!pc) return inExtension && a.priceSource === 'pc' ? '<span class="hint">Checking PriceCharting…</span>' : '';
    if (pc.status !== 'ok' && a.priceSource !== 'pc') return ''; // only the chosen source's instruction
    if (pc.status === 'blocked' || / 403$/.test(pc.error || '')) return `<span class="hint">Click "PriceCharting ↗" below to see its price. It only gets saved here once you've opened it.</span>`;
    if (pc.status === 'pick') return `<span class="hint">On the PriceCharting page, click the product that matches this auction and its price is saved here. If PriceCharting doesn't have it, the eBay AU average is used.</span>`;
    if (pc.status === 'error') return `<span class="hint">PriceCharting couldn't be read (${esc(pc.error)}). Open it with the link below.</span>`;
    if (pc.status === 'none') return `<span class="hint">No PriceCharting match for "${esc(pc.query)}". Change the search words in Fix details.</span>`;
    const p = pcPrice(a);
    const q = qtyOf(a);
    const all = Object.entries(pc.prices).map(([l, v]) => `${esc(l)} US${money(v)}`).join(' · ');
    if (!p) return `<span class="hint">PriceCharting has no ${esc(a.grade || 'ungraded')} price for <a href="${safeHref(pc.url)}" target="_blank" rel="noopener">${esc(pc.name)}</a>. ${all}</span>`;
    return `<span class="hint">PriceCharting <strong>${money(p.aud)}</strong>${q > 1 ? ` × ${q} = <strong>${money(p.aud * q)}</strong>` : ''} · ${esc(p.label)}</span>
      <details class="how"><summary>How this was worked out</summary><p class="hint">Matched <a href="${safeHref(pc.url)}" target="_blank" rel="noopener">${esc(pc.name)}${pc.set ? ' (' + esc(pc.set) + ')' : ''}</a> on PriceCharting, searched as "${esc(pc.query)}". Its ${esc(p.label)} price is US${money(p.usd)}, which is ${money(p.aud)} at ${esc(audRateNote || `US$1 = A$${p.rate.toFixed(2)}`)}.${q > 1 ? ` This lot has ${q} items, so ${money(p.aud)} × ${q} = ${money(p.aud * q)}.` : ''} PriceCharting's price is its average of recent sold listings for that exact product and grade. Checked ${esc(ago(pc.checkedAt))}.</p><p class="hint">All its prices: ${all}</p></details>`;
  }
  function renderCard(a) {
    const cd = countdownText(endOf(a));
    const v = verdict(a);
    // Reserve: just the amount, green once the bid reaches it and red until then.
    const reserveMet = a.reserve != null && a.reserve > 0 ? (a.currentBid ?? 0) >= a.reserve : null;
    const reserve = a.reserve != null && a.reserve > 0 ? money(a.reserve) : a.hasReserve ? 'Amount unknown' : '$0';
    const fill = v.ratio == null ? 0 : Math.min(v.ratio / 1.5, 1) * 100;
    const fillColor = v.cls === 'good' ? 'var(--good)' : v.cls === 'bad' ? 'var(--bad)' : v.cls === 'none' ? 'var(--muted)' : 'var(--warn)';
    const market = marketPrice(a);
    const auto = a.ebayAuto || {};
    const autoText = auto.average ? `eBay AU average ${money(auto.average)} from the last ${auto.count} sold` : auto.price ? `${auto.currency === 'USD' ? 'No Australian sales. eBay US: US' : 'eBay'} ${money(auto.price)}${auto.soldDate ? ', sold ' + esc(auto.soldDate) : ''}${auto.count > 1 ? ` · median of last ${auto.count}: ${money(auto.median)}` : ''}${auto.title ? `<br>Latest match: ${auto.itemUrl ? `<a href="${safeHref(auto.itemUrl)}" target="_blank" rel="noopener">${esc(auto.title)}</a>` : esc(auto.title)}` : ''}` :
auto.status === 'none' ? (inExtension && !extAtLeast(0, 37) ? `eBay changed its sold pages and your extension (v${esc(chrome.runtime.getManifest().version)}) can't read them. Download the new extension, reload it in chrome://extensions, then open eBay AU sold again.` :
  auto.diag && auto.diag.listings ? `None of the ${auto.diag.listings} eBay AU listings matched the search words "${esc(auto.query || '')}". Change them in Fix details, then open eBay AU sold again.${photos(a)[0] && /^https?:/.test(photos(a)[0]) ? ` Or use "Image search ↗" to find this exact ${a.grade ? 'slab' : 'card'} from its photo, then type its name in Fix details.` : ''}` :
  'No matching eBay AU sales found. Try other search words, then open eBay AU sold again.') : inExtension ? 'Click "eBay AU sold ↗" below to see the average. It only gets saved here once you\'ve opened it.' : '';
    const pics = photos(a);
    return `
    <article class="slab${cd.ended ? ' ended' : ''}" data-id="${esc(a.id)}">
      <div class="label">
        <span class="name">${esc(a.cardName || a.title || 'Untitled auction')}${fullSet(a) ? ` <small class="cardno">${esc(setCountLabel(setCountOf(a)))}</small>` : a.cardNumber ? ` <small class="cardno">${esc(hashNo(a.cardNumber))}</small>` : ''}${a.setName ? `<small class="setname">${esc(a.setName).replace(/\bJapanese\b/, '<em>Japanese</em>')}</small>` : ''}</span>
        <span class="label-end"><span class="grade">${esc(a.grade || '')}</span><button type="button" class="x" data-act="remove-now" aria-label="Remove ${esc(a.cardName || 'auction')}" title="Remove">✕</button></span>
      </div>
      <div class="window">
        <div class="gallery">
          <div class="photo" data-act="${pics.length ? 'zoom' : 'photo'}" data-i="0" role="button" tabindex="0" aria-label="${pics.length ? 'View photos' : 'Add card photo'}">${pics.length ? `<img src="${esc(pics[0])}" alt="${esc(a.cardName)}">${pics.length > 1 ? `<span class="count">${pics.length} photos</span>` : ''}` : 'Add photo'}</div>
          ${pics.length > 1 ? `<div class="strip">${pics.slice(1, 6).map((u, i) => `<img src="${esc(u)}" alt="" data-act="zoom" data-i="${i + 1}" loading="lazy">`).join('')}</div>` : ''}
        </div>
        <div class="price">
          ${a.example ? '<span class="example-tag">Example</span>' : ''}
          <span class="k">${a.currentBid == null && a.startBid != null ? 'Starting bid' : cd.ended ? 'Final bid' : 'Current bid'}</span>
          <span class="v">${money(a.currentBid ?? a.startBid ?? 0)}</span>
          ${v.ratio == null ? '' : v.post ? `<span class="who post-total">+ ${money(v.post)} postage = <strong>${money(v.total)}</strong> to pay</span>` : a.postage === 0 ? '<span class="who post-total">Free postage</span>' : '<span class="who post-total">Postage not known, so not counted</span>'}
          ${mine(a) ? (cd.ended ? (a.reserve > 0 && a.currentBid < a.reserve ? '<span class="you-lead">You were top bidder, but the reserve wasn\'t met</span>' : '<span class="you-won">🏆 You won this auction</span>') : '<span class="you-lead">You\'re the top bidder</span>') : a.topBidder && myName && cd.ended ? `<span class="who">Won by ${esc(a.topBidder)}</span>` : ''}
          <span class="who">${a.lateComments ? `${a.lateComments} comment${a.lateComments === 1 ? '' : 's'} after the end not counted · ` : ''}${a.bidCount || 0} bid${a.bidCount === 1 ? '' : 's'}${a.brokenBids ? ` (${a.brokenBids} under the minimum step not counted)` : ''}${a.commentsRead != null ? ` · ${a.commentsRead}${a.commentTotal > a.commentsRead ? ` of ${a.commentTotal}` : ''} comment${(a.commentTotal || a.commentsRead) === 1 ? '' : 's'} read` : ''}${a.readStatus && a.readStatus.state === 'reading' && Date.now() - Date.parse(a.readStatus.at) < 90e3 ? ' · still reading the post…' : ''}${a.lastSeenAt ? ' · updated ' + esc(ago(a.lastSeenAt)) : ''}</span>
          <span class="pill ${v.cls}">${v.text}</span>
        </div>
      </div>
      <div class="body">
        <dl>
          <dt>Reserve</dt><dd${reserveMet == null ? '' : ` class="${reserveMet ? 'met' : 'unmet'}" title="${reserveMet ? 'Reserve met' : 'Reserve not met yet'}"`}>${reserve}</dd>
          ${a.antiSnipe ? `<dt>Anti-snipe</dt><dd>+${a.antiSnipeMins || 5} min for bids in the last ${a.antiSnipeWindow || a.antiSnipeMins || 5} min</dd>` : ''}
        </dl>
        <div class="ends">
          <span class="countdown${cd.soon ? ' soon' : ''}" data-ends="${esc(endOf(a) || '')}">${cd.text}</span>
          <span class="when">${endOf(a) ? esc(localTimeText(endOf(a))) + (a.extendedTo && localTimeText(a.endsAt) !== localTimeText(endOf(a)) ? `<br><small>Anti-snipe extended (was ${esc(localTimeText(a.endsAt).replace(/^.*,\s*(?=[^,]*$)/, ''))})</small>` : '') : ''}</span>
        </div>
        ${(a.parseWarnings || []).length ? `<p class="hint check">Double-check: ${a.parseWarnings.map(w => esc(w.message)).join('; ')}. Fix details if it's wrong.</p>` : ''}
        <div class="market">
          
          ${market ? `<div class="mkt"><span class="k">Market value <small>(estimate)</small></span><span class="v">${money(market)}</span></div>${confChip(confidence(a))}` : ''}
          ${v.ratio != null ? `<div class="bar" title="Line marks the market price"><i style="width:${fill}%;background:${fillColor}"></i><b></b></div>
` : ''}
          ${a.ebaySold != null ? `<span class="hint">Market value <strong>${money(a.ebaySold)}</strong> (typed in Fix details)</span>` : ''}
          ${a.cardNumber && (a.ebayAuto?.sales || []).length && !ebayMarket(a) ? `<span class="hint">None of the ${(a.ebayAuto.sales || []).length} eBay AU sales were card ${esc(hashNo(a.cardNumber))}. Open "eBay AU sold" again: the search now includes the number.</span>` : ''}
          ${!severalCards(a) && a.ebaySold == null ? `<div class="src-switch">Price from <button type="button" data-act="src-ebay" aria-pressed="${a.priceSource !== 'pc'}">eBay AU</button><button type="button" data-act="src-pc" aria-pressed="${a.priceSource === 'pc'}">PriceCharting</button></div>` : ''}
          ${severalCards(a) && a.ebaySold == null ? `<span class="hint">No market price: this listing has more than one card.</span>` : ''}
          ${severalCards(a) ? '' : a.priceSource === 'pc' ? pcExplain(a) : `${ebayMarket(a) ? ebayExplain(a) : autoText && !pcPrice(a) ? `<span class="hint">${autoText}</span>` : ''}${auto.checkedAt ? `<span class="hint">eBay checked ${esc(ago(auto.checkedAt))}</span>` : ''}${ebayMarket(a) ? '' : pcExplain(a)}`}${marketSource(a) === 'tcg' ? tcgExplain(a) : ''}
          ${market && a.ebaySold == null ? `<p class="hint estimate">Estimate only, from past sales matched by title. Check the matched sales before relying on it.</p>` : ''}
          <div class="links">${/\/posts\/\d+/.test(a.postUrl || '') ? `<a href="${safeHref(a.postUrl)}" target="_blank" rel="noopener">Facebook post ↗</a>` : ''}${(a.wholeLot || a.multi ? [] : marketLinks(a)).concat(photos(a)[0] && /^https?:/.test(photos(a)[0]) ? [['Image search', lensUrl(photos(a)[0])]] : []).map(([t, u]) => `<a href="${safeHref(u)}" target="_blank" rel="noopener">${t} ↗</a>`).join('')}</div>
        </div>
        <details>
          <summary>Fix details</summary>
          ${inExtension ? '' : `<p class="hint">Copy the post again from Facebook with the newest comments and paste it here.</p>
          <textarea data-field="repaste" aria-label="Updated post"></textarea>`}
          <div class="fields" style="margin-top:8px">
            <label style="grid-column:1/-1">Title<input data-field="cardName" value="${esc(a.cardName || '')}"></label>
            <label>Grade<input data-field="grade" value="${esc(a.grade || '')}" placeholder="PSA 10"></label>
            <label>Set<input data-field="setName" value="${esc(a.setName || '')}" placeholder="Legendary Treasures"></label>
            <label>Card number<input data-field="cardNumber" value="${esc(a.cardNumber || '')}" placeholder="RC22/RC25"></label>
            <label>Current bid $<input data-field="currentBid" inputmode="decimal" value="${esc(a.currentBid ?? '')}"></label>
            <label>Reserve $<input data-field="reserve" inputmode="decimal" value="${esc(a.reserve ?? '')}" placeholder="${a.hasReserve === false ? 'No reserve' : ''}"></label>
            <label>Ends<input data-field="ends" type="datetime-local" value="${isoToWall(a.endsAt, a.zone || 'QLD')}"></label>
            <label>Postage $<input data-field="postage" inputmode="decimal" value="${esc(a.postage ?? '')}" placeholder="Unknown"></label>
            <label>Quantity in lot<input data-field="qty" inputmode="numeric" value="${a.qty > 1 ? esc(a.qty) : ''}" placeholder="1"></label>
            <label>Market value $<input data-field="marketValue" inputmode="decimal" value="${esc(a.ebaySold ?? '')}" placeholder="PriceCharting / eBay"></label>
            <label style="grid-column:1/-1">eBay search words<input data-field="ebayQuery" value="${esc(ebayQuery(a))}"></label>
            <label style="grid-column:1/-1">PriceCharting search words<input data-field="pcQuery" value="${esc(pcQuery(a))}"></label>
            <label>Time zone<select data-field="zone">${ZONE_CHOICES.map(([z, t]) => `<option value="${z}"${(a.zone || 'QLD') === z ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
          </div>
          <div class="foot" style="margin-top:8px">
            <button type="button" class="primary" data-act="update">Save</button>
            <span class="row">
              ${a.source === 'facebook' ? '<button type="button" data-act="untrack">Stop tracking</button>' : ''}
              ${a.source === 'facebook' ? '<button type="button" data-act="copy-saved" title="Copies what the tracker saved for this auction, to send when something reads wrong">Copy saved data</button>' : ''}
              <button type="button" data-act="delete">Remove</button>
              <button type="button" data-act="confirm-delete" class="primary" hidden>Yes, remove</button>
            </span>
          </div>
        </details>
      </div>
    </article>`;
  }

  // Auctions picked up from Facebook wait in "Found" until you choose to track them.
  const isFound = a => a.tracked === false && !a.dismissed;
  const isTracked = a => a.tracked !== false && !a.dismissed;

  function renderFoundRow(a) {
    const cd = countdownText(endOf(a));
    const v = verdict(a);
    return `<div class="found-row" data-id="${esc(a.id)}">
      <div class="thumb">${photos(a)[0] ? `<img src="${esc(photos(a)[0])}" alt="">` : ''}</div>
      <div class="found-main">
        <strong>${esc(a.cardName || a.title || 'Untitled auction')}${a.grade ? ' · ' + esc(a.grade) : ''}</strong>
        <span class="hint">${money(a.currentBid ?? a.startBid)}${a.seller ? ' · ' + esc(a.seller) : ''} · <span class="countdown" data-ends="${esc(endOf(a) || '')}">${cd.text}</span>${a.postUrl ? ` · <a href="${safeHref(a.postUrl)}" target="_blank" rel="noopener">post ↗</a>` : ''}</span>
        <span class="pill ${v.cls}">${v.text}</span>
      </div>
      <div class="row">
        <button type="button" class="primary" data-act="track">Track</button>
        <button type="button" data-act="hide">Hide</button>
      </div>
    </div>`;
  }

  function renderFound() {
    const now = Date.now();
    const found = auctions.filter(a => isFound(a) && (!endOf(a) || new Date(endOf(a)) > now))
      .sort((a, b) => new Date(endOf(a) || 8e15) - new Date(endOf(b) || 8e15));
    $('foundSection').hidden = !found.length;
    $('foundCount').textContent = `(${found.length})`;
    $('foundList').innerHTML = found.map(renderFoundRow).join('');
  }

  // Undervalued view: every live tracked auction, ranked by how far the bid sits under the eBay average.
  // Ended view: tracked auctions that have finished, with the final bid against the eBay AU average.
  // The last update after the end (the tracker keeps checking for 10 minutes) records the final bid.
  // You: your Facebook name (read from Facebook, or typed on the tracker). Your bids are matched by it.
  let myName = '';
  // Card numbers are shown with a "#" in front ("#020", "#19/98"); they're saved and searched without it.
  const hashNo = n => '#' + String(n || '').replace(/^#\s*/, '');
  const normName = n => String(n || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const mine = a => !!(myName && a.topBidder && normName(a.topBidder) === normName(myName));
  function renderEnded() {
    const now = Date.now();
    const done = auctions.filter(a => isTracked(a) && endOf(a) && new Date(endOf(a)) <= now)
      .sort((x, y) => new Date(endOf(y)) - new Date(endOf(x)));
    $('endedNote').textContent = done.length
      ? `${done.length} finished auction${done.length === 1 ? '' : 's'} you tracked, with what each went for. Newest first. Remove one with ✕ on its card in Tracking (show "All, including ended").`
      : 'Auctions you track show up here once they finish, with what they went for.';
    $('endedList').innerHTML = done.length ? done.map(a => {
      const bid = a.currentBid ?? null;
      const avg = marketPrice(a);
      const reserveMissed = a.reserve > 0 && bid != null && bid < a.reserve;
      const result = bid == null ? '<span class="hint">No bids</span>'
        : mine(a) && !reserveMissed ? `<span class="diff-good">🏆 You won</span>${avg ? `<br><small class="hint">${money(Math.abs(avg - bid))} ${bid <= avg ? 'under' : 'over'} market</small>` : ''}`
        : reserveMissed ? `<span class="diff-bad">Reserve ${money(a.reserve)} not met</span>`
        : !avg ? '<span class="hint">Sold · no market price</span>'
        : `<span class="${bid <= avg ? 'diff-good' : 'diff-bad'}">Sold ${money(Math.abs(avg - bid))} ${bid <= avg ? 'under' : 'over'} (${Math.round(Math.abs(avg - bid) / avg * 100)}%)</span>`;
      const pic = photos(a)[0];
      const title = esc(a.cardName || 'Untitled auction') + (a.cardNumber ? ` <small class="hint">${esc(hashNo(a.cardNumber))}</small>` : '');
      return `<tr>
        <td><div class="under-item" data-id="${esc(a.id)}"><div class="thumb">${pic ? `<img src="${esc(pic)}" alt="View photos" data-act="zoom" data-i="0" role="button">` : ''}</div>
          <span>${/\/posts\/\d+/.test(a.postUrl || '') ? `<a href="${safeHref(a.postUrl)}" target="_blank" rel="noopener">${title}</a>` : title}${a.grade ? ' · ' + esc(a.grade) : ''}</span></div></td>
        <td class="num">${bid == null ? '—' : money(bid)}<br><small class="hint">${a.bidCount || 0} bid${a.bidCount === 1 ? '' : 's'}</small></td>
        <td class="num">${avg ? money(avg) : '—'}</td>
        <td class="num">${result}</td>
        <td class="num">${esc(localTimeText(endOf(a)))}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="5" class="hint">${loaded ? 'Nothing has ended yet.' : 'Loading…'}</td></tr>`;
  }

  function renderUnder() {
    const now = Date.now();
    const live = auctions.filter(a => isTracked(a) && (!endOf(a) || new Date(endOf(a)) > now));
    const rows = live.map(a => {
      const avg = marketPrice(a);
      const bid = a.currentBid ?? a.startBid ?? (avg ? 0 : null); // no bids yet counts as $0
      return { a, bid, avg, diff: bid != null && avg ? avg - bid : null, pct: bid != null && avg ? (avg - bid) / avg : null };
    }).filter(r => r.diff != null && r.diff > 0) // only auctions whose bid is under the market value
      .sort((x, y) => y.pct - x.pct);
    $('underList').innerHTML = rows.length ? rows.map(({ a, bid, avg, diff, pct }) => {
      const cd = countdownText(endOf(a));
      const diffCell = diff == null ? (avg ? '' : `<a href="${safeHref(marketLinks(a)[0][1])}" target="_blank" rel="noopener">eBay AU sold ↗</a>`)
        : `<span class="${diff >= 0 ? 'diff-good' : 'diff-bad'}">${diff >= 0 ? money(diff) + ' under' : money(-diff) + ' over'} (${Math.round(Math.abs(pct) * 100)}%)</span>`;
      return `<tr>
        <td><div class="under-item" data-id="${esc(a.id)}"><div class="thumb">${photos(a)[0] ? `<img src="${esc(photos(a)[0])}" alt="View photos" data-act="zoom" data-i="0" role="button">` : ''}</div>
          <span>${/\/posts\/\d+/.test(a.postUrl || '') ? `<a href="${safeHref(a.postUrl)}" target="_blank" rel="noopener">${esc(a.cardName || 'Untitled auction')}</a>` : esc(a.cardName || 'Untitled auction')}${a.grade ? ' · ' + esc(a.grade) : ''}</span></div></td>
        <td class="num">${money(bid)}${a.currentBid == null && a.startBid == null ? '<br><small class="hint">no bids yet</small>' : ''}</td>
        <td class="num">${avg ? money(avg) + (qtyOf(a) > 1 && a.ebaySold == null ? `<br><small class="hint">${qtyOf(a)} × ${money(avg / qtyOf(a))}</small>` : '') + (confidence(a) ? '<br>' + confChip(confidence(a)) : '') : '—'}</td>
        <td class="num">${diffCell}</td>
        <td class="num"><span class="countdown${cd.soon ? ' soon' : ''}" data-ends="${esc(endOf(a) || '')}">${cd.text}</span></td>
      </tr>`;
    }).join('') : `<tr><td colspan="5" class="hint">No live auctions are under market value right now.</td></tr>`;
  }

  // Facebook auctions are re-read from the saved post text and comments every time the page loads,
  // so improvements to the reader apply straight away, without updating the extension.
  // Anything you corrected in "Fix details" is kept.
  // "2 x Prismatic ETB", "Prismatic ETB x3", "Lot of 4 ..." -> how many of the item are in the lot.
  function lotQty(title) {
    title = title.replace(LOT_LABEL, ''); // "Lot 3 3x Booster Box": the 3 after "Lot" is the seller's lot number
    const m = title.match(/(?:^|\s)(\d{1,2})\s*[x×]\s+\S/i) || title.match(/\S\s+[x×]\s?(\d{1,2})\b/i) || title.match(/\blot of (\d{1,2})\b/i);
    const n = m ? +m[1] : 1;
    return n >= 2 && n <= 50 ? n : null;
  }
  function derive(a) {
    if (a.source !== 'facebook' || !a.raw) return a;
    const out = { ...a };
    const edited = a.edited || {};
    const parsed = P.parse(a.raw, new Date(a.addedAt || a.lastSeenAt || Date.now()), { postOnly: true });
    if (!parsed.cardName) {
      const fromPhoto = (a.imageText || []).map(t => t.replace(/\s+/g, ' ').trim()).find(t => t.length >= 4 && t.length <= 80);
      parsed.cardName = fromPhoto ? fromPhoto.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : (a.seller ? 'Auction by ' + a.seller : '');
    }
    // Graded when the post says so, or when the photo shows a slab whose label gives the grade
    // ("GEM MT 10" → PSA 10). Otherwise clear a grade an older reader saved.
    const slab = a.photoId && a.photoId.slab && a.photoId.slab.grade ? a.photoId.slab : null;
    out.gradeFromPhoto = false;
    if (!edited.grade) {
      out.grade = parsed.grade || (slab ? `${slab.grader} ${slab.grade}` : '');
      out.gradeFromPhoto = !parsed.grade && !!slab;
    }
    for (const f of ['title', 'cardName', 'postage', 'startBid', 'buyNow', 'hasReserve', 'reserve', 'antiSnipe', 'antiSnipeMins', 'antiSnipeWindow', 'incLow', 'incHigh', 'incAt', 'wholeDollars']) {
      if (edited[f] || edited[f === 'hasReserve' ? 'reserve' : f]) continue;
      if (parsed[f] != null && parsed[f] !== '') out[f] = parsed[f];
    }
    if (parsed.endsAt && !edited.endsAt) { out.endsAt = parsed.endsAt; out.zone = parsed.zone; }
    // Reads the parser isn't sure of, minus the ones already fixed by hand.
    const fixedBy = { ends: 'endsAt', zone: 'endsAt', 'end-guess': 'endsAt', 'end-past': 'endsAt', 'end-far': 'endsAt', 'zones-disagree': 'endsAt', ampm: 'endsAt', 'bad-date': 'endsAt', card: 'cardName', reserve: 'reserve', 'reserve-unknown': 'reserve', 'lone-price': 'reserve', prices: 'reserve' };
    out.parseWarnings = (parsed.warnings || []).filter(w => !edited[fixedBy[w.code]] && w.code !== 'end-past' && w.code !== 'bid-jump');
    if (window.PatGroups && a.postUrl && PatGroups.isSupported(a.postUrl) === false) out.parseWarnings.unshift({ code: 'group', message: `It's from a group the tracker isn't made for (it reads ${PatGroups.names})` });
    // A title as long as a sentence is post text, not an item name (usually a whole lot with no
    // single card named): it's shown as "Lot #1", "Lot #2"… instead. Numbers are given after all cards are read.
    out.wholeLot = !edited.cardName && !out.cardNumber && !parsed.cardNumber && !out.grade && ((out.cardName || '').length > 70 || (out.cardName || '').split(/\s+/).length > 10 || /^Auction by /.test(out.cardName || ''));
    if (!edited.qty) out.qty = out.wholeLot ? null : lotQty(out.cardName || '');
    if (!edited.cardNumber && parsed.cardNumber) out.cardNumber = parsed.cardNumber;
    // A graded slab's label gives the card number after its "#" ("#020").
    if (!edited.cardNumber && !out.cardNumber && slab && slab.number) out.cardNumber = slab.number;
    if (!edited.setName && parsed.setName) out.setName = parsed.setName;
    // The card read from the photo backs up the post: it names the card when the post doesn't
    // (or only gives a long description), and adds the set and number when the post has just the name.
    const pid = a.photoId && (a.photoId.status === 'ok' || (a.photoId.status === 'partial' && a.photoId.multi)) ? a.photoId : null;
    // Only the Pokémon's name could be read off the photo: still better than a post title that names no card.
    const part = !pid && a.photoId && a.photoId.status === 'partial' && a.photoId.pokemon && !edited.cardName ? a.photoId.pokemon : null;
    if (part && !out.cardNumber && !new RegExp(`(^|[^a-z])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'i').test(out.cardName || '') && !/\b(etb|elite trainer|booster|box|bundle|tin|collection|pack|sealed|lot)\b/i.test(out.cardName || '')) {
      out.sellerTitle = out.cardName; out.cardName = part; out.photoNameOnly = true; out.wholeLot = false;
    }
    out.photoUsed = null;
    out.multi = false; out.items = null;
    if (pid && pid.multi && !edited.cardName) {
      out.multi = true; out.items = pid.items; out.sellerTitle = out.cardName; out.cardName = pid.items.map(x => x.name).join(' & ');
      out.wholeLot = false; out.qty = 1;
      if (!edited.cardNumber) out.cardNumber = '';
    } else if (pid && !edited.cardName) {
      // The card found from the photo comes first; the post's title only helps. Exceptions: sealed product
      // (a box or ETB in the title), and an uncertain photo match when the post itself gives a card number.
      const longTitle = (out.cardName || '').length > 70 || (out.cardName || '').split(/\s+/).length > 10; // a description, not a name
      const sealed = !longTitle && /\b(etb|elite trainer|booster|box|bundle|tin|collection|pack|sealed|blister)\b/i.test(out.cardName || '');
      // An uncertain picture match never replaces a title that already names the Pokémon (or gives a number).
      const titleNames = !longTitle && !!pid.pokemon && new RegExp(`(^|[^a-z])${pid.pokemon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'i').test(out.cardName || '');
      // A guess between look-alikes only names a post that names nothing itself ("Auction by …").
      const namesNothing = !out.cardName || /^Auction by /.test(out.cardName);
      if (!sealed && pid.distinct === 1 && !(pid.guessed && (out.cardNumber || titleNames || !namesNothing))) {
        out.photoUsed = 'name';
        if (normName(out.cardName) !== normName(pid.name)) out.sellerTitle = out.cardName;
        out.cardName = pid.name;
      } else if (!sealed && !pid.guessed && !out.cardNumber && new RegExp(`(^|[^a-z])${pid.pokemon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'i').test(out.cardName || '')) out.photoUsed = 'number';
      if (out.photoUsed) {
        // A guess between look-alike printings gives the name only: its set and number could be another printing's.
        if (!edited.cardNumber && pid.number && !pid.guessed) out.cardNumber = pid.number;
        if (!edited.setName && (!pid.guessed || pid.setFromPost)) out.setName = pid.set;
        out.wholeLot = false;
        if (!edited.qty) out.qty = lotQty(out.sellerTitle || out.cardName || '');
      }
    }
    // A single card shows as its name, with the number beside it and the set underneath ("MAGIKARP 19/98 / Ancient
    // Origins"): a set named in the title moves to the set line. Not for lots, sealed product or several cards.
    if (!out.multi && !out.wholeLot && !edited.cardName && window.PhotoId && window.PhotoId.splitSet &&
        !/\b(etb|elite trainer|booster|box|bundle|tin|collection|pack|sealed|blister|case|display|lot|binder|bulk|cards)\b|\b\d+\s*x\b|\bx\s*\d+\b/i.test(out.cardName || '')) {
      const sp = window.PhotoId.splitSet(out.cardName, (a.raw || '').split('\n').slice(0, 6).join('\n'));
      if (sp && (!out.setName || edited.setName || normName(out.setName) === normName(sp.set) || out.setFromTitle)) {
        if (!out.sellerTitle) out.sellerTitle = out.cardName;
        // With a card number the rarity words are just description ("Full Art Holo Ultra Rare").
        out.cardName = out.cardNumber ? (sp.name.replace(/\b(full art|holo(foil)?|ultra rare|secret rare|rare|reverse holo)\b/gi, ' ').replace(/\s+/g, ' ').trim() || sp.name) : sp.name;
        if (!edited.setName && !out.setName) { out.setName = sp.set; out.setFromTitle = true; }
      }
    }
    // End time and anti-snipe (rule read from the post, e.g. "+5 mins within the last 5 mins").
    // Only comment times from Facebook count (not when the tracker happened to read them), and
    // anything posted after the end is left out of the bids.
    const endsMs = out.endsAt && !a.extendedByHand ? new Date(out.endsAt).getTime() : null;
    let endMs = endsMs;
    out.extendedTo = null;
    const comments = Array.isArray(a.allComments) ? a.allComments : null;
    // Bidding rules from the post ("Minimum $1 increments up to $50, $5 after, whole dollars"):
    // going through the bids in the order they were placed, a bid only counts if it beats the
    // highest so far by the minimum step (and is whole dollars). Others are left out.
    const rules = out.incLow != null;
    const stepAt = high => (out.incAt != null && high >= out.incAt ? out.incHigh : out.incLow);
    const minNext = high => high == null ? (out.startBid || (rules ? 1 : 0)) : high + (rules ? stepAt(high) : 0.01);
    let valid = [], broke = 0;
    if (comments) {
      let high = null;
      const order = comments.map((c, i) => ({ c, i, amount: P.bidAmount(c.text) })).filter(x => x.amount != null)
        .sort((x, y) => (x.c.at && y.c.at ? x.c.at - y.c.at : x.i - y.i));
      for (const x of order) {
        const ok = x.amount >= minNext(high) && !(rules && out.wholeDollars && x.amount % 1);
        if (!ok) { if (rules && (high == null || x.amount > high)) broke++; continue; }
        high = x.amount; valid.push(x);
      }
    }
    // Anti-snipe: a counted bid placed within the last few minutes before the current end moves the
    // end to that bid's time plus the stated minutes; later bids are checked against the new end.
    if (endMs && out.antiSnipe) {
      const add = (out.antiSnipeMins || 5) * 60e3, win = (out.antiSnipeWindow || out.antiSnipeMins || 5) * 60e3;
      for (const { c } of valid.filter(x => x.c.at)) {
        if (c.at > endMs) break;
        if (c.at >= endMs - win) endMs = Math.max(endMs, c.at + add);
      }
      if (endMs > endsMs) out.extendedTo = new Date(endMs).toISOString();
    }
    const inTime = c => !(endMs && c.at && c.at > endMs);
    out.lateComments = comments && endMs ? comments.filter(c => !inTime(c)).length : 0;
    if (comments && !a.manualBid) {
      const bids = valid.filter(x => inTime(x.c));
      const top = bids[bids.length - 1];
      if (top) Object.assign(out, { currentBid: top.amount, topBidder: top.c.name });
      out.bidCount = bids.length;
      out.brokenBids = broke;
    }
    out.nextBid = rules ? minNext(out.currentBid ?? null) : null;
    // A whole set ("30/30"): several cards, so no card number and no single-card price.
    const sc = !edited.cardNumber && (parsed.setCount || setCountOf(out));
    if (sc) { out.cardNumber = ''; out.setCount = sc; }
    else if (!edited.cardNumber) delete out.setCount;
    return out;
  }

  // "Find all market prices": every live card with no market price yet gets its eBay AU sold page (or PriceCharting,
  // when that's the card's source) opened in a background tab by the extension, one by one, and read like a click.
  function fillJobs() {
    const now = Date.now(), jobs = [];
    for (const a of auctions.filter(isTracked)) {
      if (a.example || a.wholeLot || marketPrice(a) != null || (endOf(a) && new Date(endOf(a)) <= now)) continue;
      if (a.multi && a.items) a.items.forEach((_, i) => { const ia = itemAuction(a, i); if (!ebayMarket(ia)) jobs.push({ id: a.id, item: i, url: marketLinks(ia)[0][1] }); });
      else if (a.priceSource === 'pc') jobs.push({ id: a.id, url: marketLinks(a).find(l => l[0] === 'PriceCharting')[1] });
      else jobs.push({ id: a.id, url: marketLinks(a)[0][1] });
    }
    return jobs;
  }
  function extAtLeast(maj, min) { const v = (chrome.runtime.getManifest().version || '0').split('.').map(Number); return v[0] > maj || (v[0] === maj && v[1] >= min); }
  let fillState = null, fillSent = [], stopTimer = null, fillStopping = false, fillStoppedByYou = false;
  try { fillSent = JSON.parse(sessionStorage.getItem('patFillJobs') || '[]'); } catch {}
  function showFill() {
    if (!inExtension) return;
    const n = fillJobs().length, f = fillState;
    const running = f && f.running && Date.now() - Date.parse(f.at) < 90e3;
    $('fillBtn').hidden = !running && !n;
    $('fillBtn').disabled = !!running;
    $('fillBtn').textContent = running ? `Finding prices… ${f.done} of ${f.total}` : `Find all market prices (${n})`;
    $('fillStop').hidden = !running;
    $('fillStop').disabled = fillStopping;
    $('fillStop').textContent = fillStopping ? 'Stopping…' : 'Stop';
    if (!running) fillStopping = false;
    $('fillStatus').textContent = running ? '' : !f ? '' : f.stopped === 'you' || (f.stopped === 'blocked' && fillStoppedByYou) ? `Stopped. Prices found for ${f.found} of ${f.done} checked.` : f.stopped === 'blocked'
      ? `Stopped after ${f.done} of ${f.total}: eBay stopped showing results. Open one card's "eBay AU sold" link yourself (eBay may ask you to confirm you're a person), then press the button again.`
      : f.total ? `Last run found prices for ${f.found} of ${f.total}.` : '';
  }
  // Stop: newer extensions stop on 'ebay-fill-stop'; 0.25.0 stops when told the card it's on can't be read,
  // so that's sent for the current card (again each second, in case it's between cards) until the run ends.
  function stopFill() {
    fillStopping = true; fillStoppedByYou = true; showFill();
    const send = () => {
      if (!fillState || !fillState.running) { clearInterval(stopTimer); stopTimer = null; return; }
      chrome.runtime.sendMessage({ type: 'ebay-fill-stop' });
      const cur = fillState.current || (fillSent[fillState.done] || {}).id;
      if (cur) chrome.runtime.sendMessage({ type: 'ebay-blocked', id: cur });
    };
    send(); clearInterval(stopTimer); stopTimer = setInterval(send, 1000);
  }
  async function startFill() {
    fillStopping = false; fillStoppedByYou = false;
    if (!extAtLeast(0, 25)) { $('fillStatus').textContent = 'This button needs extension 0.25.0. Reinstall the extension once with the new zip, then press it again.'; return; }
    const jobs = fillJobs();
    if (!jobs.length) return;
    fillState = { running: true, total: jobs.length, done: 0, found: 0, at: new Date().toISOString() }; showFill();
    fillSent = jobs; try { sessionStorage.setItem('patFillJobs', JSON.stringify(jobs.map(j => ({ id: j.id })))); } catch {}
    chrome.runtime.sendMessage({ type: 'ebay-fill', jobs });
  }
  let sortFlipped = false;
  function showSortDir() {
    const names = { deal: ['Best deal first', 'Worst deal first'], ends: ['Ending soonest first', 'Ending latest first'], added: ['Newest first', 'Oldest first'], price: ['Lowest price first', 'Highest price first'] }[$('sort').value];
    $('sortDir').textContent = sortFlipped ? '↑' : '↓';
    $('sortDir').title = names[sortFlipped ? 0 : 1] + ' (click to flip)';
    $('sortDir').setAttribute('aria-label', 'Showing ' + names[sortFlipped ? 1 : 0].toLowerCase() + '. Click to flip.');
  }
  function render() {
    renderFound();
    renderUnder();
    renderEnded();
    const filter = $('filter').value, sort = $('sort').value;
    const now = Date.now();
    let list = auctions.filter(isTracked);
    if (filter === 'live') list = list.filter(a => !endOf(a) || new Date(endOf(a)) > now);
    // Under market: live auctions only, whose bid is under the market price.
    if (filter === 'under') list = list.filter(a => { const m = marketPrice(a), b = a.currentBid ?? a.startBid ?? 0; return m && b < m && (!endOf(a) || new Date(endOf(a)) > now); });
    // Each sort has a natural order (best deal, soonest end, newest first); the arrow button flips it.
    // Cards with nothing to sort by (no price, no end time) stay at the bottom either way.
    const dir = sortFlipped ? -1 : 1;
    const by = (key, a, b) => { const x = key(a), y = key(b); return x == null && y == null ? 0 : x == null ? 1 : y == null ? -1 : dir * (x - y); };
    const ratio = a => verdict(a).ratio ?? null;
    const ends = a => endOf(a) ? +new Date(endOf(a)) : null;
    const added = a => a.addedAt ? -Date.parse(a.addedAt) : null;
    // Under market (with Best deal): smallest discount first, as asked; the arrow flips it too.
    if (sort === 'deal') list.sort(filter === 'under' ? (a, b) => by(x => ratio(x) == null ? null : -ratio(x), a, b) : (a, b) => by(ratio, a, b));
    if (sort === 'ends') list.sort((a, b) => by(ends, a, b));
    if (sort === 'added') list.sort((a, b) => by(added, a, b));
    // Price: the current bid (or the starting bid when nobody has bid yet), lowest first.
    if (sort === 'price') list.sort((a, b) => by(x => x.currentBid ?? x.startBid ?? null, a, b));
    if (!loaded) { $('count').textContent = ''; return; } // keep the loading screen from app.html
    $('grid').removeAttribute('aria-busy');
    $('count').textContent = `(${list.length})`;
    showFill();
    // Opened "How this was worked out" and "Fix details" stay open when the cards are redrawn (every update redraws them).
    const openNow = new Set([...$('grid').querySelectorAll('.slab details[open]')].map(d => d.closest('.slab').dataset.id + '|' + [...d.closest('.slab').querySelectorAll('details')].indexOf(d)));
    queueMicrotask(() => openNow.forEach(k => { const [id, i] = k.split('|'); const card = [...$('grid').querySelectorAll('.slab')].find(c => c.dataset.id === id); const d = card && card.querySelectorAll('details')[+i]; if (d) d.open = true; }));
    $('grid').innerHTML = list.length ? list.map(renderCard).join('') :
      `<div class="empty">${auctions.some(isTracked) ? (filter === 'live' ? 'No auctions tracked so far.' : 'Nothing matches this filter.') : inExtension ? 'Nothing tracked yet. Open your auction group on Facebook and press "+ Track this auction" on any auction post.' : 'No auctions yet. Paste a post above and press Add to tracker.'}</div>`;
  }

  function tick() {
    document.querySelectorAll('.countdown[data-ends]').forEach(el => {
      const cd = countdownText(el.dataset.ends || null);
      el.textContent = cd.text;
      el.classList.toggle('soon', cd.soon);
      el.closest('.slab')?.classList.toggle('ended', cd.ended);
    });
  }

  // Remove straight away, with a few seconds to undo.
  let undoTimer = null;
  function removeWithUndo(a) {
    if (a.source === 'facebook') updateField(a, { dismissed: true, tracked: false }); else store.remove(a.id);
    const toast = $('toast');
    toast.innerHTML = `Removed ${esc(a.cardName || 'auction')}. <button type="button" id="undoBtn">Undo</button>`;
    toast.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { toast.hidden = true; }, 6000);
    $('undoBtn').addEventListener('click', () => { store.save({ ...a }); toast.hidden = true; });
  }

  async function updateField(a, patch) {
    try { await (store.patch ? store.patch(a.id, patch) : store.save({ ...a, ...patch })); }
    catch (e) { $('storeStatus').textContent = 'Not saved: ' + (e.message || e.code); }
  }

  /* ---------- wiring ---------- */
  let photoTarget = null; // the shared file picker serves both the bench and card photos
  function wire() {
    $('raw').addEventListener('input', readBench);
    $('fZone').addEventListener('change', () => { if (parsed && parsed.endsAt) $('fEnds').value = isoToWall(parsed.endsAt, $('fZone').value); });
    $('saveBtn').addEventListener('click', addAuction);
    $('clearBtn').addEventListener('click', resetBench);
    // Phones: one tap pastes what you copied from Facebook, instead of press-and-hold, Paste.
    if (navigator.clipboard && navigator.clipboard.readText) {
      $('pasteBtn').hidden = false;
      $('pasteBtn').addEventListener('click', async () => {
        const text = await readClipboard();
        if (!text || !text.trim()) { $('parseNote').textContent = 'Nothing to paste. Copy the post in Facebook first, or press and hold in the box and tap Paste.'; return; }
        const link = (FB_LINK.exec(text) || [''])[0];
        const body = text.replace(FB_LINK, '').trim();
        if (link && body.length < 16) { benchUrl = link; $('parseNote').textContent = 'That was just the post\'s link. Copy the post text and comments too, then tap Paste again.'; return; }
        if (link) benchUrl = link;
        $('raw').value = body; readBench();
      });
    }
    $('filter').addEventListener('change', render);
    document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
      const view = t.dataset.view;
      document.querySelectorAll('.tab').forEach(x => x.setAttribute('aria-pressed', String(x === t)));
      $('underSection').hidden = view !== 'under';
      $('endedSection').hidden = view !== 'ended';
      $('trackingSection').hidden = view !== 'tracking';
    }));
    $('sort').addEventListener('change', () => { sortFlipped = false; showSortDir(); render(); });
    $('fillBtn').addEventListener('click', startFill);
    $('fillStop').addEventListener('click', stopFill);
    if (inExtension) {
      chrome.storage.local.get('ebayFill').then(r => { fillState = r.ebayFill || null; showFill(); });
      chrome.storage.onChanged.addListener(ch => { if (ch.ebayFill) { fillState = ch.ebayFill.newValue; showFill(); } });
    }
    $('sortDir').addEventListener('click', () => { sortFlipped = !sortFlipped; showSortDir(); render(); });
    showSortDir();

    const pick = () => $('file').click();
    $('drop').addEventListener('click', pick);
    $('drop').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    $('file').addEventListener('change', async e => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      if (photoTarget) { const a = auctions.find(x => x.id === photoTarget); photoTarget = null; if (a) updateField(a, { image: await shrinkImage(file) }); return; }
      setPendingImage(await shrinkImage(file));
    });
    ['dragover', 'dragenter'].forEach(t => $('drop').addEventListener(t, e => { e.preventDefault(); $('drop').classList.add('over'); }));
    ['dragleave', 'drop'].forEach(t => $('drop').addEventListener(t, () => $('drop').classList.remove('over')));
    $('drop').addEventListener('drop', async e => {
      e.preventDefault();
      const file = [...e.dataTransfer.files].find(f => f.type.startsWith('image/'));
      if (file) setPendingImage(await shrinkImage(file));
    });
    document.addEventListener('paste', async e => {
      const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      setPendingImage(await shrinkImage(file));
    });

    let lb = { pics: [], i: 0 };
    const showLb = () => { $('lbImg').src = lb.pics[lb.i]; $('lbLens').hidden = !/^https?:/.test(lb.pics[lb.i] || ''); $('lbLens').href = lensUrl(lb.pics[lb.i] || ''); $('lbCount').textContent = `${lb.i + 1} of ${lb.pics.length}`; $('lbPrev').hidden = $('lbNext').hidden = lb.pics.length < 2; };
    const photoNote = a => {
      const l = a.photoLog || {}, n = x => x ? (x.error ? 'error' : x.found) : '–';
      return `v${chrome.runtime.getManifest().version} · Photos found · Facebook page: ${n(l.facebook)} · background: ${n(l.background)} · album: ${n(l.album)}${l.album && l.album.status ? ` (${l.album.status}, ${Math.round((l.album.size || 0) / 1024)}KB)` : ''}`;
    };
    const openLightbox = (pics, i, a) => { lb = { pics, i, a }; showLb(); $('lbRemove').hidden = !a || pics.length < 2; $('lbNote').textContent = a ? photoNote(a) : ''; $('lightbox').hidden = false; };
    const step = d => { lb.i = (lb.i + d + lb.pics.length) % lb.pics.length; showLb(); };
    $('lbPrev').addEventListener('click', e => { e.stopPropagation(); step(-1); });
    $('lbNext').addEventListener('click', e => { e.stopPropagation(); step(1); });
    $('endedList').addEventListener('click', e => {
      if (e.target.dataset.act !== 'zoom') return;
      const a = auctions.find(x => x.id === e.target.closest('[data-id]').dataset.id);
      if (a) openLightbox(photos(a), 0, a);
    });
    $('underList').addEventListener('click', e => {
      if (e.target.dataset.act !== 'zoom') return;
      const a = auctions.find(x => x.id === e.target.closest('[data-id]').dataset.id);
      if (a) openLightbox(photos(a), 0, a);
    });
    $('lbRemove').addEventListener('click', e => {
      e.stopPropagation();
      const a = lb.a && auctions.find(x => x.id === lb.a.id);
      if (!a) return;
      const hidden = [...(a.hiddenPhotos || []), photoKey(lb.pics[lb.i])];
      updateField(a, { hiddenPhotos: hidden });
      lb.pics = lb.pics.filter((_, j) => j !== lb.i); lb.a = { ...a, hiddenPhotos: hidden };
      if (!lb.pics.length) { $('lightbox').hidden = true; return; }
      lb.i = Math.min(lb.i, lb.pics.length - 1); showLb(); $('lbRemove').hidden = lb.pics.length < 2;
    });
    $('lightbox').addEventListener('click', e => { if (e.target.id !== 'lbImg' && e.target.id !== 'lbLens') $('lightbox').hidden = true; });
    document.addEventListener('keydown', e => {
      if ($('lightbox').hidden) return;
      if (e.key === 'Escape') $('lightbox').hidden = true; else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
    });

    $('grid').addEventListener('click', async e => {
      const card = e.target.closest('.slab'); if (!card) return;
      const a = auctions.find(x => x.id === card.dataset.id); if (!a) return;
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'photo') { photoTarget = a.id; $('file').click(); }
      if (act === 'zoom') openLightbox(photos(a), Number(e.target.closest('[data-i]').dataset.i) || 0, a);
      if (act === 'delete') { card.querySelector('[data-act="confirm-delete"]').hidden = false; e.target.textContent = 'Keep it'; e.target.dataset.act = 'keep'; }
      else if (act === 'keep') { card.querySelector('[data-act="confirm-delete"]').hidden = true; e.target.textContent = 'Remove'; e.target.dataset.act = 'delete'; }
      if (act === 'confirm-delete') { if (a.source === 'facebook') updateField(a, { dismissed: true }); else store.remove(a.id); }
      if (act === 'remove-now') removeWithUndo(a);
      if (act === 'untrack') updateField(a, { tracked: false });
      if (act === 'exclude-sale') { const k = e.target.closest('[data-key]').dataset.key; updateField(a, { ebayExcluded: [...new Set([...(a.ebayExcluded || []), k])] }); }
      if (act === 'restore-sales') updateField(a, { ebayExcluded: [] });
      if (act === 'src-ebay' || act === 'src-pc') updateField(a, { priceSource: act === 'src-pc' ? 'pc' : 'ebay' });
      if (act === 'update-now') { chrome.runtime.sendMessage({ type: 'update-now', id: a.id }); e.target.textContent = 'Updating…'; }
      if (act === 'recheck') chrome.runtime.sendMessage({ type: 'ebay-check', id: a.id, force: true });
      if (act === 'copy-saved') {
        // What was saved for this auction (minus big page copies and photos), plus what the tracker made of it.
        (async () => {
          const raw = (await chrome.storage.local.get('auction:' + a.id))['auction:' + a.id] || {};
          const { pcPage, debug, image, images, albumImages, ownImages, allComments, ebayAuto, ebayItems, pc, ...keep } = raw;
          if (keep.photoId) keep.photoId = { ...keep.photoId, text: (keep.photoId.text || '').slice(0, 200) };
          const shown = { cardName: a.cardName, setName: a.setName, cardNumber: a.cardNumber, grade: a.grade, endsAt: a.endsAt, zone: a.zone, photoUsed: a.photoUsed, sellerTitle: a.sellerTitle };
          const json = JSON.stringify({ saved: keep, shown, comments: (allComments || []).length, page: location.href.split('?')[0], at: new Date().toISOString() }, null, 1);
          try { await navigator.clipboard.writeText(json); e.target.textContent = 'Copied ✓'; }
          catch { e.target.textContent = 'Copy failed'; }
        })();
      }
      if (act === 'update') {
        const text = (card.querySelector('[data-field="repaste"]')?.value || '').trim();
        const typedBid = numOrNull(card.querySelector('[data-field="currentBid"]').value);
        const val = f => card.querySelector(`[data-field="${f}"]`).value.trim();
        const patch = { currentBid: typedBid, manualBid: typedBid !== a.currentBid, cardName: val('cardName'), grade: val('grade'), cardNumber: val('cardNumber').toUpperCase().replace(/^#\s*/, ''), setName: val('setName'),
          reserve: numOrNull(val('reserve')), zone: val('zone'), qty: numOrNull(val('qty')), postage: numOrNull(val('postage')), ebaySold: numOrNull(val('marketValue')) };
        if (patch.reserve != null) patch.hasReserve = true;
        const ends = wallToIso(val('ends'), patch.zone);
        if (ends) { patch.endsAt = ends; patch.extendedTo = null; }
        // Remember what you changed so later updates from Facebook don't overwrite it.
        const edited = { ...(a.edited || {}) };
        for (const f of ['cardName', 'grade', 'reserve', 'cardNumber', 'setName', 'postage']) if (patch[f] !== a[f] && !(patch[f] === '' && a[f] == null)) edited[f] = true;
        if (ends && ends !== a.endsAt) edited.endsAt = true;
        if (patch.qty !== (a.qty > 1 ? a.qty : null)) edited.qty = true;
        patch.edited = edited;
        if (text) {
          const p = P.parse(text);
          if (p.currentBid != null) Object.assign(patch, { currentBid: p.currentBid, topBidder: p.topBidder, bidCount: p.bidCount });
          if (p.endsAt) Object.assign(patch, { endsAt: p.endsAt, zone: p.zone });
          patch.raw = text;
        }
        updateField(a, patch);
      }
    });
    $('foundList').addEventListener('click', e => {
      const row = e.target.closest('.found-row'); const act = e.target.closest('[data-act]')?.dataset.act;
      const a = row && auctions.find(x => x.id === row.dataset.id);
      if (!a || !act) return;
      if (act === 'track') updateField(a, { tracked: true });
      if (act === 'hide') updateField(a, { dismissed: true });
    });
    $('hideAll').addEventListener('click', () => auctions.filter(isFound).forEach(a => updateField(a, { dismissed: true })));
    $('grid').addEventListener('change', e => {
      const field = e.target.dataset.field;
      if (field !== 'ebaySold' && field !== 'ebayQuery' && field !== 'pcQuery') return;
      const a = auctions.find(x => x.id === e.target.closest('.slab').dataset.id);
      if (!a) return;
      updateField(a, { [field]: field === 'ebaySold' ? numOrNull(e.target.value) : e.target.value.trim() });
      if (field === 'ebayQuery' && inExtension) setTimeout(() => chrome.runtime.sendMessage({ type: 'ebay-check', id: a.id, force: true }), 300);
      if (field === 'pcQuery') setTimeout(pcQueue, 300);
    });
  }

  async function start() {
    fillZoneSelect($('fZone'), 'QLD');
    if (inExtension) { // auctions arrive from Facebook, so hand entry starts tucked away
      $('bench').hidden = true;
      $('sub').textContent = 'The auctions you picked on Facebook, with live bids next to what each card last sold for on eBay.';
      $('benchToggle').hidden = false;
      $('benchToggle').addEventListener('click', () => { $('bench').hidden = !$('bench').hidden; });
      const showDump = d => {
        $('debugBox').hidden = !d;
        if (d) $('debugText').value = JSON.stringify(d, null, 1);
      };
      chrome.storage.local.get('debugDump').then(r => showDump(r.debugDump));
      chrome.storage.onChanged.addListener(ch => { if (ch.debugDump) showDump(ch.debugDump.newValue); });
      $('debugCopy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText($('debugText').value); $('debugCopy').textContent = 'Copied ✓'; }
        catch { $('debugText').select(); $('debugCopy').textContent = 'Press Ctrl/Cmd+C'; }
      });
      $('debugClear').addEventListener('click', () => chrome.storage.local.remove('debugDump'));
      const saveSetting = async patch => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...(settings || {}), ...patch } }); };
      chrome.storage.local.get('settings').then(({ settings }) => {
        // Bids always update by themselves: in the background while Chrome is open, and right away
        // when the tracker opens (no buttons). Turns auto-update back on if it was switched off before.
        if (settings && settings.autoUpdate === false) saveSetting({ autoUpdate: true });
        if (settings && settings.claudeKey) saveSetting({ claudeKey: null }); // the Card reader was removed: forget its key
        chrome.runtime.sendMessage({ type: 'update-now' });
        $('sweepMinutes').value = String(settings && settings.sweepMinutes != null ? settings.sweepMinutes : 5);
      });
      // eBay image search was removed: forget any eBay keys saved for it.
      chrome.storage.local.get('settings').then(({ settings }) => { if (settings && settings.ebayApp) saveSetting({ ebayApp: null }); photoIdQueue(); });
      const showMe = st => {
        myName = (st && (st.myName || st.myNameAuto)) || '';
        $('meToggle').hidden = false;
        $('meToggle').textContent = myName ? `You: ${myName}` : 'Your Facebook name';
        $('meName').placeholder = (st && st.myNameAuto) || 'Your name as it shows on Facebook';
        render();
      };
      chrome.storage.local.get('settings').then(({ settings }) => showMe(settings));
      chrome.storage.onChanged.addListener(ch => { if (ch.settings) showMe(ch.settings.newValue); });
      $('meToggle').addEventListener('click', () => { $('meBox').hidden = !$('meBox').hidden; $('meName').value = myName; });
      $('meForm').addEventListener('submit', async e => { e.preventDefault(); await saveSetting({ myName: $('meName').value.trim() || null }); $('meBox').hidden = true; });
      $('sweepMinutes').addEventListener('change', e => saveSetting({ sweepMinutes: Number(e.target.value) }));
      const showScan = r => {
        const n = (k, w) => `${r[k]} ${w}${r[k] === 1 ? '' : 's'}`;
        $('storeStatus').textContent = !r ? 'Press "+ Track this auction" on Facebook to add auctions. Update them whenever you like.'
          : r.error === 'logged-out' ? 'Update failed: you seem to be logged out of Facebook in Chrome.'
          : r.error ? `Update ${ago(r.at)} failed (${r.error}).`
          : r.mode === 'silent' && !r.posts ? `Update ${ago(r.at)} couldn't read the post. It updates again on its own, or straight away when you open the post on Facebook.`
          : `Last update ${ago(r.at)}${r.comments != null ? ` · read ${r.comments} comment${r.comments === 1 ? '' : 's'}` : ''}`;
      };
      chrome.storage.local.get('lastScan').then(r => showScan(r.lastScan));
      const showGroups = groups => {
        const list = Object.values(groups || {});
        $('watch').hidden = true; // auctions are now picked with the Track button on Facebook
        if (!list.length) return;
        $('watchTitle').textContent = 'Watching ' + list.map(g => g.name || g.id).join(', ');
        const last = list.map(g => g.lastSweep).filter(Boolean).sort().pop();
        $('watchNote').textContent = `Checked quietly in the background while Chrome is open, no tabs opened${last ? `. Last check ${ago(last)}.` : '. First check starting soon.'}`;
      };
      chrome.storage.local.get('groups').then(r => showGroups(r.groups));
      chrome.storage.onChanged.addListener(c => { if (c.groups) showGroups(c.groups.newValue); });
      $('groupForm').addEventListener('submit', e => {
        e.preventDefault();
        const url = $('groupUrl').value.trim();
        if (!/facebook\.com\/groups\/[^/?#]+/.test(url)) { $('watchNote').textContent = 'That doesn\'t look like a Facebook group link. It should contain facebook.com/groups/.'; return; }
        chrome.runtime.sendMessage({ type: 'add-group', url: url.startsWith('http') ? url : 'https://' + url });
        $('groupUrl').value = '';
        $('watchNote').textContent = 'Added. Checking it now…';
      });
      $('checkNow').addEventListener('click', () => { chrome.runtime.sendMessage({ type: 'check-now' }); $('watchNote').textContent = 'Checking now…'; });
      chrome.storage.onChanged.addListener(c => { if (c.lastScan) showScan(c.lastScan.newValue); });
    }
    // The paste-a-post form starts hidden so it doesn't flash on load; without the extension it's the way in.
    if (!inExtension) $('bench').hidden = false;
    const onSite = !(window.chrome && window.chrome.storage && window.chrome.runtime && window.chrome.runtime.id);
    $('verBadge').textContent = `${onSite ? 'Site v' + SITE_VERSION : 'Built-in page v' + SITE_VERSION} · Extension ${inExtension ? 'v' + chrome.runtime.getManifest().version : 'not connected'}`;
    if (onSite && !inExtension) $('noExt').hidden = false;
    wire();
    render();
    if (!loaded && $('loadStep')) $('loadStep').textContent = inExtension ? 'Getting your tracked auctions…' : 'Getting your saved auctions…';
    store = await initStore();
    $('storeStatus').textContent = store.kind === 'db' ? 'Saved to this page, on every device' : store.kind === 'chrome' ? $('storeStatus').textContent : 'Saved in this browser';
    let first = true;
    // If the saved auctions never arrive (extension stopped answering), stop loading after 10 seconds.
    setTimeout(() => { if (!loaded && $('loadStep')) $('loadStep').textContent = 'Still getting your auctions, almost there…'; }, 4000);
    setTimeout(() => { if (!loaded) { loaded = true; render(); } }, 10000);
    store.subscribe(list => {
      loaded = true;
      auctions = list.map(derive);
      let lotNo = 0;
      [...auctions].sort((x, y) => String(x.addedAt || '').localeCompare(String(y.addedAt || ''))).forEach(a => { if (a.wholeLot) { a.lotText = a.cardName; a.cardName = `Lot #${++lotNo}`; } });
      // Save corrected grades back, so the eBay page reader (which filters sold listings by the saved grade)
      // doesn't hunt for "PSA 9" on a sealed box that an older reader wrongly marked as graded.
      if (inExtension && store.patch) list.forEach((raw, i) => {
        const g = auctions[i].grade || '';
        if (raw.source === 'facebook' && (raw.grade || '') !== g) store.patch(raw.id, { grade: g });
        // The background eBay check searches the saved name, so it gets the name read from the photo too.
        if (raw.source === 'facebook' && auctions[i].photoUsed === 'name' && raw.cardName !== auctions[i].cardName) store.patch(raw.id, { cardName: auctions[i].cardName, photoNamed: true });
        // A photo name saved by an older reader that no longer applies (an uncertain picture guess): back to the post's name.
        else if (raw.source === 'facebook' && raw.photoNamed && auctions[i].photoUsed !== 'name' && !(raw.edited || {}).cardName) {
          const own = auctions[i].lotText || auctions[i].cardName;
          if (own && raw.cardName !== own) store.patch(raw.id, { cardName: own, photoNamed: false });
        }
      });
      if (first && shared && !inExtension) {
        benchUrl = shared.url;
        if (shared.text) { $('raw').value = shared.text; readBench(); }
        else $('parseNote').textContent = 'Facebook only shared the post\'s link. Copy the post text and its comments, then tap Paste.';
        // Sharing a post that's already tracked updates its bid straight away.
        const same = parsed && findTracked(shared.text, shared.url);
        if (same && parsed.currentBid != null) updateTracked(same, parsed, shared.text);
        $('bench').scrollIntoView({ block: 'start' });
      } else if (first && !list.length && !$('raw').value && !inExtension) {
        $('raw').value = EXAMPLE; readBench();
        $('parseNote').textContent = 'Example post loaded. Press Add to tracker to try it, or Clear and paste your own.';
      }
      if (first) { loadSetNames(); loadMonNames(); }
      first = false;
      render();
      pcQueue().then(tcgQueue);
      photoIdQueue();
    }, err => { loaded = true; render(); $('storeStatus').textContent = 'Could not load saved auctions: ' + (err.message || err.code); });
    setInterval(tick, 1000);
  }
  start();
})();
