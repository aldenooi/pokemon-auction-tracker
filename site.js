/* Public-website extras: the donate button and ad slots, driven by site-config.js.
   They only appear on the website (http/https). Inside the Chrome extension's own dashboard page
   nothing loads, because extension pages can't run outside scripts and shouldn't show ads.
   Add ?ads=preview to the address to see where the ad slots sit before AdSense is set up. */
(function () {
  const cfg = window.PAT_SITE || {};
  const onWeb = /^https?:$/.test(location.protocol);
  const preview = /[?&]ads=preview\b/.test(location.search);

  const donateUrl = /^https:\/\//.test(cfg.donateUrl || '') ? cfg.donateUrl : '';
  if (donateUrl) document.querySelectorAll('[data-donate]').forEach(a => {
    a.href = donateUrl;
    const label = a.querySelector('[data-donate-label]');
    if (label && cfg.donateLabel) label.textContent = cfg.donateLabel;
    a.hidden = false;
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
