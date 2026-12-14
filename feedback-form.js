/* Feedback page: sends the form to /api/feedback on bidmon.vercel.app (see api/feedback.js).
   ?type=bug|idea|other picks the type; the page you came from on this site is sent along so bugs are easier to find. */
(function () {
  const $ = id => document.getElementById(id);
  const form = $('fbForm'), msg = $('fbMessage'), send = $('fbSend'), err = $('fbErr'), count = $('fbCount');
  const MAX = 2000;
  const params = new URLSearchParams(location.search);
  const type = params.get('type');
  if (/^(bug|idea|other)$/.test(type || '')) form.querySelector(`input[name="kind"][value="${type}"]`).checked = true;

  // The page the person was on: ?from=/app.html, or the previous page if it was on this site.
  let from = params.get('from') || '';
  if (!from) try { const r = new URL(document.referrer); if (r.origin === location.origin) from = r.pathname; } catch {}
  if (!/^\/[\w\-./]*$/.test(from)) from = '';

  const hints = {
    bug: 'For a post read wrong, paste the post text, but take out other people\'s names first.',
    idea: 'What would you like the tracker to do, and how would it help you?',
    other: 'Questions, praise, anything at all.',
  };
  const kind = () => (form.querySelector('input[name="kind"]:checked') || {}).value || 'other';
  const updateHint = () => { $('fbHint').textContent = hints[kind()]; };
  form.querySelectorAll('input[name="kind"]').forEach(r => r.addEventListener('change', updateHint));
  updateHint();
  const updateCount = () => { const left = MAX - msg.value.length; count.textContent = left < 300 ? left + ' characters left' : ''; };
  msg.addEventListener('input', updateCount);

  const showErr = t => { err.textContent = t; err.hidden = !t; };
  form.addEventListener('submit', async e => {
    e.preventDefault();
    showErr('');
    if (msg.value.trim().length < 3) { showErr('Please write a little more before sending.'); msg.focus(); return; }
    if (!/^https?:$/.test(location.protocol)) { showErr('Feedback only works on the website, bidmon.vercel.app.'); return; }
    send.disabled = true; send.textContent = 'Sending…';
    try {
      const r = await fetch('/api/feedback', {
        method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ kind: kind(), message: msg.value, contact: $('fbContact').value, page: from, website: form.website.value }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        form.hidden = true;
        $('fbDone').hidden = false;
        $('fbDone').focus();
        return;
      }
      showErr(j.error || (r.status === 404 ? 'Feedback only works on the website, bidmon.vercel.app.' : 'Something went wrong (' + r.status + '). Please try again.'));
    } catch {
      showErr('Couldn\'t reach the server. Check your connection and try again.');
    }
    send.disabled = false; send.textContent = 'Send feedback';
  });
})();
