// The tracker page lives on the website, so it updates without reinstalling the extension.
const SITE_URL = 'https://bidmon.vercel.app/';
const TRACKER_URL = SITE_URL + 'app.html';
/* Background worker: saves the auctions you track, looks up eBay sold prices, and updates
   a tracked post when you ask it to. Nothing runs on a timer. */
importScripts('parser.js', 'groups.js', 'ebay.js', 'fbjson.js', 'sync.js');
const P = self.AuctionParser;
const E = self.EbaySold;

const EBAY_STALE_MS = 6 * 3600e3;
const KEY = id => 'auction:' + id;

async function getAuction(id) { return (await chrome.storage.local.get(KEY(id)))[KEY(id)] || null; }
async function putAuction(a) { await chrome.storage.local.set({ [KEY(a.id)]: a }); }
async function allAuctions() {
  return Object.entries(await chrome.storage.local.get(null)).filter(([k]) => k.startsWith('auction:')).map(([, v]) => v);
}
async function settings() {
  const { settings: s } = await chrome.storage.local.get('settings');
  return { ...(s || {}) };
}

/* ---------- posts seen on Facebook ---------- */
async function onAuctionSeen(p, fromTabId, track) {
  if (!p.postUrl) p = { ...p, postUrl: null };
  // Posts from other groups never get a Track button (content.js checks the group by address and by name),
  // so a post that arrives here was already checked.
  // Read the post on its own, and the bids straight from the comments, so nothing in the post
  // (like a "·" in the header) can be mistaken for where the comments start.
  const raw = p.text;
  const parsed = P.parse(raw, new Date(), { postOnly: true });
  const bids = (p.comments || []).map(c => ({ name: c.name, amount: P.bidAmount(c.text) })).filter(x => x.amount != null);
  const top = bids.reduce((m, x) => (!m || x.amount > m.amount ? x : m), null);
  // A post whose item is only named in its photos: use the words Facebook read off the photo, or the seller.
  if (!parsed.cardName) {
    const fromPhoto = (p.imageText || []).map(t => t.replace(/\s+/g, ' ').trim()).find(t => t.length >= 4 && t.length <= 80);
    parsed.cardName = fromPhoto ? fromPhoto.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : (p.seller ? 'Auction by ' + p.seller : '');
  }
  Object.assign(parsed, { currentBid: top ? top.amount : null, topBidder: top ? top.name : null, bidCount: bids.length });
  // The same post can arrive under a temporary id (before its link was known) and later under its
  // real one; match them by the start of the post and the seller so they stay one auction.
  const fp = fingerprint(p.text, p.seller);
  let old = await getAuction(p.key);
  if (!old) {
    // Two different real post ids are always two different posts, even from the same seller with a similar title.
    const realId = id => /^\d+$/.test(id);
    const twin = (await allAuctions()).find(x => !(realId(x.id) && realId(p.key)) && (x.fingerprint === fp || (x.raw && fingerprint(x.raw, x.seller) === fp)));
    if (twin) {
      old = twin;
      if (twin.id !== p.key && /^\d+$/.test(p.key)) { await chrome.storage.local.remove(KEY(twin.id)); old = { ...twin, id: p.key }; }
      else p = { ...p, key: twin.id };
    }
  }
  // Two sellers under one post number: one reading took a neighbouring post's number by mistake (Facebook's
  // page can put another post's photo link inside a post). The post's own page (p.exact) settles who it is.
  let reset = false;
  if (old && old.seller && p.seller && old.seller !== p.seller) {
    if (p.exact) {
      // The saved auction was really a different post: keep it as its own card (without the borrowed link
      // and photos) and start this number over from its own page.
      if (!old.sellerVerified && old.tracked !== false && !old.dismissed && old.raw) {
        const moved = { ...old, id: textKey(old.raw), postUrl: null, photoSet: null, images: [], albumImages: [], ownImages: [], image: null, photoId: null, photoNamed: false, movedFrom: old.id,
          currentBid: null, topBidder: null, bidCount: 0, lastBidAt: null, allComments: [], commentFix: null, sellerVerified: false };
        if (!(await getAuction(moved.id))) await putAuction(moved);
      }
      reset = true;
    } else if (track && old.sellerVerified) {
      // You pressed Track on a post that borrowed this number: track it under its own text instead.
      p = { ...p, key: textKey(p.text), postUrl: null, photoSet: null };
      old = await getAuction(p.key);
    } else if (!track) return; // a neighbouring post's reading: ignore it
  }
  // Only posts you pressed Track on are kept.
  if (track === false) { if (old) await putAuction({ ...old, tracked: false, dismissed: true }); return; }
  if (!track && !(old && old.tracked !== false && !old.dismissed)) return;
  const ownAlbum = reset && old.photoSet && old.photoSet.endsWith('.' + p.key); // the album found by this number is this post's
  const a = reset ? { id: p.key, addedAt: old.addedAt, source: 'facebook', tracked: old.tracked, dismissed: old.dismissed, edited: {},
      ...(ownAlbum ? { photoSet: old.photoSet, albumImages: old.albumImages || [], images: old.albumImages || [], image: (old.albumImages || [])[0] || null } : {}) }
    : old ? { ...old } : { id: p.key, addedAt: p.seenAt, source: 'facebook' };
  if (p.exact) a.sellerVerified = true;
  if (track) { a.tracked = true; a.dismissed = false; }
  a.fingerprint = fp;

  // Card details: take the newest reading, except for anything you corrected by hand.
  const edited = a.edited || {};
  for (const f of ['title', 'cardName', 'grade', 'postage', 'startBid', 'buyNow', 'hasReserve', 'reserve', 'antiSnipe']) {
    if (edited[f] || edited[f === 'hasReserve' ? 'reserve' : f]) continue;
    if (parsed[f] != null && parsed[f] !== '') a[f] = parsed[f];
    else if (a[f] === undefined) a[f] = parsed[f];
  }
  if (parsed.endsAt && !edited.endsAt) { a.endsAt = parsed.endsAt; a.zone = parsed.zone; }
  // Anti-snipe: a late bid can push the end out, so keep the latest end we know of.
  if (false) { // anti-snipe extensions are now worked out on the website from comment times
    const endMs = new Date(a.endsAt).getTime();
    const ext = new Date(a.lastBidAt).getTime() + 5 * 60e3;
    if (new Date(a.lastBidAt).getTime() > endMs - 5 * 60e3 && ext > endMs) a.extendedTo = new Date(ext).toISOString();
  }
  if (!a.seller && p.seller) a.seller = p.seller;
  // Photos: keep every photo seen from any reading (Facebook only shows some at a time), one copy each.
  // How many photos each kind of reading found, so a missing photo can be traced to its source.
  a.photoLog = { ...(a.photoLog || {}), [p.source || 'facebook']: { found: (p.images || []).length, at: p.seenAt } };
  // Photos from the background check can include other posts on the same page, so only photos
  // read from the post itself (and its own album below) are kept.
  if (p.images && p.images.length && p.source !== 'background') {
    const photoId = u => (u.split('?')[0].split('/').pop() || u);
    const ids = new Set();
    const dedupe = list => list.filter(u => !ids.has(photoId(u)) && ids.add(photoId(u))).slice(0, 20);
    if (p.imagesVerified) {
      // Photos that link to this very post: these plus the post's own album replace whatever was there,
      // which clears out photos an older version mixed in from other posts.
      a.ownImages = dedupe([...p.images, ...(a.ownImages || [])]);
      ids.clear();
      a.images = dedupe([...a.ownImages, ...(a.albumImages || [])]);
    } else {
      a.images = dedupe([...(a.images || []), ...p.images]); // photos already on the card keep their place, new ones go after
    }
  }
  if (p.image) a.image = p.image;
  if (p.postUrl) a.postUrl = p.postUrl;
  // Only this post's own album ("pcb.<post id>"), never one from a post shown next to it.
  if (p.photoSet && (!/^\d+$/.test(a.id) || p.photoSet.endsWith('.' + a.id))) a.photoSet = p.photoSet;
  if (a.photoSet && /^\d+$/.test(a.id) && !a.photoSet.endsWith('.' + a.id)) a.photoSet = 'pcb.' + a.id;
  a.raw = raw;
  a.lastSeenAt = p.seenAt;
  a.extendedTo = null;

  // Read from the post's own page with at least as many comments as Facebook says it has: that's every comment as
  // it is now. It replaces what was kept, so a bid edited afterwards ("750" changed to "250") or deleted doesn't linger.
  const complete = p.exact && (p.comments || []).length > 0 && (p.comments || []).length >= (a.commentTotal || 0);
  // Bids: the highest dollar comment we've ever seen wins (comments can scroll out of view), unless this reading has them all.
  if (complete && !a.manualBid) { a.currentBid = parsed.currentBid; a.topBidder = parsed.topBidder; a.bidCount = parsed.bidCount; }
  else if (parsed.currentBid != null && (a.currentBid == null || parsed.currentBid > a.currentBid || a.manualBid)) {
    if (a.currentBid == null || parsed.currentBid > a.currentBid) a.lastBidAt = p.seenAt;
    a.currentBid = parsed.currentBid;
    a.topBidder = parsed.topBidder;
    a.manualBid = false;
  }
  if (!complete) a.bidCount = Math.max(a.bidCount || 0, parsed.bidCount);
  a.commentsRead = (p.comments || []).length;
  // Facebook's own comment count ("15 comments"), to show whether every comment was read.
  if (p.commentTotal) a.commentTotal = p.commentTotal;
  if (track) a.readStatus = { state: 'reading', pct: 55, at: new Date().toISOString() };
  // Every comment ever read, and the words Facebook read off the photos, so the tracker website can
  // re-read the post with its newest rules.
  // Each comment keeps when it was posted (from Facebook) and when it was first read, so the
  // tracker website can leave out comments made after the auction ended.
  // Once after this update, the comments are started again from a reading of the post itself, which clears
  // out comments an older version took from other posts (a wrong current bid). Later readings add to them.
  const fresh = a.commentFix !== 1 && (p.comments || []).length > 0;
  if (fresh) a.commentFix = 1;
  const prev = new Map((a.allComments || []).map(c => [c.name + '|' + c.text, c]));
  const known = new Map((fresh || complete ? [] : a.allComments || []).map(c => [c.name + '|' + c.text, c]));
  if (complete) for (const c of p.comments) { const o = prev.get(c.name + '|' + c.text); if (o) known.set(c.name + '|' + c.text, { ...o, at: c.at || o.at || null }); }
  for (const c of p.comments || []) {
    const k = c.name + '|' + c.text, old = known.get(k);
    if (!old) known.set(k, { name: c.name, text: c.text, at: c.at || null, seen: p.seenAt });
    else if (!old.at && c.at) known.set(k, { ...old, at: c.at });
  }
  a.allComments = [...known.values()].slice(-500);
  if (p.imageText && p.imageText.length) a.imageText = p.imageText;

  if (!a.photoSet && /^\d+$/.test(a.id)) a.photoSet = 'pcb.' + a.id;
  await putAuction(a);
  // Fill in the rest of the post's photos when you press Track/Update, or if they're missing or stale.
  if (track) finishRead(a.id);
  else if (!a.photosFetchedAt || a.photoFix !== 2 || Date.now() - new Date(a.photosFetchedAt) > 6 * 3600e3) fetchPhotos(a.id);
}
// Right after Track or Update: the post's full page (every comment, without opening a tab) and its photo album,
// then a note on the auction saying what was read, shown under the Track button so the post needn't be opened to check.
const finishing = new Set();
async function finishRead(id) {
  if (finishing.has(id)) return;
  finishing.add(id);
  try {
    const a = await getAuction(id);
    if (!a) return;
    // Each step moves the Track button's fill along: the whole post and its comments, then the photos.
    const step = async pct => { const cur = await getAuction(id); if (cur) await putAuction({ ...cur, readStatus: { state: 'reading', pct, at: new Date().toISOString() } }); };
    if (/\/posts\/\d+/.test(a.postUrl || '')) { await silentCheck(a.postUrl, (a.postUrl.match(/groups\/([^/]+)/) || [])[1], id).catch(() => {}); await step(80); }
    await fetchPhotos(id);
    const now = await getAuction(id);
    if (!now) return;
    const comments = Math.max(now.commentsRead || 0, (now.allComments || []).length);
    now.readStatus = { state: 'done', at: new Date().toISOString(), comments, total: now.commentTotal || null, bids: now.bidCount || 0, photos: (now.images || []).length, endsAt: now.endsAt || null };
    await putAuction(now);
  } finally { finishing.delete(id); }
}

// The id a post without a known link is kept under (as content.js does): from the start of its text.
function textKey(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
  let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
  return 'h' + (h >>> 0).toString(36);
}

// Same seller and same item title means the same auction, even if one copy was read before
// "See more" was opened.
function fingerprint(text, seller) {
  const title = (P.parse(String(text || ''), new Date(), { postOnly: true }).cardName || '').toLowerCase();
  const who = (seller || '').toLowerCase().trim();
  return who + '|' + (title.length >= 6 ? title : String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase());
}

// Merge auctions that were saved twice by older versions (one with an end time, one without).
async function mergeDuplicates() {
  const groups = new Map();
  for (const a of await allAuctions()) {
    if (a.source !== 'facebook' || !a.raw) continue;
    const fp = fingerprint(a.raw, a.seller);
    groups.set(fp, [...(groups.get(fp) || []), a]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    // Keep the most complete copy: a real post id first, then one with an end time, then the newest.
    list.sort((x, y) => (/^\d+$/.test(y.id) - /^\d+$/.test(x.id)) || (!!y.endsAt - !!x.endsAt) || String(y.lastSeenAt).localeCompare(String(x.lastSeenAt)));
    const [keep, ...others] = list;
    const rest = others.filter(r => !(/^\d+$/.test(r.id) && /^\d+$/.test(keep.id))); // never merge two real posts
    const merged = { ...keep };
    for (const r of rest) {
      for (const f of ['endsAt', 'zone', 'reserve', 'hasReserve', 'postage', 'image', 'postUrl', 'antiSnipe']) if (merged[f] == null && r[f] != null) merged[f] = r[f];
      if ((r.currentBid ?? -1) > (merged.currentBid ?? -1)) Object.assign(merged, { currentBid: r.currentBid, topBidder: r.topBidder });
      if (r.tracked !== false && !r.dismissed) { merged.tracked = true; merged.dismissed = false; }
      await chrome.storage.local.remove(KEY(r.id));
    }
    await putAuction(merged);
  }
}
chrome.runtime.onInstalled.addListener(mergeDuplicates);
chrome.runtime.onStartup.addListener(mergeDuplicates);

/* ---------- eBay sold prices ---------- */
const ebayQueue = [];
let ebayBusy = false;
function queueEbay(id) { if (!ebayQueue.includes(id)) ebayQueue.push(id); runEbay(); }
async function runEbay() {
  if (ebayBusy) return;
  ebayBusy = true;
  while (ebayQueue.length) {
    const id = ebayQueue.shift();
    await checkEbay(id);
    await new Promise(r => setTimeout(r, 4000)); // be gentle with eBay
  }
  ebayBusy = false;
}
async function checkEbay(id) {
  let a = await getAuction(id);
  if (!a) return;
  const query = (a.ebayQuery || `${a.cardName || ''} ${a.grade || ''}`).trim();
  if (!query) return;
  await putAuction({ ...a, ebayAuto: { ...(a.ebayAuto || {}), status: 'checking' } });
  let result;
  try {
    let sales = [];
    for (const site of ['au', 'us']) {
      const res = await fetch(E.searchUrl(query, site), { credentials: 'omit' });
      if (res.status === 403) throw new Error('eBay blocked the automatic lookup. Use the eBay AU sold link below.');
      if (!res.ok) throw new Error('eBay answered ' + res.status);
      sales = E.parseSold(await res.text(), a.cardName, a.grade);
      if (sales.length) break; // fall back to eBay US only when Australia has no sales
    }
    const s = E.summarise(sales);
    result = s.count ? { status: 'ok', ...s } : { status: 'none' };
  } catch (e) {
    result = { status: 'error', error: e.message };
  }
  a = await getAuction(id); // it may have changed while we were fetching
  if (a) await putAuction({ ...a, ebayAuto: { ...result, query, checkedAt: new Date().toISOString() } });
}

/* ---------- updating on request ---------- */

// Update a tracked post when you press Update in the tracker: fetch the post's page with your
// Facebook login, without opening a tab, and read the post and comments from the data in it.
const AUCTION_RE = /auction|\bbids?\b|reserve|\bSB\b|starting\s*bid/i;
// Found in the background (no Track press): a keyword alone isn't enough ("reserve your copy", "bid farewell"),
// so it must also have an auction's own wording ("no reserve", "SB", "ends 8pm", increments) or a starting bid,
// buy-now price or end time the reader can find.
function looksLikeAuction(text) {
  if (!AUCTION_RE.test(text || '')) return false;
  if (/\bauction|\bno\s*reserve|\breserve\s*[:=-]?\s*\$|\bSB\b|starting\s*bid|\bincrements?\b|anti\s*-?\s*snipe|\bends?\s*(?:at|on|:)?\s*\d/i.test(text)) return true;
  try { const p = self.AuctionParser.parse(text); return !!(p.startBid != null || p.buyNow != null || p.endsAt || (p.bids || []).length); } catch { return true; }
}
// All the photos in a post's album, read from Facebook's album page in the background (no tab).
async function fetchPhotos(id) {
  const a = await getAuction(id);
  if (!a || !a.photoSet) return;
  try {
    const res = await fetch(`https://www.facebook.com/media/set/?set=${a.photoSet}&type=1`, { credentials: 'include', headers: { accept: 'text/html' } });
    const html = await res.text();
    const found = FbJson.extractImages(html);
    const now = await getAuction(id);
    const log = { ...(now.photoLog || {}), album: { found: found.length, status: res.status, size: html.length, at: new Date().toISOString() } };
    if (!found.length) { await putAuction({ ...now, photoLog: log, photosFetchedAt: new Date().toISOString() }); return; }
    const ids = new Set();
    // The album is the post's full photo list, so it replaces what was gathered before (which could
    // include photos from other posts) unless it found fewer than the post shows.
    // Only photos known to be this post's (read from the post itself) are added to the album's.
    const base = now.ownImages || [];
    const images = [...found, ...base].filter(u => { const k = u.split('?')[0].split('/').pop(); return !ids.has(k) && ids.add(k); }).slice(0, 20);
    await putAuction({ ...now, images, albumImages: found.slice(0, 20), photoLog: log, photosFetchedAt: new Date().toISOString(), photoFix: 2 });
  } catch (e) {
    const now = await getAuction(id);
    if (now) await putAuction({ ...now, photoLog: { ...(now.photoLog || {}), album: { error: e.message, at: new Date().toISOString() } } });
  }
}

// Posts from your Facebook Saved folder: track each one and read it in the background (no tabs).
// A post that can't be read that way is still tracked from the bit of text the Saved page showed,
// and fills in the first time you open it or press Update.
async function trackSaved(posts) {
  const report = { at: new Date().toISOString(), saved: posts.length, tracked: 0, unread: 0 };
  // "pfbid…" links are remembered once read (or tried), so the Saved page doesn't fetch them again and again.
  const ids = (await chrome.storage.local.get('savedIds')).savedIds || {};
  for (const s of posts) {
    if (!/^(\d+|pfbid\w+)$/.test(s.id)) continue;
    if (s.groupId && self.PatGroups && self.PatGroups.isSupported(s.groupId) === false) continue;
    if (/^pfbid/.test(s.id) && ids[s.id] && (ids[s.id] !== 'unread' || s.background)) continue;
    const before = await getAuction(s.id);
    if (before && (before.dismissed || before.tracked !== false)) continue; // already tracked, or you removed it
    const key = await silentCheck(s.url, s.groupId, s.id, s.background ? 'auction' : true);
    const now = await getAuction(key || s.id);
    if (/^pfbid/.test(s.id)) { ids[s.id] = key || 'unread'; await chrome.storage.local.set({ savedIds: ids }); }
    if (/^pfbid/.test(s.id) && !key) { report.unread++; continue; } // a pfbid link that couldn't be read: no number to track it by yet
    if (now && now.tracked !== false && !now.dismissed) report.tracked++;
    else if (s.background) continue; // found in the background but unreadable: wait until you open it
    else {
      await putAuction({ ...(before || {}), id: s.id, source: 'facebook', postUrl: s.url, addedAt: (before && before.addedAt) || report.at,
        raw: (before && before.raw) || s.text, tracked: true, dismissed: false, fromSaved: true });
      report.unread++;
    }
    await new Promise(r => setTimeout(r, 1500));
  }
  await chrome.storage.local.set({ lastSaved: report });
}

// Your Facebook Saved list, read in the background every 10 minutes (no tab): any group post saved
// there that looks like an auction is tracked. Facebook builds that page mostly in the browser, so
// this may find nothing; opening a Saved folder yourself always works.
async function pollSaved() {
  const s = await settings();
  if (s.savedPoll === false || Date.now() - new Date(s.lastSavedPoll || 0) < 10 * 60e3) return;
  await chrome.storage.local.set({ settings: { ...s, lastSavedPoll: new Date().toISOString() } });
  try {
    const res = await fetch('https://www.facebook.com/saved/', { credentials: 'include', headers: { accept: 'text/html' } });
    const html = (await res.text()).replace(/\\\//g, '/');
    if (FbJson.loggedOut(html)) return;
    const seen = new Map();
    for (const m of html.matchAll(/https:\/\/www\.facebook\.com\/groups\/([^/"?\\]+)\/(?:posts|permalink)\/(\d+|pfbid\w+)/g))
      if (!seen.has(m[2])) seen.set(m[2], { id: m[2], groupId: m[1], url: `https://www.facebook.com/groups/${m[1]}/posts/${m[2]}/`, background: true });
    await chrome.storage.local.set({ lastSavedPoll: { at: new Date().toISOString(), found: seen.size, status: res.status } });
    if (seen.size) await trackSaved([...seen.values()].slice(0, 20));
  } catch (e) {
    await chrome.storage.local.set({ lastSavedPoll: { at: new Date().toISOString(), error: e.message } });
  }
}

async function silentCheck(url, groupId, targetId, track) {
  const report = { at: new Date().toISOString(), url: url.split('?')[0], posts: 0, auctions: 0, mode: 'silent' };
  try {
    const res = await fetch(url, { credentials: 'include', headers: { accept: 'text/html' } });
    const html = await res.text();
    if (FbJson.loggedOut(html)) { report.error = 'logged-out'; return; }
    const posts = FbJson.extractPosts(html);
    report.posts = posts.length;
    // When checking one tracked auction, make sure the reading lands on that card even if Facebook's ids differ.
    // A "pfbid…" link has no post number: its own page shows that post first.
    // Never another post on the page: that put other auctions' comments, bids and photos on this card.
    const target = targetId && (posts.find(p => p.key === targetId) || (/^pfbid/.test(targetId) && posts[0]));
    const exact = !!target && target.key === targetId; // read from that post's own page, by its own number
    if (targetId && !target) return;
    if (track && !target) return;
    if (track === 'auction' && !looksLikeAuction(target.text)) return; // found in the background: auctions only
    if (target && /^\d+$/.test(targetId)) target.key = targetId;
    report.comments = 0;
    for (const p of target ? [target] : posts) { // checking one auction: ignore the other posts on that page
      if (!target && !looksLikeAuction(p.text)) continue;
      report.comments = (report.comments || 0) + p.comments.length;
      report.auctions++;
      await onAuctionSeen({
        key: p.key,
        postUrl: p.postUrl || (groupId ? `https://www.facebook.com/groups/${groupId}/posts/${p.key}/` : url),
        seller: p.seller, image: p.image, images: p.images, text: p.text, comments: p.comments, seenAt: report.at, source: 'background', exact: exact && p === target,
      }, null, track || undefined);
    }
    return target ? target.key : null;
  } catch (e) {
    report.error = e.message;
  } finally {
    await chrome.storage.local.set({ lastScan: report });
  }
}

/* ---------- Find all market prices ---------- */
// The tracker's "Find all market prices" button: each card's eBay AU sold page (or PriceCharting page) is opened
// in a background tab, one at a time, exactly like clicking its link; the page is read by ebay-content.js /
// pc-content.js as usual, then the tab is closed. If eBay stops showing results (for example it asks you to prove
// you're a person), the run stops and asks you to open one link yourself. Nothing is bypassed.
let fillWaiter = null, fillStop = false;
async function fillStatus(patch) { const cur = (await chrome.storage.local.get('ebayFill')).ebayFill || {}; await chrome.storage.local.set({ ebayFill: { ...cur, ...patch, at: new Date().toISOString() } }); }
async function runFill(jobs) {
  const cur = (await chrome.storage.local.get('ebayFill')).ebayFill;
  if (cur && cur.running && Date.now() - Date.parse(cur.at) < 90e3) return;
  jobs = jobs.filter(j => j && typeof j.url === 'string' && /^https:\/\/(www\.ebay\.com\.au|www\.pricecharting\.com)\//.test(j.url) && /#pat=/.test(j.url)).slice(0, 60);
  await chrome.storage.local.set({ ebayFill: { running: true, total: jobs.length, done: 0, found: 0, stopped: null, at: new Date().toISOString() } });
  let found = 0, misses = 0;
  fillStop = false;
  for (const [i, job] of jobs.entries()) {
    if (fillStop) { await fillStatus({ running: false, stopped: 'you' }); return; }
    await fillStatus({ current: job.id });
    const tab = await chrome.tabs.create({ url: job.url, active: false });
    const got = await new Promise(res => { fillWaiter = { id: job.id, item: job.item ?? null, pc: /pricecharting/.test(job.url), res }; setTimeout(() => res(null), 30000); });
    fillWaiter = null;
    chrome.tabs.remove(tab.id).catch(() => {});
    if (got && got.stop) { chrome.tabs.remove(tab.id).catch(() => {}); await fillStatus({ done: i, found, running: false, stopped: 'you' }); return; }
    if (got && got.blocked) { await fillStatus({ done: i, found, running: false, stopped: 'blocked' }); return; }
    if (got) { misses = 0; if (got.ok) found++; } else misses++;
    await fillStatus({ done: i + 1, found });
    if (misses >= 2) { await fillStatus({ running: false, stopped: 'blocked' }); return; }
    if (i < jobs.length - 1) await new Promise(r => { const t = setTimeout(r, 5000 + Math.random() * 3000); fillWaiter = { id: null, res: () => { clearTimeout(t); r(); } }; });
    fillWaiter = null; // a calm pace, like clicking through by hand
  }
  await fillStatus({ running: false });
}

/* ---------- wiring ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // The tracker page reads PriceCharting prices through here (that site doesn't let other pages read it).
  // Only PriceCharting pages, read as a normal visit without your cookies.
  if (msg.type === 'pc-fetch') {
    let u = null; try { u = new URL(msg.url); } catch {}
    // Also: the Pokémon TCG card list (to name a card from the number on its photo), and Facebook's
    // photo files (to read the text on the card), returned as image data.
    const photo = u && (/(^|\.)fbcdn\.net$/.test(u.hostname) || u.hostname === 'images.pokemontcg.io' || u.hostname === 'assets.tcgdex.net');
    if (!u || u.protocol !== 'https:' || !(u.hostname === 'www.pricecharting.com' || u.hostname === 'api.pokemontcg.io' || u.hostname === 'api.tcgdex.net' || photo)) { sendResponse({ error: 'not allowed' }); return; }
    fetch(u.href, { credentials: 'omit' })
      .then(async r => {
        if (!photo) return sendResponse({ status: r.status, url: r.url, text: await r.text() });
        const bytes = new Uint8Array(await r.arrayBuffer());
        let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        sendResponse({ status: r.status, url: r.url, dataUrl: `data:${r.headers.get('content-type') || 'image/jpeg'};base64,${btoa(bin)}` });
      })
      .catch(e => sendResponse({ error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'ebay-fill' && Array.isArray(msg.jobs)) runFill(msg.jobs);
  if (msg.type === 'ebay-fill-stop') { fillStop = true; if (fillWaiter) fillWaiter.res({ stop: true }); }
  if (fillWaiter && msg.type === 'ebay-blocked' && msg.id === fillWaiter.id) fillWaiter.res({ blocked: true });
  if (fillWaiter && msg.id === fillWaiter.id && ((msg.type === 'ebay-result' && !fillWaiter.pc && (msg.item ?? null) === fillWaiter.item) || (msg.type === 'pc-page' && fillWaiter.pc))) fillWaiter.res({ ok: msg.type === 'pc-page' || (msg.result && msg.result.status === 'ok') });
  if (msg.type === 'track-saved' && Array.isArray(msg.posts)) trackSaved(msg.posts);
  if (msg.type === 'auction-seen') onAuctionSeen(msg.payload, sender.tab && sender.tab.id, msg.track);
  if (msg.type === 'debug-dump') {
    chrome.storage.local.set({ debugDump: msg.dump });
    const url = TRACKER_URL;
    chrome.tabs.query({ url: TRACKER_URL + '*' }).then(([t]) => t ? chrome.tabs.update(t.id, { active: true }) : chrome.tabs.create({ url }));
  }
  if (msg.type === 'pc-page') getAuction(msg.id).then(a => a && putAuction({ ...a, pcPage: { url: msg.url, html: String(msg.html).slice(0, 400000), at: new Date().toISOString() } }));
  if (msg.type === 'ebay-result') getAuction(msg.id).then(a => a && putAuction(msg.item != null ? { ...a, ebayItems: { ...(a.ebayItems || {}), [msg.item]: msg.result } } : { ...a, ebayAuto: msg.result }));
  if (msg.type === 'update-now') {
    (async () => {
      const list = msg.id ? [await getAuction(msg.id)] : (await allAuctions()).filter(a => a.tracked !== false && !a.dismissed);
      // Facebook tabs you already have open re-read the tracked posts showing there, exactly like
      // pressing each post's own Update button (no tabs are opened).
      const tabs = await chrome.tabs.query({ url: 'https://www.facebook.com/*' });
      for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'update-tracked', id: msg.id || null }).catch(() => {});
      for (const a of list) if (a && /\/posts\/\d+/.test(a.postUrl || '')) await checkAuction(a);
    })();
  }
});

// Right-click menu on Facebook group pages, for posts where the buttons don't show.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'pat-track', title: 'Track this auction', contexts: ['all'], documentUrlPatterns: ['https://www.facebook.com/groups/*'] });
    chrome.contextMenus.create({ id: 'pat-debug', title: 'Send this post to the tracker for fixing', contexts: ['all'], documentUrlPatterns: ['https://www.facebook.com/groups/*'] });
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'pat-debug' && tab) chrome.tabs.sendMessage(tab.id, { type: 'context-debug' }, { frameId: info.frameId || 0 }).catch(() => {});
  if (info.menuItemId === 'pat-track' && tab) chrome.tabs.sendMessage(tab.id, { type: 'context-track' }, { frameId: info.frameId || 0 }).catch(() => {});
});
// Automatic bid updates: re-read tracked live auctions in the background, more often near the end.
// This only fetches the post's page; it never opens a tab or clicks anything on your screen.
function dueEvery(a, now) {
  const end = new Date(a.extendedTo || a.endsAt || 0).getTime();
  if (!a.endsAt) return 15 * 60e3;
  const left = end - now;
  if (left < -10 * 60e3) return null; // ended a while ago: the final bid is in
  if (left < 15 * 60e3) return 60e3;
  if (left < 60 * 60e3) return 3 * 60e3;
  return 5 * 60e3;
}
let autoBusy = false;
async function checkAuction(a) {
  await silentCheck(a.postUrl, (a.postUrl.match(/groups\/([^/]+)/) || [])[1], a.id);
  const now = await getAuction(a.id);
  if (now) await putAuction({ ...now, lastAutoAt: new Date().toISOString() });
}
async function autoUpdate() {
  if (autoBusy || (await settings()).autoUpdate === false) return;
  autoBusy = true;
  try {
    const now = Date.now();
    const due = (await allAuctions())
      .filter(a => a.tracked !== false && !a.dismissed && /\/posts\/\d+/.test(a.postUrl || ''))
      .filter(a => { const every = dueEvery(a, now); return every != null && now - new Date(a.lastAutoAt || 0) >= every; })
      .slice(0, 5);
    for (const a of due) await checkAuction(a);
  } finally { autoBusy = false; }
}
// Create the timer once; re-creating it every time the extension wakes up would keep pushing it back.
chrome.alarms.get('auto-update', al => { if (!al) chrome.alarms.create('auto-update', { periodInMinutes: 1 }); });
chrome.alarms.onAlarm.addListener(al => { if (al.name === 'auto-update') { autoUpdate().finally(phoneSync); pollSaved(); } });

/* ---------- phone sync ----------
   When you connect a phone on the tracker page, this sends your tracked auctions (locked with the
   pairing secret, see sync.js) once a minute when something changed, and every 5 minutes anyway so the
   phone can tell the laptop is still checking. It also picks up posts you shared on the phone and
   tracks them here, so the laptop keeps their bids up to date. */
const SYNC_HEARTBEAT_MS = 5 * 60e3;
// What the phone needs to show an auction; the big page copies and pasted photos stay on the laptop.
function forPhone(a) {
  const { pcPage, debug, ...rest } = a;
  if (typeof rest.image === 'string' && rest.image.startsWith('data:') && rest.image.length > 60000) delete rest.image;
  if (Array.isArray(rest.allComments)) rest.allComments = rest.allComments.slice(-200);
  return rest;
}
async function phoneRequest(r) {
  if (!r || typeof r !== 'object') return null;
  if (r.type === 'untrack' && r.id) { const a = await getAuction(String(r.id)); if (a) await putAuction({ ...a, dismissed: true, tracked: false }); return 'removed'; }
  if (r.type === 'track' && r.id && !r.url) { const a = await getAuction(String(r.id)); if (a) await putAuction({ ...a, dismissed: false, tracked: true }); return a ? 'tracked' : null; }
  if (r.type !== 'track' || typeof r.url !== 'string') return null;
  let u; try { u = new URL(r.url); } catch { return null; }
  if (u.protocol !== 'https:' || !/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(u.hostname)) return null;
  // Share links (facebook.com/share/p/…) lead to the post's real address, which has the group and post id.
  let url = u.href;
  const POST = /facebook\.com\/groups\/([^/?#]+)\/(?:posts|permalink)\/(\d+|pfbid\w+)/;
  if (!POST.test(url)) {
    try { const res = await fetch(url, { credentials: 'include', headers: { accept: 'text/html' } }); url = res.url; if (!POST.test(url)) { const m = (await res.text()).replace(/\\\//g, '/').match(/https:\/\/www\.facebook\.com\/groups\/[^/"?\\]+\/(?:posts|permalink)\/(?:\d+|pfbid\w+)/); if (m) url = m[0]; } } catch { return 'unreadable'; }
  }
  const m = POST.exec(url);
  if (!m) return 'unreadable';
  const key = await silentCheck(`https://www.facebook.com/groups/${m[1]}/posts/${m[2]}/`, m[1], m[2], true);
  return key ? { result: 'tracked', key } : 'unreadable';
}
let syncBusy = false;
async function phoneSync(force) {
  const { phoneSync: ps } = await chrome.storage.local.get('phoneSync');
  if (!ps || !PatSync.validSecret(ps.secret) || syncBusy) return;
  syncBusy = true;
  const status = { ...(ps.status || {}) };
  try {
    const k = await PatSync.keys(ps.secret);
    const reqs = await PatSync.takeRequests(k);
    // Which auction each link shared on the phone became, so the phone can swap its own copy for this one.
    const links = { ...(ps.links || {}) };
    for (const r of reqs) {
      let result = await phoneRequest(r);
      if (result && result.key) { links[r.url] = result.key; result = result.result; }
      if (result) status.lastRequest = { at: new Date().toISOString(), type: r.type, result };
    }
    const linkList = Object.entries(links).slice(-100);
    ps.links = Object.fromEntries(linkList);
    const all = (await allAuctions()).filter(a => a.tracked !== false && !a.dismissed);
    const auctions = all.map(forPhone);
    const sig = JSON.stringify(auctions);
    let hash = 0; for (let i = 0; i < sig.length; i++) hash = (hash * 31 + sig.charCodeAt(i)) | 0;
    if (force || reqs.length || hash !== status.hash || Date.now() - new Date(status.sentAt || 0) >= SYNC_HEARTBEAT_MS) {
      const at = new Date().toISOString();
      await PatSync.putState(k, { v: 1, at, autoUpdate: (await settings()).autoUpdate !== false, auctions, links: ps.links });
      Object.assign(status, { hash, sentAt: at, count: auctions.length, error: null });
    }
  } catch (e) {
    status.error = String(e.message || e); status.errorAt = new Date().toISOString();
  } finally {
    syncBusy = false;
    const { phoneSync: now } = await chrome.storage.local.get('phoneSync');
    if (now && now.secret === ps.secret) await chrome.storage.local.set({ phoneSync: { ...now, links: ps.links || now.links, status } });
  }
}
chrome.runtime.onMessage.addListener(msg => { if (msg && msg.type === 'phone-sync-now') phoneSync(true); });
chrome.action.onClicked.addListener(async () => {
  const url = TRACKER_URL;
  const [tab] = await chrome.tabs.query({ url: TRACKER_URL + '*' });
  if (tab) chrome.tabs.update(tab.id, { active: true }); else chrome.tabs.create({ url });
});
