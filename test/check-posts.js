// Reads every sample post and checks it against test/expected.json (the right answers, written by hand),
// then checks bid comments against test/bids.json.
// Run: node test/check-posts.js   Add a post to test/posts/ and its expected fields to expected.json.
// Fields you can check: card, set, number, grade, reserve ("none" = no reserve), ends (ISO time or null),
// start, buyNow, postage, incLow, incHigh, incAt, antiSnipe, now (when the post was read), and warns (warning codes the parser must raise, e.g. ["zone"]).
const P = require('../parser.js'); const fs = require('fs');
const now = new Date('2026-10-26T04:00:00Z');
const expected = JSON.parse(fs.readFileSync(__dirname + '/expected.json', 'utf8'));
let bad = 0;
for (const f of fs.readdirSync(__dirname + '/posts').sort((a, b) => parseInt(a) - parseInt(b))) {
  const want = expected[f] || {};
  // Real posts carry the time they were read ("now"), so "tonight" and dates resolve as they did then.
  const r = P.parse(fs.readFileSync(__dirname + '/posts/' + f, 'utf8'), want.now ? new Date(want.now) : now, { postOnly: true });
  const got = { card: r.cardName, set: r.setName, number: r.cardNumber, grade: r.grade, reserve: r.hasReserve === false ? 'none' : r.reserve, ends: r.endsAt,
    start: r.startBid, buyNow: r.buyNow, postage: r.postage, incLow: r.incLow, incHigh: r.incHigh, incAt: r.incAt, antiSnipe: r.antiSnipe };
  const wrong = Object.keys(want).filter(k => k !== 'warns' && k !== 'now' && JSON.stringify(want[k]) !== JSON.stringify(got[k] === undefined ? null : got[k]));
  const codes = (r.warnings || []).map(w => w.code);
  const missing = (want.warns || []).filter(c => !codes.includes(c));
  // A post the hand-written answers say is right in full shouldn't raise warnings it doesn't expect.
  const extra = codes.filter(c => !(want.warns || []).includes(c));
  const msgs = wrong.map(k => `${k}: got ${JSON.stringify(got[k])}, want ${JSON.stringify(want[k])}`)
    .concat(missing.map(c => `missing warning "${c}"`), extra.map(c => `unexpected warning "${c}"`));
  if (msgs.length) bad++;
  console.log(msgs.length ? '✗' : '✓', f, msgs.length ? msgs.join('; ') : got.card);
}
const bids = JSON.parse(fs.readFileSync(__dirname + '/bids.json', 'utf8'));
for (const [c, want] of Object.entries(bids)) {
  const got = P.bidAmount(c);
  if (got !== want) { bad++; console.log('✗ bid', JSON.stringify(c), `got ${got}, want ${want}`); }
}
// Only the groups the reader was trained on are tracked.
const G = require('../groups.js');
for (const [url, want] of [['https://www.facebook.com/groups/pokemonauctionsaustralia/posts/1/', true], ['https://www.facebook.com/groups/4724686894233910/posts/2/', true], ['https://www.facebook.com/groups/909226947184696/posts/2/', false],
  ['https://www.facebook.com/groups/pokemoncardsau/posts/3/', false], ['/groups/feed/', null], ['', null]]) {
  if (G.isSupported(url) !== want) { bad++; console.log('✗ group', url, `got ${G.isSupported(url)}, want ${want}`); }
}
console.log(bad ? `${bad} failing` : `all ${Object.keys(expected).length} posts and ${Object.keys(bids).length} bid comments pass`);
process.exitCode = bad ? 1 : 0;
