// Reads saved eBay sold-search pages and checks which sales count and what the average comes out at.
// Run: node test/check-ebay.js
const E = require('../extension/ebay.js'); const fs = require('fs');
let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? '✓' : '✗', name, ok ? '' : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
const page = f => fs.readFileSync(__dirname + '/' + f, 'utf8');

// Older s-item markup: real prices, a "Shop on eBay" ad, a price range and graded copies.
const g = E.parseSold(page('ebay-fixture.html'), 'Gengar PSA 10', 'PSA 10');
check('gengar: only PSA 10 sales', g.map(s => s.price), [610, 1450]);
check('gengar: no best offers', g.some(s => s.bestOffer), false);

// "Morpeko ex 117/84": titles say "(117/84)" or "117 / 084", every price crossed out (best offer accepted).
const m = E.parseSold(page('ebay-morpeko.html'), 'Morpeko ex 117/84', '');
check('morpeko: all 4 matching sales read', m.map(s => s.price), [127.72, 134.25, 126.13, 130]);
check('morpeko: other card left out', m.some(s => /Pikachu/.test(s.title)), false);
check('morpeko: marked best offer', m.every(s => s.bestOffer), true);
check('morpeko: sold dates', m.map(s => s.soldDate), ['7 Nov 2026', '13 Oct 2026', '12 Oct 2026', '9 OCT 2026']);
const sm = E.summarise(m);
check('morpeko: average from asking prices', [sm.count, sm.average, !!sm.bestOffer], [4, 130, true]);

// A real sold price beats best-offer asking prices.
const mixed = E.summarise([{ price: 100, bestOffer: true }, { price: 90 }, { price: 110 }]);
check('mixed: best offers left out', [mixed.count, mixed.average, !!mixed.bestOffer], [2, 100, false]);

// Number written in other ways still matches.
const ok = E.matcher('Morpeko ex 117/84', '');
check('matcher: (117/84)', ok('Morpeko ex (117/84) - SIR'), true);
check('matcher: 117 / 084', ok('Morpeko ex 117 / 084'), true);
check('matcher: other card', ok('Pikachu ex 238/191'), false);

// Sealed booster box, sold dates in capitals ("SOLD 15 DEC 2026"): the old reader skipped every sale.
const bb = E.parseSold(page('ebay-booster-box.html'), 'Sealed Mega Evolution Pitch Black Booster Box', '');
check('booster box: sales with capital SOLD dates read', bb.map(s => [s.price, s.soldDate]), [[290, '14 DEC 2026'], [479.95, '14 DEC 2026']]);
check('booster box: other set (Delta Reign) left out', bb.some(s => /Delta Reign/.test(s.title)), false);
check('booster box: dates parse', bb.every(s => Date.parse(s.soldDate) > 0), true);

// A sold-only search page whose dates can't be read: the matching listings still count, the others don't.
const undatedHtml = page('ebay-booster-box.html').replace(/SOLD \d+ DEC 2026/g, '');
check('undated sold page: read', E.parseSold(undatedHtml, 'Sealed Mega Evolution Pitch Black Booster Box', '', { soldPage: true }).map(s => s.price), [290, 479.95]);
check('undated, not a sold search: nothing', E.parseSold(undatedHtml, 'Sealed Mega Evolution Pitch Black Booster Box', '').length, 0);
check('diagnostics', E.parseSold(undatedHtml, 'Sealed Mega Evolution Pitch Black Booster Box', '').diag, { listings: 3, matched: 2, dated: 0 });

// Real page, Dec 2026 "su-item-card" markup: every listing read; Chinese "151C" boxes and other sets left out.
const jp = E.parseSold(page('ebay-151-japanese-box.html'), '151 Japanese Booster Box Sealed', '', { soldPage: true });
check('151 jp box: real page read', [jp.diag.listings, jp.length], [60, 43]);
check('151 jp box: no Chinese 151C or other sets', jp.some(s => /chinese|151c|paradox|obsidian|terastal|chilling/i.test(s.title)), false);
check('151 jp box: best offers marked', jp.filter(s => s.bestOffer).length > 5, true);
check('151 jp box: has a price', E.summarise(jp).count > 0, true);

// Japanese PSA 9 Vulpix #005: searched as Japanese; "PSA9", "#5" and "005/018" all match; another number, grade or English don't.
const vx = E.matcher('Vulpix 005 Japanese PSA 9', 'PSA 9');
check('vulpix: matches', ['PSA 9 Vulpix #005 Japanese Pokemon Card', 'Japanese Vulpix 005/018 PSA9 MINT', 'Vulpix #5 Japanese PSA 9'].map(vx), [true, true, true]);
check('vulpix: others left out', ['PSA 9 Vulpix 037/165 Japanese 151', 'PSA 9 Vulpix 005 English', 'PSA 10 Vulpix 005 Japanese'].map(vx), [false, false, false]);

// Delivery the buyer paid, read from each sold listing: "+AU $13.44 delivery", "Free delivery", none shown.
check('151 jp box: delivery read', jp.slice(0, 6).map(s => s.ship), [13.44, 9.99, 6.92, 7.61, 10.47, 0]);
check('shipping: wordings', ['+AU $6.92 delivery by Mon 21 Dec', '+$5.00 postage', '+US $12.50 shipping', 'Free postage', 'Local pickup', '+AU $1,020.00 delivery'].map(E.shipping), [6.92, 5, 12.5, 0, null, 1020]);

console.log(bad ? `${bad} failing` : 'all eBay checks pass');
process.exitCode = bad ? 1 : 0;
