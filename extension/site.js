/* Public-website extras: visit counting, the donate button and contact links, driven by site-config.js.
   Privacy: the only counting is Vercel Web Analytics and the site's own anonymous page-view counter
   (api/hit.js), both only on bidmon.vercel.app. Tracked auctions and settings never leave the browser.
   If you add anything else that sends data, update privacy.html first. */
(function () {
  const cfg = window.PAT_SITE || {};
  const onWeb = /^https?:$/.test(location.protocol);

  // Visit counting, only on the Vercel site (not GitHub Pages or inside the extension):
  // Vercel Web Analytics (no cookies), plus one anonymous ping to this site's own counter for the admin page.
  // Skipped on the site owner's browsers: signing in to the admin page sets bm_notrack=1 (see api/_auth.js).
  const owner = /(?:^|;\s*)bm_notrack=1(?:;|$)/.test(document.cookie || '');
  if (onWeb && !owner && location.hostname === 'bidmon.vercel.app' && !/\/admin(\.html)?$/.test(location.pathname)) {
    window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
    const va = document.createElement('script');
    va.defer = true;
    va.src = '/_vercel/insights/script.js';
    document.head.appendChild(va);
    try { navigator.sendBeacon('/api/hit?p=' + encodeURIComponent(location.pathname)); } catch {}
  }

  const donateUrl = /^https:\/\//.test(cfg.donateUrl || '') ? cfg.donateUrl : '';
  if (donateUrl) document.querySelectorAll('[data-donate]').forEach(a => {
    a.href = donateUrl;
    const label = a.querySelector('[data-donate-label]');
    if (label && cfg.donateLabel) label.textContent = cfg.donateLabel;
    a.hidden = false;
  });

  if (donateUrl) document.querySelectorAll('[data-donate-section]').forEach(el => { el.hidden = false; });

  // Contact email, written into the page by script rather than sitting in the HTML for scrapers.
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cfg.contactEmail || '') ? cfg.contactEmail : '';
  const prefix = cfg.contactSubjectPrefix || 'Pokémon Auction Tracker';
  if (email) {
    document.querySelectorAll('[data-contact-link]').forEach(a => {
      const subject = prefix + ': ' + (a.dataset.topic || '');
      a.href = 'mailto:' + email + '?subject=' + encodeURIComponent(subject);
    });
    document.querySelectorAll('[data-contact-text]').forEach(t => { t.textContent = email; });
    document.querySelectorAll('[data-contact-prefix]').forEach(t => { t.textContent = prefix; });
    document.querySelectorAll('[data-contact-email]').forEach(el => { el.hidden = false; });
  }

  // Inside the extension, links to the website's other pages point at the live site.
  if (!onWeb && cfg.siteUrl) document.querySelectorAll('a[data-site-link]').forEach(a => {
    a.href = new URL(a.getAttribute('href'), cfg.siteUrl).href;
    a.target = '_blank';
  });
})();
