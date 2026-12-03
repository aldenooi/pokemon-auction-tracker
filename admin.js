/* Admin page: asks /api/stats for the counters (needs the ADMIN_PASSWORD set in Vercel). */
(function () {
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n || 0).toLocaleString('en-AU');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let saved = ''; try { saved = sessionStorage.getItem('patAdmin') || ''; } catch {}
  async function load(pw) {
    $('msg').textContent = 'Loading…'; $('msg').className = 'muted';
    let r, j;
    try { r = await fetch('/api/stats?days=' + $('range').value, { headers: { authorization: 'Bearer ' + pw }, cache: 'no-store' }); j = await r.json(); }
    catch { $('msg').textContent = 'Couldn\'t reach the stats. This page only works on bidmon.vercel.app.'; $('msg').className = 'err'; return; }
    if (!r.ok) { $('msg').textContent = j.error || 'Error ' + r.status; $('msg').className = 'err'; if (r.status === 401) try { sessionStorage.removeItem('patAdmin'); } catch {} return; }
    try { sessionStorage.setItem('patAdmin', pw); } catch {}
    $('msg').textContent = '';
    show(j);
  }
  function show(j) {
    const days = j.days || [];
    const sum = k => days.reduce((a, d) => a + d[k], 0);
    $('sToday').textContent = fmt(days.length ? days[days.length - 1].visitors : 0);
    $('sVisitors').textContent = fmt(j.totals.visitorsInRange);
    $('sViews').textContent = fmt(sum('views'));
    $('sDl').textContent = fmt(sum('downloads'));
    $('sDlAll').textContent = fmt(j.totals.downloads);
    const max = Math.max(1, ...days.map(d => d.visitors + d.downloads));
    $('chart').innerHTML = days.map(d => `<div class="col" title="${esc(d.day)}: ${d.visitors} visitors, ${d.downloads} downloads"><div class="b" style="height:${(d.visitors / max) * 100}%"></div>${d.downloads ? `<div class="b dl" style="height:${(d.downloads / max) * 100}%"></div>` : ''}</div>`).join('');
    const pages = {};
    days.forEach(d => Object.entries(d.pages || {}).forEach(([p, n]) => { pages[p] = (pages[p] || 0) + n; }));
    const names = { '/index.html': 'Home', '/app.html': 'Tracker', '/guide.html': 'Guide', '/contact.html': 'Contact', '/privacy.html': 'Privacy', '/terms.html': 'Terms', '/404.html': 'Not found', other: 'Other' };
    const list = Object.entries(pages).sort((a, b) => b[1] - a[1]);
    $('pages').innerHTML = '<tr><th>Page</th><th>Views</th></tr>' + (list.length ? list.map(([p, n]) => `<tr><td>${esc(names[p] || p)}</td><td>${fmt(n)}</td></tr>`).join('') : '<tr><td colspan="2">No views yet</td></tr>');
    $('daily').innerHTML = '<tr><th>Day</th><th>Visitors</th><th>Page views</th><th>Downloads (new / update)</th></tr>' +
      days.slice().reverse().map(d => `<tr><td>${esc(d.day)}</td><td>${fmt(d.visitors)}</td><td>${fmt(d.views)}</td><td>${fmt(d.downloads)}${d.downloads ? ` (${fmt((d.downloadKinds || {}).new)} / ${fmt((d.downloadKinds || {}).update)})` : ''}</td></tr>`).join('');
    $('out').hidden = false;
  }
  $('login').addEventListener('submit', e => { e.preventDefault(); const pw = $('pw').value || saved; if (pw) load(pw); });
  $('range').addEventListener('change', () => { const pw = $('pw').value || saved; if (pw) load(pw); });
  if (saved) load(saved);
})();
