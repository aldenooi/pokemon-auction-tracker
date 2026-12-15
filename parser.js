/* Reads a pasted Facebook auction post (with its comments) into a plain object.
   Works in the browser (window.AuctionParser) and in Node (module.exports). */
(function (root) {
  // Australian time zones by the label sellers write in posts.
  // dst: which daylight-saving rule applies, if any.
  const ZONES = {
    QLD: { label: 'QLD', std: 600, dst: null },
    AEST: { label: 'AEST', std: 600, dst: null },
    NSW: { label: 'NSW', std: 600, dst: 'south' },
    SYD: { label: 'NSW', std: 600, dst: 'south' },
    ACT: { label: 'ACT', std: 600, dst: 'south' },
    VIC: { label: 'VIC', std: 600, dst: 'south' },
    MEL: { label: 'VIC', std: 600, dst: 'south' },
    TAS: { label: 'TAS', std: 600, dst: 'south' },
    AEDT: { label: 'AEDT', std: 660, dst: null },
    SA: { label: 'SA', std: 570, dst: 'south' },
    ACST: { label: 'ACST', std: 570, dst: null },
    ACDT: { label: 'ACDT', std: 630, dst: null },
    NT: { label: 'NT', std: 570, dst: null },
    WA: { label: 'WA', std: 480, dst: null },
    PERTH: { label: 'WA', std: 480, dst: null },
    AWST: { label: 'WA', std: 480, dst: null },
    NZ: { label: 'NZ', std: 720, dst: 'nz' },
    NZT: { label: 'NZ', std: 720, dst: 'nz' },
  };

  function nthSunday(year, month, n) { // month 0-based
    const d = new Date(Date.UTC(year, month, 1));
    const first = (7 - d.getUTCDay()) % 7 + 1;
    return first + (n - 1) * 7;
  }
  function lastSunday(year, month) {
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const dow = new Date(Date.UTC(year, month, last)).getUTCDay();
    return last - dow;
  }
  // Offset in minutes east of UTC for a wall-clock date in a zone.
  function zoneOffset(zone, y, m, d) {
    if (!zone.dst) return zone.std;
    const key = m * 100 + d;
    let start, end;
    if (zone.dst === 'south') { // first Sun Oct → first Sun Apr
      start = 9 * 100 + nthSunday(y, 9, 1);
      end = 3 * 100 + nthSunday(y, 3, 1);
    } else { // NZ: last Sun Sep → first Sun Apr
      start = 8 * 100 + lastSunday(y, 8);
      end = 3 * 100 + nthSunday(y, 3, 1);
    }
    const inDst = key >= start || key < end;
    return zone.std + (inDst ? 60 : 0);
  }

  const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const num = s => parseFloat(String(s).replace(/,/g, ''));

  // States written out in full ("Queensland: 8:30 PM", "9:30 PM VICTORIA TIME") or as a capital city.
  const ZONE_WORDS = { QUEENSLAND: 'QLD', BRISBANE: 'QLD', 'NEW SOUTH WALES': 'NSW', SYDNEY: 'NSW', VICTORIA: 'VIC', MELBOURNE: 'VIC', MELB: 'VIC',
    TASMANIA: 'TAS', HOBART: 'TAS', 'SOUTH AUSTRALIA': 'SA', ADELAIDE: 'SA', 'WESTERN AUSTRALIA': 'WA', 'NORTHERN TERRITORY': 'NT', DARWIN: 'NT', CANBERRA: 'ACT' };
  function findZone(text) {
    const m = text.toUpperCase().match(/\b(QLD|AEST|AEDT|NSW|SYD|ACT|VIC|MEL|TAS|SA|ACST|ACDT|NT|WA|PERTH|AWST|NZT|NZ|QUEENSLAND|BRISBANE|NEW SOUTH WALES|SYDNEY|VICTORIA|MELBOURNE|MELB|TASMANIA|HOBART|SOUTH AUSTRALIA|ADELAIDE|WESTERN AUSTRALIA|NORTHERN TERRITORY|DARWIN|CANBERRA)\b/);
    return m ? ZONES[ZONE_WORDS[m[1]] || m[1]] : null;
  }

  function findTime(text) {
    // 9:00pm, 9pm, 9.30 pm, 21:00
    let m = text.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i);
    if (m) {
      let h = +m[1] % 12; if (/pm/i.test(m[3])) h += 12;
      return { h, min: m[2] ? +m[2] : 0 };
    }
    m = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (m) return +m[1] >= 1 && +m[1] <= 11 && m[1].length === 1 || (+m[1] >= 1 && +m[1] <= 11 && !/^0/.test(m[1])) ? { h: +m[1] + 12, min: +m[2], guessedPm: true } : { h: +m[1], min: +m[2] };
    m = text.match(/(?<![\/\d.])\b([01]\d|2[0-3])([0-5]\d)\s*(?:hrs?\b|h\b|(?=\s*(?:QLD|AEST|AEDT|NSW|VIC|SA|WA|NT|TAS|ACT)\b))/i);
    if (m) return { h: +m[1], min: +m[2] };
    return null;
  }

  // Every date written in the text, as {y, m, d}. Prices and grades like "$9.60" or "9.5" are skipped.
  function dateCandidates(text, now) {
    const out = [];
    const re = /(^|[^\d$.,])(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?(?![\d.,]*\d)/g;
    let m;
    while ((m = re.exec(text))) {
      const sep = text.slice(m.index).match(/\d([\/.-])/)[1];
      if (sep === '.' && !m[4]) continue; // "9.5" is a grade or price, not a date
      let y = m[4] ? +m[4] : now.getFullYear(); if (y < 100) y += 2000;
      const d = +m[2], mo = +m[3] - 1;
      if (mo >= 0 && mo < 12 && d >= 1 && d <= 31) out.push({ y, m: mo, d, explicitYear: !!m[4] });
    }
    const re2 = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?/gi;
    while ((m = re2.exec(text))) out.push({ y: m[3] ? +m[3] : now.getFullYear(), m: MONTHS.indexOf(m[2].toLowerCase().slice(0, 3)), d: +m[1], explicitYear: !!m[3] });
    const re3 = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/gi;
    while ((m = re3.exec(text))) out.push({ y: m[3] ? +m[3] : now.getFullYear(), m: MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)), d: +m[2], explicitYear: !!m[3] });
    return out;
  }
  // The date an auction ends: the first one written that falls between a week ago and two months ahead.
  // Day-only posts ("ends Wednesday", "ends 28th") resolve to the next such day.
  function findDate(text, now, loose) {
    const day = 86400e3;
    const near = c => { const t = Date.UTC(c.y, c.m, c.d); return t > now.getTime() - 7 * day && t < now.getTime() + 62 * day; };
    for (const c of dateCandidates(text, now)) {
      if (near(c)) return c;
      if (!c.explicitYear) { const n = { ...c, y: c.y + 1 }; if (near(n)) return n; } // "3/1" written in late December
    }
    if (!loose) return null; // weekday / "28th" only from the ends line ("Sun & Moon" is a set, not a day)
    const wd = text.match(/\b(sun|mon|tue|wed|thu|fri|sat)(?:day|s|nes|nesday|rs|rsday|urday|sday)?\b/i);
    if (wd) {
      const want = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(wd[1].toLowerCase());
      const t = new Date(now.getTime() + 10 * 3600e3); // Australian date, near enough to pick the day
      const ahead = (want - t.getUTCDay() + 7) % 7;
      const d = new Date(t.getTime() + ahead * day);
      return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
    }
    const th = text.match(/\b(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i);
    if (th) {
      const t = new Date(now.getTime() + 10 * 3600e3);
      let c = { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: +th[1] };
      if (Date.UTC(c.y, c.m, c.d) < Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())) c = { ...c, m: (c.m + 1) % 12, y: c.m === 11 ? c.y + 1 : c.y };
      return c;
    }
    return null;
  }

  // Ending time: prefer the "Auction ends" section, then any line mentioning "end".
  function parseEnd(postLines, now) {
    const text = postLines.join('\n');
    let block = '';
    let idx = postLines.findIndex(l => /auction\s*(ends?|ending|closes|closing|finish)/i.test(l));
    if (idx < 0) idx = postLines.findIndex(l => /\b(ends?|ending|closes|closing|finish(?:es|ing)?)\b/i.test(l));
    if (idx < 0) idx = postLines.findIndex(l => /^\s*[⏰🕒⏱⌛⏳]/u.test(l) && findTime(l));
    if (idx >= 0) block = postLines.slice(idx, idx + 4).join(' ');
    const zone = findZone(block) || findZone(text) || ZONES.QLD;
    const time = findTime(block) || findTime(text);
    let date = findDate(block, now, true) || findDate(text, now);
    if (!date && /tonight|today|same\s*day/i.test(text)) {
      const local = new Date(now.getTime() + zoneOffset(zone, now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) * 60000);
      date = { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
    }
    if (!date || !time) return { endsAt: null, zone: zone.label, assumedZone: !findZone(text), endFromSection: idx >= 0 };
    let off = zoneOffset(zone, date.y, date.m, date.d);
    let utc = Date.UTC(date.y, date.m, date.d, time.h, time.min) - off * 60000;
    let zoneUsed = zone, timeUsed = time, zonesDisagree = false;
    if (idx >= 0) {
      const pairs = [];
      const sect = postLines.slice(idx, idx + 14);
      sect.forEach((l, i) => {
        const z = findZone(l); if (!z) return;
        const t = findTime(l) || (!findZone(sect[i + 1] || '') && findTime(sect[i + 1] || '')); if (!t) return;
        const o = zoneOffset(z, date.y, date.m, date.d);
        pairs.push({ z, t, o, utc: Date.UTC(date.y, date.m, date.d, t.h, t.min) - o * 60000 });
      });
      if (pairs.length) {
        const count = u => pairs.filter(p => p.utc === u).length;
        const best = pairs.reduce((a, p) => (count(p.utc) > count(a.utc) ? p : a), pairs[0]);
        // Sellers often get one state wrong (usually WA after daylight saving starts); most of the lines agreeing wins, and only a split is flagged.
        zonesDisagree = pairs.some(p => p.utc !== best.utc && count(p.utc) >= count(best.utc));
        ({ z: zoneUsed, t: timeUsed, o: off, utc } = best);
      }
    }
    // Did the time and date come from the "ends" part of the post, or from somewhere else in it?
    const endFromSection = idx >= 0 && !!findTime(block) && (!!findDate(block, now, true) || /tonight|today|same\s*day/i.test(block));
    const dim = new Date(Date.UTC(date.y, date.m + 1, 0)).getUTCDate();
    const wd = (block.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i) || [])[1];
    const local = new Date(utc + off * 60000);
    const badDate = date.d > dim || (!!wd && /\d{1,2}[\/.-]\d{1,2}/.test(block) && ['sun','mon','tue','wed','thu','fri','sat'].indexOf(wd.toLowerCase().slice(0, 3)) !== local.getUTCDay());
    return { endsAt: new Date(utc).toISOString(), zone: zoneUsed.label, offsetMin: off, assumedZone: !findZone(text), endFromSection, zonesDisagree, guessedPm: !!timeUsed.guessedPm, badDate };
  }

  // A comment counts as a bid when it is basically just a dollar amount.
  // A comment counts as a bid when it is basically just a dollar amount, give or take a few
  // friendly words and emoji ("$520", "550 pls", "Bid 600 🔥", "1.2k").
  function bidAmount(comment) {
    const c = String(comment)
      .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}️‍]/gu, ' ')
      .replace(/^\s*(?:@\S+\s+)?(?:(?:(?:new\s+)?bid(?:ding)?|i'?ll\s+(?:go|bid)|go|offer)\s*[:\-]?\s*)?/i, '')
      .replace(/\s+/g, ' ').trim();
    const m = c.match(/^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k)?\s*\$?(?:\s*(?:aud|bid|please|pls|plz|thanks|thank you|ty|thx|for me|here))*\s*[!.]*$/i);
    if (!m) return null;
    let v = num(m[1] + (m[2] ? '.' + m[2] : ''));
    if (m[3]) v *= 1000;
    return v > 0 ? v : null;
  }

  function parseComments(lines) {
    const comments = [];
    for (let i = 1; i < lines.length - 1; i++) {
      if (lines[i] === '·') {
        comments.push({ name: lines[i - 1], text: lines[i + 1] });
      }
    }
    if (!comments.length) { // fallback: "Name: 500" or "Name - 500"
      for (const l of lines) {
        const m = l.match(/^(.{2,40}?)\s*[:\-–]\s*(.+)$/);
        if (m && bidAmount(m[2]) != null) comments.push({ name: m[1], text: m[2] });
      }
    }
    return comments;
  }

  const NOISE = /\b(mint|condition|huge|same\s*day|auction|ends?|tonight|today|qld|nsw|vic|time|starting|start|bid|no\s*reserve|reserve|graded|slab|gem|pristine|beautiful|stunning|manic(?:\s+monday)?|mad\s+monday|monday\s+madness|madness|flash|banger|(?<!(?:secret|ultra|hyper|illustration|special|art|holo|double|shiny|amazing|radiant|manga)\s)rare|!+)\b/gi;
  const clean = s => s.replace(/[’‘]/g, "'").replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}️‍]/gu, ' ').replace(/\s+/g, ' ').trim();

  // Lines that are auction housekeeping rather than what's being sold.
  const BOILER = /auction|on request|can provide|happy to|\bends?\b|\bhours?\b|tonight|finish|anti\s*-?\s*snipe|beware|scam|enjoy|reserve|approved|admin|trusted|\bvip\b|member|condition|postage|\bpost\b|payment|paypal|pay\s*id|\bgns\b|g\s*&\s*s|increment|bidding|\brules?\b|minimum|\bmin\b|\bstep\b|\bbids?\b|^#|insurance|tracked|mailer|envelope|messaging|confidence|\blegend\b|read all|posting out|to pay|failing|failure|removal|\bqld\b|\bnsw\b|\bvic\b|\bwa\b|\bsa\b|\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}|\d\s*(am|pm)\b|see (more|less|pictures)|as shown|^\s*(standard|express|registered|regular|parcel|signature)\b|\bexpress\b.*\d|\bstandard\b.*\d|shipping|pick\s*-?\s*up|\bcollection only\b|\bcollect from\b|\$\s*\d|please see|see (the )?(photos?|pics?|pictures?|images?)|photos? (for|of)\b|pics? (for|of)\b|·|^\d+\s*(m|h|d|w|mins?|hrs?)$/i;
  // "Raw - pack fresh, NM", "Mint, centred, no whitening", "Sealed in original packaging": how it looks, not what it is.
  const CONDITION_LINE = /^(raw|nm|near\s*mint|mint|lp|mp|hp|dmg|damaged|light(ly)?\s*play(ed)?|played|pack\s*fresh|fresh|sealed|factory\s*sealed|pulled|centr?ed|centering|centred|perfect|no\s*whitening|minor|small|slight|ungraded|english|japanese|eng|jpn)\b/i;
  // A line of chat ("Great box to rip for a PSA 10 Moonbreon!", "Will close when I get home") rather than a name.
  const isSentence = t => (t.match(/\b(to|for|a|my|i|it|this|from|when|will|get|just|your|you|was|is|are|have|has)\b/gi) || []).length >= 2;
  const stripLeadIn = t => t.replace(/^\s*(?:\d{1,2}[.)]\s+|(?:i'?m\s+)?(?:selling|auctioning|listing)\s+(?:my|a|an|this|off)?\s*|up for (?:grabs|auction)\s*(?:is|:|-)?\s*(?:my|a|an|this|the)?\s*|for auction\s*[:\-]?\s*)/i, '');
  const SEPARATOR = /^[\s_\-.=*~•·]*$/;
  const PUBLISHER = /^(wizards of the coast|wotc|the pok[eé]mon company|pok[eé]mon tcg|pok[eé]mon)$/i;

  // Sellers usually put the item in its own block between separator lines; take the first block
  // that isn't housekeeping, up to the first line that lists contents ("20 X RAWS").
  function titleFromBlocks(postLines) {
    // "Delta Reign booster box no reserve auction", "1x Delta Reign Booster Box (Auction 1 out of 5)": the item
    // with the auction words around it taken off, so the line isn't skipped as boilerplate.
    const unlabel = t => {
      const u = t.replace(/\(?\s*auction\s*#?\d+\s*(?:out of|of|\/)\s*\d+\s*\)?/gi, ' ')
        .replace(/(?:\s*[-–|,]?\s*\b(?:no\s*reserve|nr|same\s*day|next\s*day|flash|auction|ends?\s+tonight)\b)+\s*$/i, '')
        .replace(/^\s*(?:\b(?:no\s*reserve|nr|same\s*day|next\s*day|flash|auction)\b\s*[-–:|,]?\s*)+/i, '').replace(/\s+/g, ' ').trim();
      // Only when an item is left, not just the auction's hype ("Mad Monday", "Flash Same Day Crazy").
      const left = u.replace(NOISE, ' ').replace(/\b(crazy|epic|massive|wild|wacky|hype|weekend|week|mon|tues?|wed|thurs?|fri|sat|sun)(day)?\b/gi, ' ').match(/[a-z]{3,}/gi) || [];
      return u !== t && left.length >= 2 && !BOILER.test(u) ? u : t;
    };
    const lines = postLines.map(l => ({ raw: l, text: unlabel(clean(l)) }));
    const picked = [];
    for (const l of lines) {
      // "Wednesday Auction Lot 5 - Prismatic ETB": drop the auction label and keep the item after it.
      const named = l.text.match(/^(?:.{0,30}?\b)?auction\b(?:\s*(?:lot|#|no\.?)\s*\d+)?\s*[-–:|]\s*(.{3,})$/i);
      if (!picked.length && named && !BOILER.test(named[1])) { picked.push(named[1]); continue; }
      if (SEPARATOR.test(l.text) || BOILER.test(l.text)) { if (picked.length) break; continue; }
      if (PUBLISHER.test(l.text)) continue;
      if (picked.length && /^\d+\s*x\b/i.test(l.text)) break;
      if (picked.length && (CONDITION_LINE.test(l.text) || isSentence(l.text))) break;
      if (cardNumber(l.text)) return stripLeadIn(l.text); // "Umbreon VMAX 215/203 Evolving Skies" names the card by itself
      picked.push(l.text);
      if (picked.length >= 4) break;
    }
    return stripLeadIn(picked.join(' '));
  }

  // "Pokémon – Reshiram", "Set: Legendary Treasures", "Card Number – RC22/RC25": a details list.
  function detailFields(postLines) {
    const out = {};
    for (const l of postLines) {
      const c = clean(l).replace(/^[^\wé]+/, '');
      const m = c.match(/^([a-zé][a-zé .]{0,18}?)\s*(?:[–—:]|\s-\s|-\s)\s*(\S.*)$/i);
      if (!m) continue;
      const k = m[1].toLowerCase().trim(), v = m[2].trim();
      if (/^(pok[eé]mon|card|card name|name|character|item|product)$/.test(k)) out.name = out.name || v;
      else if (/^(set|set name|expansion|series)$/.test(k)) out.set = out.set || v;
      else if (/^(card )?(number|no\.?|#)$/.test(k)) out.number = out.number || v;
    }
    return out;
  }
  const titleCase = t => t.toLowerCase().replace(/(^|[\s(\/-])(\S)/g, (m, a, b) => a + b.toUpperCase())
    .replace(/\b(etb|sar|sir|ir|ar|ex|gx|vmax|vstar|upc|tcg|psa|bgs|cgc|chr|tg|hr|ur|ssp|1st|rc|sv|swsh|xy|bw|sm)\b/gi, w => w.toUpperCase());

  const LOT_WORDS = /\b(bundle|lot|bulk|binder|mixed|job lot)\b/i;
  const SEALED = /\b(etb|elite trainer|booster|box|bundle|tin|collection|case|blister|pack|sealed|display)\b/i;
  function parseCard(postLines) {
    const text = postLines.join('\n');
    const f = detailFields(postLines);
    let g = text.match(/\b(PSA|BGS|CGC|TAG|ACE|SGC|BECKETT)\s*(\d{1,2}(?:\.\d)?)\b/i);
    // Only a slab is graded: sealed product (a box, ETB, booster…) that mentions "PSA 10" isn't, unless the post says slab or graded.
    if (g && !/\b(slab|slabbed|graded)\b/i.test(text)) {
      const gline = postLines.find(l => l.includes(g[0])) || '';
      const hoping = /candidates?|chance|potential|hunt|pull|\brip\b|worthy|for a\s+(PSA|BGS|CGC)/i.test(gline);
      const leads = clean(gline).toUpperCase().startsWith(g[0].toUpperCase());
      if (hoping || (!leads && !cardNumber(text) && (SEALED.test(gline) || SEALED.test(f.name || titleFromBlocks(postLines))))) g = null;
    }
    // A bundle or lot whose title doesn't carry the grade: a "PSA 9 …" further down is one of its notables.
    const firstLine = clean(postLines.find(l => clean(l) && !SEPARATOR.test(clean(l))) || '');
    if (g && LOT_WORDS.test(firstLine) && !firstLine.includes(g[0])) g = null;
    const grade = g ? `${g[1].toUpperCase()} ${g[2]}` : '';
    let source = '';
    if (g) {
      // Use just the stretch of the line around the grade, in case the post came through as one long line.
      const line = postLines.find(l => l.includes(g[0])) || '';
      const parts = line.split(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]|!{2,}|\s[-–|]\s/u);
      source = clean(parts.find(p => p.includes(g[0])) || line).replace(/^(?:.{0,30}?\b)?auction\b(?:\s*(?:lot|#|no\.?)\s*\d+)?\s*[-–:|]\s*/i, '');
    }
    else source = f.name || titleFromBlocks(postLines);
    if (g && !f.name) {
      const blockName = titleFromBlocks(postLines);
      const gl = clean(postLines.find(l => l.includes(g[0])) || '');
      if (blockName.length > source.length && blockName.includes(gl.replace(g[0], '').trim().slice(0, 12)) && clean(postLines.find(l => clean(l) && !SEPARATOR.test(clean(l)) && !BOILER.test(clean(l))) || '') !== gl) source = blockName;
      const rest = clean(source.replace(g[0], ' ')).replace(NOISE, ' ').replace(/\b(slab(bed)?|perfect|centr?ed|centering|centred|graded|raw|nm|condition)\b|[^\w\s]/gi, ' ').trim();
      const whole = clean((postLines.find(l => l.includes(g[0])) || '').replace(g[0], ' ')).replace(/^[\s\-–:|]+/, '');
      const wholeRest = whole.replace(NOISE, ' ').replace(/\b(slab(bed)?|perfect|centr?ed|centering|centred|graded|raw|nm|condition)\b|[^\w\s]/gi, ' ').trim();
      if (!rest && wholeRest.length > 3 && whole.length <= 200) source = whole;
      else if (!rest) source = titleFromBlocks(postLines.map(l => l.includes(g[0]) ? '' : l).filter(Boolean));
    }
    let name = source.replace(g ? g[0] : '', ' ').replace(/\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b/gi, ' ').replace(/#?\b[A-Z]{2,4}\d{2}-\d{3}\b/gi, ' ').replace(/(?:^|\s)#?(?:[A-Z]{1,4})?\d{1,3}\s*\/\s*(?:[A-Z]{1,4})?\d{1,3}(?=\s|$)/gi, ' ').replace(/\b(?:SVP|SWSH|SM|XY|BW)\d{2,3}\b/gi, ' ').replace(/[:–\-|]+/g, ' ').replace(NOISE, ' ').replace(/[^\w\s'.#/&é-]/g, ' ').replace(/\s+/g, ' ').trim();
    name = titleCase(name.replace(/(?:\s+(?:raw|nm|near mint|lp|mp|hp|ungraded|pack fresh|english|eng))+$/i, ''));
    const setName = f.set ? titleCase(clean(f.set).replace(/\s*[–—-]\s*/g, ' ')) : '';
    return { grade, cardName: name, setName, detailNumber: f.number ? cardNumber(f.number) || f.number.toUpperCase() : '' };
  }

  // Bidding rules: "Minimum $1 increments up to $50", "Minimum $5 increments after $50",
  // "Bids to be in full/whole dollar bids". Gives the step below and from the threshold.
  function bidRules(text) {
    const out = {};
    for (const line of text.split('\n')) {
      if (!/increment/i.test(line)) continue;
      const amounts = [...line.matchAll(/\$\s*(\d+(?:\.\d+)?)/g)].map(m => +m[1]);
      const bare = line.match(/^[^\w$]*(\d+(?:\.\d+)?)\s+min(?:imum)?\b/i);
      if (bare) amounts.unshift(+bare[1]);
      const step = /\bno min(imum)?\b/i.test(line) ? 1 : amounts[0];
      if (step == null) continue;
      const at = /\bno min(imum)?\b/i.test(line) ? amounts[0] : amounts[1];
      // A third tier ("$5 from $50 to $500", then "$10 over $500"): the second line is the step above the threshold.
      if (out.incLow != null && /\b(after|from|over|above|onwards?|beyond|once|reach(?:es|ed)?)\b/i.test(line)) { if (out.incHigh == null) out.incHigh = step; continue; }
      if (at != null && /\b(up ?to|until|below|under|before|to)\b/i.test(line)) {
        out.incLow = step; out.incAt = at;
        if (amounts.length >= 3 && /\b(then|after|over|above|from|onwards?|beyond)\b|,/i.test(line)) out.incHigh = amounts[2];
      }
      else if (at != null && /\b(after|from|over|above|onwards?|beyond|once|reach(?:es|ed)?)\b/i.test(line)) { out.incHigh = step; out.incAt = out.incAt ?? at; }
      else if (out.incLow == null) out.incLow = out.incHigh = step;
    }
    if (out.incLow == null && out.incHigh == null) return {};
    if (out.incLow == null) out.incLow = 1;
    if (out.incHigh == null) out.incHigh = out.incLow;
    out.wholeDollars = /\b(whole|full)[\s/]*(whole|full)?\s*dollar/i.test(text);
    return out;
  }

  // Anti-snipe rule: "+5 mins within the last 5 mins", "Any bid within the final 2 minutes extends
  // the auction by an additional 3 minutes". Gives the window and how much each late bid adds (default 5 and 5).
  function antiSnipeRule(text) {
    const i = text.search(/anti[\s-]*snipe/i);
    if (i < 0) return {};
    const near = text.slice(text.lastIndexOf('\n', i) + 1, i + 260).split('\n').slice(0, 3).join(' ');
    const M = '(\\d{1,2})\\s*(?:m\\b|mins?\\b|minutes?\\b)';
    const add = near.match(new RegExp(`(?:\\+|add(?:s|ing)?(?: on)?(?: an?(?:dditional|nother)?)?|extend(?:s|ed)?(?: the auction)?(?: by)?(?: an? additional| another)?)\\s*${M}`, 'i'));
    const win = near.match(new RegExp(`(?:last|final|within(?: the)?(?: last| final)?)\\s*${M}`, 'i'));
    const any = near.match(new RegExp(M, 'i'));
    const addMins = add ? +add[1] : win ? +win[1] : any ? +any[1] : 5;
    const windowMins = win ? +win[1] : addMins;
    return { antiSnipeMins: addMins > 0 && addMins <= 60 ? addMins : 5, antiSnipeWindow: windowMins > 0 && windowMins <= 60 ? windowMins : 5 };
  }

  // Postage: the cheapest price listed in the postage section, skipping insurance amounts.
  function parsePostage(postLines) {
    const start = postLines.findIndex(l => /postage|shipping|delivery|^[^\w$]*post\b(?!ed|ing)|\bpost\s*[:\-–]?\s*\$/i.test(l));
    if (start < 0) { // no postage heading: bare lines like "Standard 12.5" / "Express 17.5"
      const bare = postLines.map(l => clean(l).match(/^(?:standard|express|tracked|registered|parcel)\s*[:\-–]?\s*\$?\s*(\d{1,3}(?:\.\d{1,2})?)$/i)).filter(Boolean).map(m => num(m[1]));
      return bare.length ? Math.min(...bare) : null;
    }
    const prices = [];
    for (const l of postLines.slice(start, start + 8)) {
      if (l !== postLines[start] && /payment|paypal|pay\s*id|bidding|increment/i.test(l)) break;
      const base = l.replace(/\(?\+\s*\$\s*[\d.,]+[^)]*\)?/g, ' ');
      if (/\bfree\b/i.test(base) && /\b(regular|standard|post|postage|shipping)\b/i.test(base) && !/insur|signature/i.test(base)) { prices.push(0); continue; }
      if (/insur|STC|combined|optional|signature|extra cover/i.test(base) || !/\d/.test(base)) continue;
      const before = prices.length;
      for (const m of base.matchAll(/\$\s*(\d[\d,]*(?:\.\d{1,2})?)/g)) prices.push(num(m[1]));
      const bareP = prices.length === before && clean(base).match(/^(?:au\s*s?post\s*)?(?:standard|express|regular|tracked|tracking|registered|parcel)[a-z\s]{0,20}?[:\-–]?\s*(\d{1,3}(?:\.\d{1,2})?)$/i);
      if (bareP) prices.push(num(bareP[1]));
    }
    if (!prices.length && !/\+\s*\$|optional/i.test(postLines[start])) {
      const first = postLines[start].match(/\$\s*(\d[\d,]*(?:\.\d{2})?)/);
      if (first) prices.push(num(first[1]));
    }
    if (/free\s*(post|shipping)|(?:postage|post|shipping)\s*(?:is\s*)?(?:included|incl\.?)\b|incl(?:\.|uding|udes)?\s*(?:postage|shipping)/i.test(postLines.slice(start, start + 3).join(' ')) && !prices.length) return 0;
    return prices.length ? Math.min(...prices) : null;
  }

  function parseMoney(text, re) {
    const m = text.match(re);
    return m ? num(m[1]) : null;
  }

  // opts.postOnly: the text is just the post (comments are read separately), so a stray "·"
  // line is not where the comments start, and Facebook's "·" separators are dropped.
  function parse(raw, now = new Date(), opts = {}) {
    // Facebook "bold" and "italic" text is made of maths letters (𝟑𝟎𝐓𝐇 𝐒𝐀𝐑): NFKC turns them back into plain ones.
    let lines = String(raw || '').normalize('NFKC').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    if (opts.postOnly) lines = lines.filter(l => l !== '·');
    const firstDot = opts.postOnly ? -1 : lines.indexOf('·');
    const splitAt = firstDot > 0 ? firstDot - 1 : lines.length;
    const postLines = lines.slice(0, splitAt);
    const commentLines = lines.slice(splitAt);
    const postText = postLines.join('\n');

    const comments = parseComments(firstDot > 0 ? commentLines : lines.slice(Math.min(lines.length, postLines.length)));
    const bids = comments.map(c => ({ name: c.name, amount: bidAmount(c.text) })).filter(b => b.amount != null);
    const top = bids.reduce((a, b) => (!a || b.amount > a.amount ? b : a), null);

    let reserve = null, hasReserve = null;
    if (/no\s*reserve|no\s*res\b|nr\b|\$1\s*nr|\b(?:reserve|res)\s*[:=\-–]?\s*(?:none|nil|n\/a|no|\$?0(?![\d.,]))\b|\$\s*0\s*reserve/i.test(postText)) hasReserve = false;
    else {
      // "Reserve: $400", "res $100", or the amount first: "$150 reserve".
      const kilo = postText.match(/\$\s*(\d+(?:\.\d+)?)\s*k\s*reserve\b|\breserve\b[^\d\n$]{0,20}\$\s*(\d+(?:\.\d+)?)\s*k\b/i);
      const r = kilo ? Math.round(num(kilo[1] || kilo[2]) * 1000) : parseMoney(postText, /\b(?:reserve|res)\b[^\d\n$]{0,20}\$?\s*(\d[\d,]*)/i) ?? parseMoney(postText, /\$\s*(\d[\d,]*)\s*reserve\b/i);
      // Some group templates write the reserve as a money-bag line on its own: "$0💰" or "💰 $50".
      const bag = postText.match(/^\s*(?:💰\s*)?\$\s*(\d[\d,]*(?:\.\d+)?)\s*(?:💰)\s*$|^\s*💰\s*\$\s*(\d[\d,]*(?:\.\d+)?)\s*$/m);
      if (r != null) { reserve = r; hasReserve = true; }
      else if (bag) { reserve = Number((bag[1] || bag[2]).replace(/,/g, '')); hasReserve = reserve > 0; }
      else if (/reserve/i.test(postText)) hasReserve = true;
    }

    const card = parseCard(postLines);
    // A bundle or lot ("Sports Bundle", "Mixed binder") has no one card number, whatever "26/50" its notables list.
    const lot = !card.grade && LOT_WORDS.test(clean(postLines[0] || ''));
    card.cardNumber = card.detailNumber || (lot ? '' : cardNumber(postText));
    // "30/30" or "18/30 cards": how many of a set's cards the listing has, not one card's number.
    const sc = !card.grade && setCount(card.cardNumber || cardNumber(postText), postText);
    if (sc) { card.cardNumber = ''; card.setCount = sc; }
    delete card.detailNumber;
    // "Misty's Psyduck #193": the number is shown beside the name already, so it leaves the name.
    if (card.cardNumber && card.cardName) {
      const n = card.cardNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nm = card.cardName.replace(new RegExp(`\\s*#\\s*${n}\\b`, 'i'), '').trim();
      if (nm.length >= 3) card.cardName = nm;
    }
    const out = {
      title: clean(postLines[0] || ''),
      ...card,
      postage: parsePostage(postLines),
      startBid: parseMoney(postText, /(?:start(?:s|ing)?(?:\s*(?:bid|price|at|from))*|opening\s*bid|\bsb)\s*[:\-@]?\s*\$\s*(\d[\d,]*)/i),
      buyNow: parseMoney(postText, /(?:buy\s*(?:it\s*)?now|\bbin)\s*[:\-@]?\s*\$\s*(\d[\d,]*)/i),
      hasReserve, reserve,
      antiSnipe: /anti[\s-]*snipe/i.test(postText) && !/\bno\s+anti[\s-]*snipe/i.test(postText),
      ...(/\bno\s+anti[\s-]*snipe/i.test(postText) ? {} : antiSnipeRule(postText)),
      ...bidRules(postText),
      ...parseEnd(postLines, now),
      currentBid: top ? top.amount : null,
      topBidder: top ? top.name : null,
      bidCount: bids.length,
      bids,
      commentCount: comments.length,
    };
    out.warnings = warningsFor(out, postText, now);
    return out;
  }

  // Things worth a second look before trusting the numbers. The parser reads posts by rules, so a
  // template it hasn't seen can fool it; these flag the cases where a wrong read is most likely.
  function warningsFor(r, postText, now) {
    const w = [], add = (code, message) => w.push({ code, message });
    if (!r.endsAt) add('ends', 'No end time found in the post');
    else {
      if (r.assumedZone) add('zone', 'Time zone not stated, assumed QLD');
      if (r.zonesDisagree) add('zones-disagree', 'The end times listed for different states don\'t match each other');
      if (r.guessedPm) add('ampm', 'End time has no am/pm, assumed evening');
      if (r.badDate) add('bad-date', 'End date doesn\'t exist or doesn\'t match its weekday');
      if (!r.endFromSection) add('end-guess', 'End time pieced together from outside the "ends" line');
      const t = Date.parse(r.endsAt);
      if (t < now.getTime() - 86400e3) add('end-past', 'End time is in the past');
      else if (t > now.getTime() + 45 * 86400e3) add('end-far', 'End time is more than 45 days away');
    }
    if (!r.cardName) add('card', 'No card name found');
    if (r.hasReserve == null && r.startBid == null && /^\s*\$\s*\d[\d,]*\s*$/m.test(postText.split(/\n.*(?:postage|shipping)/i)[0])) add('lone-price', 'A price is written on its own line: is it the reserve or the start?');
    if (r.hasReserve === true && r.reserve == null) add('reserve-unknown', 'Post mentions a reserve but no amount');
    if (r.hasReserve === false && /reserve[^\n$]{0,20}\$\s*[1-9]/i.test(postText)) add('reserve', 'Post says both "no reserve" and a reserve amount');
    if (r.buyNow != null && ((r.startBid != null && r.startBid > r.buyNow) || (r.reserve != null && r.reserve > r.buyNow))) add('prices', 'Start or reserve is above the buy-now price');
    const amounts = (r.bids || []).map(b => b.amount).sort((x, y) => y - x);
    if (amounts.length >= 2 && amounts[0] > 5 * amounts[1] && amounts[0] - amounts[1] > 50) add('bid-jump', `Top bid $${amounts[0]} is far above the next one ($${amounts[1]}), check it is a real bid`);
    return w;
  }

  // The number printed bottom right of a card: "RC22/RC25", "113/114", "TG05/TG30", "SV107", "#113".
  // A plain "28/10" is a date, so a number without letters needs a set size of 13 or more.
  const CARD_NO = /(?:^|[^\w$\/])((?:[A-Z]{1,4})?\d{1,3})\s*\/\s*((?:[A-Z]{1,4})?\d{1,3})(?![\w\/])/i;
  const GRADED = /\b(PSA|BGS|CGC|TAG|ACE|SGC)\s*\d/i;
  // Words right beside "18/30" that make it a count of cards: "18/30 cards", "lot of 18/30", "18/30 of the set".
  const COUNT_AFTER = /^\s*(cards?|singles|pcs|pieces|of\s+(the\s+)?(set|collection)|(set\s+)?(complete|collected)|in\s+(the\s+)?(lot|set|listing|bundle))\b/i;
  const COUNT_BEFORE = /\b(lot|bundle|binder|collection|includes?|including|got|have|has|contains?)\s*(of\s*)?$/i;
  // Returns { have, of } when the number is a count of a set's cards, else null. Plain numbers only (no "TG05/TG30").
  function setCount(no, text) {
    const m = String(no).match(/^(\d+)\/(\d+)$/);
    if (!m) return null;
    const have = +m[1], of = +m[2];
    if (have > of || have < 1) return null; // "117/84": a secret rare, a real card
    // "30/30" on a raw listing means all 30 cards; a graded slab can really be the last card of its set.
    if (have === of && !GRADED.test(text)) return { have, of };
    // "18/30" is only a count with count words beside it; otherwise it's card 18 of a 30-card set.
    const re = new RegExp(`(^|[^\\w/])0*${have}\\s*\\/\\s*0*${of}(?![\\w/])`, 'gi');
    for (const line of String(text).split('\n')) {
      let x; re.lastIndex = 0;
      while ((x = re.exec(line))) {
        if (COUNT_AFTER.test(line.slice(x.index + x[0].length)) || COUNT_BEFORE.test(line.slice(0, x.index + x[1].length))) return { have, of };
      }
    }
    return null;
  }
  function cardNumber(text) {
    for (const line of String(text || '').split('\n')) {
      if (/\b(ends?|ending|closing|finish|am|pm)\b|\$/i.test(line)) continue;
      const m = line.match(CARD_NO);
      if (m) {
        const lettered = /[a-z]/i.test(m[1] + m[2]);
        if (lettered || (+m[2] >= 13 && +m[1] <= 999)) return (m[1] + '/' + m[2]).toUpperCase();
      }
      const op = line.match(/\b([A-Z]{2,4}\d{2}-\d{3})\b/i);
      if (op) return op[1].toUpperCase();
      const h = line.match(/\b((?:SVP|SWSH|SV|SM|XY|BW|TG|GG|RC)\d{2,3})\b/i) || line.match(/(?<!(?:auction|lot|no\.?|post|listing|pack|box|part|bundle|case)\s*)#\s*((?:[A-Z]{1,4})?\d{1,3})\b/i);
      if (h) return h[1].toUpperCase();
    }
    return '';
  }

  const api = { parse, bidAmount, zoneOffset, ZONES, cardNumber };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AuctionParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
