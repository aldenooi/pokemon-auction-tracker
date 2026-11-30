/* Public-website extras: the donate button and ad slots, driven by site-config.js.
   They only appear on the website (http/https). Inside the Chrome extension's own dashboard page
   nothing loads, because extension pages can't run outside scripts and shouldn't show ads.
   Add ?ads=preview to the address to see where the ad slots sit before AdSense is set up. */
(function () {
  const cfg = window.PAT_SITE || {};
  const onWeb = /^https?:$/.test(location.protocol);
  const preview = /[?&]ads=preview\b/.test(location.search);

  // Vercel Web Analytics: counts visits and page views, no cookies. Only on the Vercel site,
  // since /_vercel/insights only exists there (not on GitHub Pages or inside the extension).
  if (onWeb && /\.vercel\.app$/.test(location.hostname)) {
    window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
    const va = document.createElement('script');
    va.defer = true;
    va.src = '/_vercel/insights/script.js';
    document.head.appendChild(va);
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

  if (!onWeb) return;
  const client = /^ca-pub-\d{10,20}$/.test(cfg.adsenseClient || '') ? cfg.adsenseClient : '';
  const slots = cfg.adSlots || {};
  const boxes = [...document.querySelectorAll('.ad-slot[data-slot]')];
  if (client) {
    const s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(client);
    document.head.append(s);
  }
  boxes.forEach(box => {
    const slot = String(slots[box.dataset.slot] || '').trim();
    if (client && /^\d+$/.test(slot)) {
      const ins = document.createElement('ins');
      ins.className = 'adsbygoogle';
      ins.style.display = 'block';
      ins.dataset.adClient = client;
      ins.dataset.adSlot = slot;
      ins.dataset.adFormat = 'auto';
      ins.dataset.fullWidthResponsive = 'true';
      box.append(ins);
      box.hidden = false;
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } else if (preview) {
      box.classList.add('ad-preview');
      box.textContent = `Ad slot "${box.dataset.slot}"`;
      box.hidden = false;
    }
  });
})();
