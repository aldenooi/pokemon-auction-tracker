/* Admin page: sign-in, then charts of visits and downloads from /api/stats.
   The session lives in an HttpOnly cookie set by /api/login; this script never sees or stores the password. */
(function () {
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n || 0).toLocaleString('en-AU');
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const dayDate = s => new Date(s + 'T00:00:00');
  const shortDay = s => dayDate(s).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  const longDay = s => dayDate(s).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
  const PAGE_NAMES = { '/index.html': 'Home', '/app.html': 'Tracker', '/guide.html': 'Guide', '/contact.html': 'Contact', '/privacy.html': 'Privacy', '/terms.html': 'Terms', '/feedback.html': 'Feedback', '/404.html': 'Not found', other: 'Other' };

  let range = 30;
  try { range = +localStorage.getItem('bmAdminRange') || 30; } catch {}
  if (![7, 30, 90].includes(range)) range = 30;
  let data = null;

  /* ---------- sign-in ---------- */
  function showLogin(msg) {
    $('dashView').hidden = true; $('signOut').hidden = true; $('loginView').hidden = false;
    $('loginErr').textContent = msg || '';
    $('pw').focus();
  }
  $('showPw').addEventListener('click', () => {
    const show = $('pw').type === 'password';
    $('pw').type = show ? 'text' : 'password';
    $('showPw').textContent = show ? 'Hide' : 'Show';
    $('showPw').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('signIn').disabled = true; $('signIn').textContent = 'Signing in…'; $('loginErr').textContent = '';
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('pw').value }), credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { $('pw').value = ''; await load(); }
      else { $('loginErr').textContent = j.error || 'Sign-in failed (' + r.status + ').'; $('pw').select(); }
    } catch { $('loginErr').textContent = 'Couldn\'t reach the server. This page only works on bidmon.vercel.app.'; }
    $('signIn').disabled = false; $('signIn').textContent = 'Sign in';
  });
  $('signOut').addEventListener('click', async () => {
    try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
    data = null; showLogin('Signed out.');
  });

  /* ---------- data ---------- */
  async function load() {
    document.body.classList.add('loading');
    let r, j;
    try { r = await fetch('/api/stats?days=' + range, { credentials: 'same-origin', cache: 'no-store' }); j = await r.json().catch(() => ({})); }
    catch { document.body.classList.remove('loading'); return data ? dashError('Couldn\'t reach the server. Try Refresh.') : showLogin('Couldn\'t reach the server. This page only works on bidmon.vercel.app.'); }
    document.body.classList.remove('loading');
    if (r.status === 401) return showLogin('');
    if (!r.ok) { $('loginView').hidden = true; $('dashView').hidden = false; $('signOut').hidden = false; return dashError(j.error || 'Error ' + r.status); }
    data = j;
    $('loginView').hidden = true; $('dashView').hidden = false; $('signOut').hidden = false; $('dashErr').hidden = true;
    render();
    loadFeedback();
  }

  /* ---------- feedback ---------- */
  const KIND_NAMES = { bug: 'Bug', idea: 'Idea', other: 'Other' };
  let feedback = [], showAll = false;
  async function loadFeedback() {
    try {
      const r = await fetch('/api/feedback', { credentials: 'same-origin', cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return fbMessage(j.error || 'Couldn\'t load feedback (' + r.status + ').');
      feedback = j.items || [];
      renderFeedback();
    } catch { fbMessage('Couldn\'t reach the server to load feedback.'); }
  }
  function fbMessage(t) { const l = $('fbList'); l.textContent = ''; const p = document.createElement('p'); p.className = 'note'; p.textContent = t; l.append(p); $('fbMore').hidden = true; }
  function renderFeedback() {
    const n = feedback.length;
    $('fbNote').textContent = n ? `${fmt(n)} ${n === 1 ? 'message' : 'messages'} · newest first` : 'From the feedback form, newest first';
    if (!n) return fbMessage('No feedback yet. Messages sent from the Feedback page show up here.');
    const l = $('fbList'); l.textContent = '';
    const shown = showAll ? feedback : feedback.slice(0, 5);
    shown.forEach(f => {
      const item = document.createElement('article'); item.className = 'fb-item';
      const meta = document.createElement('div'); meta.className = 'meta';
      const k = document.createElement('span'); k.className = 'kind ' + (KIND_NAMES[f.kind] ? f.kind : 'other'); k.textContent = KIND_NAMES[f.kind] || 'Other';
      const when = document.createElement('time'); when.dateTime = f.at;
      when.textContent = new Date(f.at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      meta.append(k, when);
      [f.page && ('from ' + (PAGE_NAMES[f.page] || f.page)), f.browser].filter(Boolean).forEach(t => { const s = document.createElement('span'); s.textContent = t; meta.append(s); });
      const done = document.createElement('button'); done.type = 'button'; done.className = 'btn small done'; done.textContent = 'Done';
      done.title = 'Delete this message';
      done.addEventListener('click', async () => {
        done.disabled = true; done.textContent = 'Deleting…';
        try {
          const r = await fetch('/api/feedback?id=' + encodeURIComponent(f.id), { method: 'DELETE', credentials: 'same-origin' });
          if (r.status === 401) return showLogin('');
          if (!r.ok) throw new Error();
          feedback = feedback.filter(x => x.id !== f.id);
          renderFeedback();
        } catch { done.disabled = false; done.textContent = 'Try again'; }
      });
      meta.append(done);
      const msg = document.createElement('p'); msg.className = 'msg'; msg.textContent = f.message;
      item.append(meta, msg);
      if (f.contact) { const who = document.createElement('div'); who.className = 'who'; who.textContent = 'Reply to: ' + f.contact; item.append(who); }
      l.append(item);
    });
    $('fbMore').hidden = n <= 5;
    $('fbMore').textContent = showAll ? 'Show fewer' : `Show all ${fmt(n)}`;
  }
  $('fbMore').addEventListener('click', () => { showAll = !showAll; renderFeedback(); });
  function dashError(msg) { $('dashErr').textContent = msg; $('dashErr').hidden = false; }

  document.querySelectorAll('.seg button').forEach(b => {
    b.setAttribute('aria-pressed', String(+b.dataset.range === range));
    b.addEventListener('click', () => {
      range = +b.dataset.range;
      try { localStorage.setItem('bmAdminRange', range); } catch {}
      document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      load();
    });
  });
  $('refresh').addEventListener('click', load);

  /* ---------- rendering ---------- */
  const sum = (rows, k) => rows.reduce((a, d) => a + (d[k] || 0), 0);
  function delta(el, now, before, label) {
    el.textContent = '';
    if (!before && !now) { el.textContent = 'No data yet ' + label; return; }
    if (!before) { el.textContent = 'New ' + label; return; }
    const pct = Math.round(((now - before) / before) * 100);
    const b = document.createElement('b');
    b.className = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
    b.textContent = (pct > 0 ? '▲ ' : pct < 0 ? '▼ ' : '') + Math.abs(pct) + '%';
    el.append(b, ' ' + label);
  }
  function render() {
    const { days, previous, totals } = data;
    const per = `vs previous ${range} days`;
    const today = days[days.length - 1] || {}, yesterday = days[days.length - 2] || previous[previous.length - 1] || {};
    $('tToday').textContent = fmt(today.visitors);
    delta($('dToday'), today.visitors || 0, yesterday.visitors || 0, 'vs yesterday');
    $('kVisitors').textContent = `Visitors · ${range} days`;
    $('tVisitors').textContent = fmt(totals.visitorsInRange);
    delta($('dVisitors'), totals.visitorsInRange, totals.visitorsPrevious, per);
    $('kViews').textContent = `Page views · ${range} days`;
    $('tViews').textContent = fmt(sum(days, 'views'));
    delta($('dViews'), sum(days, 'views'), sum(previous, 'views'), per);
    $('kDl').textContent = `Downloads · ${range} days`;
    $('tDl').textContent = fmt(sum(days, 'downloads'));
    delta($('dDl'), sum(days, 'downloads'), sum(previous, 'downloads'), per);
    $('sub').textContent = `bidmon.vercel.app · ${shortDay(days[0].day)} to ${shortDay(today.day)} · updated ${new Date().toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}`;

    lineChart($('cVisitors'), days, [
      { name: 'This period', values: days.map(d => d.visitors), color: 'var(--accent)', area: true },
      { name: 'Previous period', values: previous.map(d => d.visitors), color: 'var(--muted)', dashed: true, dayOf: i => previous[i] && previous[i].day },
    ], 240);
    lineChart($('cViews'), days, [{ name: 'Page views', values: days.map(d => d.views), color: 'var(--accent)', area: true }], 180);
    barChart($('cDl'), days, 180);

    const pages = {};
    days.forEach(d => Object.entries(d.pages || {}).forEach(([p, n]) => { pages[p] = (pages[p] || 0) + n; }));
    barList($('pages'), Object.entries(pages).sort((a, b) => b[1] - a[1]).map(([p, n]) => [PAGE_NAMES[p] || p, n]), 'No page views in this period yet.');
    const at = $('allTime'); at.textContent = '';
    [['Page views', totals.views], ['Extension downloads', totals.downloads]].forEach(([k, v]) => {
      const r = document.createElement('div'); r.className = 'kv';
      const a = document.createElement('span'); a.textContent = k;
      const b = document.createElement('b'); b.textContent = fmt(v);
      r.append(a, b); at.append(r);
    });

    const t = $('daily'); t.textContent = '';
    const head = t.insertRow();
    ['Day', 'Visitors', 'Page views', 'New installs', 'Updates'].forEach(h => { const th = document.createElement('th'); th.textContent = h; head.append(th); });
    days.slice().reverse().forEach(d => {
      const tr = t.insertRow();
      [longDay(d.day), fmt(d.visitors), fmt(d.views), fmt((d.downloadKinds || {}).new), fmt((d.downloadKinds || {}).update)].forEach(v => { tr.insertCell().textContent = v; });
    });
  }

  function barList(el, rows, empty) {
    el.textContent = '';
    if (!rows.length) { const p = document.createElement('p'); p.className = 'note'; p.textContent = empty; el.append(p); return; }
    const max = Math.max(1, ...rows.map(r => r[1]));
    rows.forEach(([name, n]) => {
      const r = document.createElement('div'); r.className = 'r';
      const a = document.createElement('span'); a.textContent = name;
      const t = document.createElement('div'); t.className = 't';
      const f = document.createElement('div'); f.className = 'f'; f.style.width = (n / max) * 100 + '%'; t.append(f);
      const v = document.createElement('span'); v.className = 'n'; v.textContent = fmt(n);
      r.append(a, t, v); el.append(r);
    });
  }

  // A tidy maximum and tick step for the y axis (1, 2 or 5 times a power of ten).
  function niceMax(max) {
    if (max <= 4) return { top: 4, step: 1 };
    const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= raw);
    return { top: Math.ceil(max / step) * step, step };
  }
  function frame(el, days, height, max) {
    el.textContent = '';
    const w = Math.max(280, el.clientWidth || 600), h = height;
    const m = { l: 36, r: 8, t: 10, b: 24 };
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, height: h, role: 'img' });
    const { top, step } = niceMax(max);
    const y = v => m.t + (h - m.t - m.b) * (1 - v / top);
    for (let v = 0; v <= top; v += step) {
      svg.append(svgEl('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: 'grid' }));
      const t = svgEl('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'axis' }); t.textContent = fmt(v); svg.append(t);
    }
    const n = days.length;
    const band = (w - m.l - m.r) / n;
    const x = i => m.l + band * (i + 0.5);
    const every = Math.max(1, Math.ceil(n / Math.floor((w - m.l) / 70)));
    days.forEach((d, i) => {
      if ((n - 1 - i) % every) return;
      const t = svgEl('text', { x: x(i), y: h - 6, 'text-anchor': 'middle', class: 'axis' }); t.textContent = shortDay(d.day); svg.append(t);
    });
    el.append(svg);
    const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; el.append(tip);
    return { svg, w, h, m, x, y, band, tip };
  }
  function tipRow(tip, color, value, label, dashed) {
    const row = document.createElement('div'); row.className = 'row';
    const k = document.createElement('span'); k.className = 'key'; k.style.color = color; if (dashed) k.style.borderTopStyle = 'dashed';
    const b = document.createElement('b'); b.textContent = value;
    row.append(k, b, ' ' + label); tip.append(row);
  }
  function placeTip(el, f, px, py) {
    f.tip.hidden = false;
    const scale = el.clientWidth / f.w;
    const half = f.tip.offsetWidth / 2;
    f.tip.style.left = Math.min(Math.max(px * scale, half), el.clientWidth - half) + 'px';
    f.tip.style.top = py * scale + 'px';
  }

  function lineChart(el, days, series, height) {
    const max = Math.max(1, ...series.flatMap(s => s.values));
    const f = frame(el, days, height, max);
    const base = f.y(0);
    // Previous period first, so this period draws on top.
    series.slice().reverse().forEach(s => {
      const pts = s.values.map((v, i) => [f.x(i), f.y(v)]);
      if (!pts.length) return;
      if (s.area) f.svg.append(svgEl('path', { d: `M${pts[0][0]},${base} L` + pts.map(p => p.join(',')).join(' L') + ` L${pts[pts.length - 1][0]},${base} Z`, fill: s.color, 'fill-opacity': 0.12, stroke: 'none' }));
      f.svg.append(svgEl('path', { d: 'M' + pts.map(p => p.join(',')).join(' L'), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'stroke-dasharray': s.dashed ? '5 4' : 'none' }));
    });
    const main = series[0];
    const last = main.values.length - 1;
    f.svg.append(svgEl('circle', { cx: f.x(last), cy: f.y(main.values[last]), r: 4, fill: main.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
    // Crosshair: snaps to the nearest day wherever the pointer is over the plot.
    const hair = svgEl('line', { y1: f.m.t, y2: base, stroke: 'var(--muted)', 'stroke-width': 1, visibility: 'hidden' });
    const dot = svgEl('circle', { r: 5, fill: main.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
    f.svg.append(hair, dot);
    const hit = svgEl('rect', { x: f.m.l, y: 0, width: f.w - f.m.l - f.m.r, height: f.h, fill: 'transparent', tabindex: 0, 'aria-label': 'Chart: move along it to read each day' });
    f.svg.append(hit);
    let focusI = last;
    const show = i => {
      i = Math.max(0, Math.min(days.length - 1, i)); focusI = i;
      hair.setAttribute('x1', f.x(i)); hair.setAttribute('x2', f.x(i)); hair.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', f.x(i)); dot.setAttribute('cy', f.y(main.values[i])); dot.setAttribute('visibility', 'visible');
      f.tip.textContent = '';
      const t = document.createElement('div'); t.textContent = longDay(days[i].day); t.style.opacity = '.75'; f.tip.append(t);
      series.forEach(s => {
        const extra = s.dayOf && s.dayOf(i) ? ` (${shortDay(s.dayOf(i))})` : '';
        tipRow(f.tip, s.dashed ? 'currentColor' : s.color, fmt(s.values[i]), s.name + extra, s.dashed);
      });
      placeTip(el, f, f.x(i), f.y(Math.max(...series.map(s => s.values[i] || 0))));
    };
    const hide = () => { hair.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); f.tip.hidden = true; };
    hit.addEventListener('pointermove', e => { const r = f.svg.getBoundingClientRect(); const px = (e.clientX - r.left) * (f.w / r.width); show(Math.round((px - f.m.l) / f.band - 0.5)); });
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('focus', () => show(focusI));
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') { show(focusI - 1); e.preventDefault(); } if (e.key === 'ArrowRight') { show(focusI + 1); e.preventDefault(); } });
  }

  function barChart(el, days, height) {
    const max = Math.max(1, ...days.map(d => d.downloads));
    const f = frame(el, days, height, max);
    const base = f.y(0);
    const bw = Math.max(2, Math.min(28, f.band - 2));
    days.forEach((d, i) => {
      const k = d.downloadKinds || {};
      const nw = k.new || 0, up = k.update || 0, other = Math.max(0, d.downloads - nw - up);
      const g = svgEl('g', {});
      const x0 = f.x(i) - bw / 2;
      // New installs on the bottom, updates stacked above with a 2px gap.
      let yTop = base;
      [[nw + other, 'var(--accent)'], [up, 'var(--muted)']].forEach(([v, c]) => {
        if (!v) return;
        const hgt = base - f.y(v);
        const gap = yTop === base ? 0 : 2;
        g.append(svgEl('rect', { x: x0, y: yTop - hgt, width: bw, height: Math.max(0, hgt - gap), rx: Math.min(3, bw / 2), fill: c }));
        yTop -= hgt;
      });
      const hit = svgEl('rect', { x: f.x(i) - f.band / 2, y: f.m.t, width: f.band, height: base - f.m.t, fill: 'transparent' });
      g.append(hit);
      hit.addEventListener('pointerenter', () => {
        g.style.opacity = '.8';
        f.tip.textContent = '';
        const t = document.createElement('div'); t.textContent = longDay(d.day); t.style.opacity = '.75'; f.tip.append(t);
        tipRow(f.tip, 'var(--accent)', fmt(nw + other), 'new installs');
        tipRow(f.tip, 'currentColor', fmt(up), 'updates');
        placeTip(el, f, f.x(i), f.y(d.downloads));
      });
      hit.addEventListener('pointerleave', () => { g.style.opacity = ''; f.tip.hidden = true; });
      f.svg.append(g);
    });
  }

  let rt;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => data && !$('dashView').hidden && render(), 150); });
  load();
})();
