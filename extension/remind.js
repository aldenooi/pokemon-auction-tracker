/* Email reminders: on each tracked auction you can ask for an email a set time before it closes.
   The site's /api/remind schedules it (see api/remind.js); the reminder is saved on the auction as
   a.reminder = { id, email, minutes, fireAt, endsAt }. If anti-snipe moves the end time, the reminder is
   moved with it the next time the tracker is open. */
(function () {
  const onSite = /(^|\.)bidmon\.vercel\.app$/.test(location.hostname) || location.hostname === 'localhost';
  const API = window.PAT_REMIND_API || (onSite ? '/api/remind' : ((window.PAT_SITE && PAT_SITE.siteUrl) || 'https://bidmon.vercel.app/') + 'api/remind');
  const EMAIL_LS = 'pat.remindEmail';
  const CHOICES = [[5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [180, '3 hours'], [720, '12 hours'], [1440, '1 day']];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
  const savedEmail = () => { try { return localStorage.getItem(EMAIL_LS) || ''; } catch { return ''; } };
  const rememberEmail = e => { try { localStorage.setItem(EMAIL_LS, e); } catch {} };

  // What you've typed survives the cards being redrawn (they're redrawn on every update).
  const drafts = new Map(); // id → { email, choice, customN, customUnit }
  const status = new Map(); // id → { text, bad }
  const busy = new Set();
  const failedAt = new Map(); // id → when moving its reminder last failed (so it isn't retried on every redraw)

  function lead(min) {
    if (min % 1440 === 0) return min === 1440 ? '1 day' : `${min / 1440} days`;
    if (min % 60 === 0) return min === 60 ? '1 hour' : `${min / 60} hours`;
    if (min > 60) return `${Math.floor(min / 60)} h ${min % 60} min`;
    return min === 1 ? '1 minute' : `${min} minutes`;
  }
  const timeText = iso => { const t = new Date(iso); return t.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + t.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, '').toLowerCase(); };

  async function call(op, body) {
    const res = await fetch(API + '?op=' + op, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'text/plain' }, credentials: 'omit' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'The reminder service answered ' + res.status);
    return j;
  }
  const schedule = (a, email, minutes, endsAt) => call('set', { email, minutes, endsAt, title: a.cardName || a.title || '', postUrl: a.postUrl || '', tz });
  const cancel = id => call('cancel', { id });

  // The bell section on a card. endsAt is the auction's current end (anti-snipe included).
  function html(a, endsAt) {
    if (!endsAt) return '';
    const r = a.reminder, st = status.get(a.id);
    const note = st ? `<p class="hint remind-note${st.bad ? ' bad' : ''}" role="status">${esc(st.text)}</p>` : '';
    if (r && r.id) {
      const sent = Date.parse(r.fireAt) <= Date.now();
      return `<details class="remind"><summary>🔔 ${sent ? 'Reminder sent' : 'Reminder set'}: ${esc(lead(r.minutes))} before</summary>
        <p class="hint">${sent ? 'Emailed' : 'Emailing'} <strong>${esc(r.email)}</strong> ${sent ? 'at' : 'on'} ${esc(timeText(r.fireAt))}.${sent ? '' : ' If anti-snipe moves the end time, the reminder moves with it while the tracker is open.'}</p>
        ${sent ? '' : `<button type="button" data-act="remind-cancel"${busy.has(a.id) ? ' disabled' : ''}>Cancel reminder</button>`}${note}</details>`;
    }
    const d = drafts.get(a.id) || {};
    const email = d.email ?? savedEmail();
    const choice = d.choice ?? '60';
    return `<details class="remind"><summary>🔔 Email me before it ends</summary>
      <div class="fields remind-fields">
        <label style="grid-column:1/-1">Email<input type="email" data-remind="email" value="${esc(email)}" placeholder="you@example.com" autocomplete="email"></label>
        <label style="grid-column:1/-1">Remind me<select data-remind="choice">${CHOICES.map(([m, t]) => `<option value="${m}"${String(m) === choice ? ' selected' : ''}>${t} before</option>`).join('')}<option value="custom"${choice === 'custom' ? ' selected' : ''}>Custom…</option></select></label>
        <label class="remind-custom" style="grid-column:1/-1"${choice === 'custom' ? '' : ' hidden'}>How long before<span class="row" style="display:flex;gap:6px;align-items:center;margin-top:4px"><input data-remind="customN" inputmode="numeric" value="${esc(d.customN ?? '2')}" style="width:5em;flex:none;margin:0"><select data-remind="customUnit" style="flex:1;width:auto;margin:0">${[['1', 'minutes'], ['60', 'hours'], ['1440', 'days']].map(([v, t]) => `<option value="${v}"${(d.customUnit ?? '60') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></span></label>
      </div>
      <button type="button" class="primary" data-act="remind-set" style="margin-top:8px"${busy.has(a.id) ? ' disabled' : ''}>${busy.has(a.id) ? 'Setting…' : 'Set reminder'}</button>${note}
    </details>`;
  }

  function readForm(card, id) {
    const v = k => card.querySelector(`[data-remind="${k}"]`)?.value ?? '';
    const d = { email: v('email').trim(), choice: v('choice'), customN: v('customN'), customUnit: v('customUnit') };
    drafts.set(id, d);
    return d;
  }
  // Typing and picking: keep the draft, and show the custom box when "Custom…" is picked.
  function onInput(e, id) {
    const card = e.target.closest('.slab');
    if (!card || !e.target.dataset.remind) return false;
    const d = readForm(card, id);
    const box = card.querySelector('.remind-custom');
    if (box) box.hidden = d.choice !== 'custom';
    return true;
  }

  async function onClick(act, card, a, endsAt, save, redraw) {
    if (act !== 'remind-set' && act !== 'remind-cancel') return false;
    if (busy.has(a.id)) return true;
    const done = (text, bad) => { status.set(a.id, { text, bad }); busy.delete(a.id); redraw(); };
    if (act === 'remind-set') {
      const d = readForm(card, a.id);
      const minutes = d.choice === 'custom' ? Math.round(Number(d.customN) * Number(d.customUnit)) : Number(d.choice);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return done('Type the email address to send the reminder to.', true), true;
      if (!(minutes >= 1)) return done('Type how long before the end to send it.', true), true;
      if (Date.parse(endsAt) - minutes * 60e3 < Date.now() + 30e3) return done('That time has already passed. Pick a shorter time before the end.', true), true;
      busy.add(a.id); status.delete(a.id); redraw();
      try {
        const j = await schedule(a, d.email, minutes, endsAt);
        rememberEmail(d.email);
        drafts.delete(a.id);
        await save(a, { reminder: { id: j.id, email: d.email, minutes, fireAt: j.fireAt, endsAt, setAt: new Date().toISOString() } });
        done(`Done. We'll email ${d.email} ${lead(minutes)} before it ends.`);
      } catch (e) { done(e.message || 'Couldn\'t set the reminder.', true); }
    } else {
      busy.add(a.id); status.delete(a.id); redraw();
      try { await cancel(a.reminder.id); await save(a, { reminder: null }); done('Reminder cancelled.'); }
      catch (e) { done(e.message || 'Couldn\'t cancel the reminder.', true); }
    }
    return true;
  }

  // Anti-snipe moved the end: move the reminder too (cancel the old one, set a new one).
  function follow(list, endOf, save, redraw) {
    for (const a of list) {
      const r = a.reminder, end = endOf(a);
      if (!r || !r.id || !end || end === r.endsAt || busy.has(a.id)) continue;
      if (Date.parse(r.fireAt) <= Date.now()) continue; // already sent
      if (Date.now() - (failedAt.get(a.id) || 0) < 10 * 60e3) continue;
      const fireAt = Date.parse(end) - r.minutes * 60e3;
      if (fireAt < Date.now() + 30e3) continue; // too late to move; the old one still goes out
      busy.add(a.id);
      (async () => {
        try {
          const j = await schedule(a, r.email, r.minutes, end);
          await cancel(r.id).catch(() => {});
          await save(a, { reminder: { ...r, id: j.id, fireAt: j.fireAt, endsAt: end } });
        } catch { failedAt.set(a.id, Date.now()); /* try again in 10 minutes */ }
        busy.delete(a.id);
        if (redraw) redraw();
      })();
    }
  }

  window.PatRemind = { html, onClick, onInput, follow };
})();
