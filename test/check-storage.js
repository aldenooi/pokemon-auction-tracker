// Checks that removed auctions stay removed and auctions over a week old are erased (extension/background.js).
// Run: node test/check-storage.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const dir = path.join(__dirname, '..', 'extension');
function load() {
  let store = {};
  const ev = () => ({ addListener() {} });
  const chrome = {
    storage: { local: {
      async get(k) { if (k == null) return JSON.parse(JSON.stringify(store)); const out = {}; for (const x of [].concat(k)) if (x in store) out[x] = JSON.parse(JSON.stringify(store[x])); return out; },
      async set(o) { Object.assign(store, JSON.parse(JSON.stringify(o))); },
      async remove(k) { for (const x of [].concat(k)) delete store[x]; },
    }, onChanged: ev() },
    runtime: { onInstalled: ev(), onStartup: ev(), onMessage: ev(), getManifest: () => ({ version: 'test' }) },
    alarms: { get() {}, create() {}, onAlarm: ev() },
    contextMenus: { onClicked: ev(), removeAll() {}, create() {} },
    action: { onClicked: ev() }, tabs: { query: async () => [] },
  };
  const ctx = { chrome, console, setTimeout, URL, fetch: async () => { throw new Error('offline'); } };
  ctx.self = ctx;
  ctx.importScripts = (...files) => files.forEach(f => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f }));
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(dir, 'background.js'), 'utf8') + '\n;self.T = { sweepOld, onAuctionSeen, mergeDuplicates, trackSaved };', ctx, { filename: 'background.js' });
  return { T: ctx.T, get store() { return store; }, set store(s) { store = s; } };
}
let bad = 0;
const ok = (c, msg) => { if (!c) { bad++; console.log('FAIL', msg); } else console.log('ok  ', msg); };
const days = n => new Date(Date.now() - n * 864e5).toISOString();
const post = 'Zekrom ex #166 PSA 10 auction SB $100 no reserve';

(async () => {
  const b = load();
  b.store = {
    'auction:1': { id: '1', source: 'facebook', raw: post, seller: 'Sam', tracked: true, addedAt: days(10), lastBidAt: days(9) },          // no end time, old
    'auction:2': { id: '2', source: 'facebook', raw: 'Charizard PSA 9 auction', seller: 'Ann', tracked: true, endsAt: days(8) },             // ended 8 days ago
    'auction:3': { id: '3', source: 'facebook', raw: 'Pikachu PSA 10 auction', seller: 'Ann', tracked: true, endsAt: days(2) },               // ended 2 days ago: kept
    'auction:4': { id: '4', source: 'facebook', raw: 'Mew PSA 10 auction', seller: 'Bo', tracked: true, endsAt: days(-1) },                   // live: kept
    'auction:5': { id: '5', source: 'facebook', raw: 'Lugia PSA 10 auction', seller: 'Bo', tracked: false, dismissed: true, endsAt: days(-1) }, // removed
    'auction:m1': { id: 'm1', source: 'paste', raw: 'Old pasted', addedAt: days(12) },                                                       // pasted, old
    settings: { a: 1 },
  };
  await b.T.sweepOld();
  const keys = Object.keys(b.store).filter(k => k.startsWith('auction:')).sort();
  ok(JSON.stringify(keys) === JSON.stringify(['auction:3', 'auction:4']), 'old, ended and removed auctions are erased: ' + keys.join(','));
  ok(b.store.gone && b.store.gone['1'] && b.store.gone['5'] && !b.store.gone['m1'], 'erased Facebook auctions leave a note');

  // A background update or the Saved folder can't bring an erased post back, under its number or a temporary one.
  const seen = (key, track) => b.T.onAuctionSeen({ key, text: post, seller: 'Sam', comments: [], seenAt: new Date().toISOString(), postUrl: null }, null, track);
  await seen('1', undefined); ok(!b.store['auction:1'], 'update reading does not recreate it');
  await seen('1', 'saved'); ok(!b.store['auction:1'], 'Saved folder does not recreate it');
  await seen('1', 'auction'); ok(!b.store['auction:1'], 'background Saved poll does not recreate it');
  await seen('tmp-abc', 'saved'); ok(!b.store['auction:tmp-abc'], 'a temporary-id copy of the same post does not come back');
  await b.T.trackSaved([{ id: '1', url: 'https://www.facebook.com/groups/x/posts/1/', text: post }]);
  ok(!b.store['auction:1'], 'trackSaved skips it');
  // A relisted card under a new real post number is a different post.
  await seen('99', 'saved'); ok(!!b.store['auction:99'], 'a new post number with the same card is still tracked from Saved');
  // Pressing Track yourself always works, and clears the note.
  await seen('1', true); ok(b.store['auction:1'] && b.store['auction:1'].tracked === true, 'pressing Track brings it back');
  ok(!b.store.gone['1'], 'and the note is cleared');

  // Removed copy + live twin: merging must not undo the removal.
  const c = load();
  c.store = {
    'auction:tmp1': { id: 'tmp1', source: 'facebook', raw: post, seller: 'Sam', tracked: false, dismissed: true },
    'auction:77': { id: '77', source: 'facebook', raw: post, seller: 'Sam', tracked: false, dismissed: false },
  };
  await c.T.mergeDuplicates();
  ok(c.store['auction:tmp1'] && c.store['auction:tmp1'].dismissed && c.store['auction:77'].tracked === false, 'merging ignores removed copies');
  // An update reading of a removed auction doesn't revive it.
  await c.T.onAuctionSeen({ key: 'tmp1', text: post, seller: 'Sam', comments: [], seenAt: new Date().toISOString() }, null, 'saved');
  ok(c.store['auction:tmp1'].dismissed === true, 'Saved folder does not revive a removed auction');

  console.log(bad ? `${bad} failed` : 'all passed');
  process.exit(bad ? 1 : 0);
})();
