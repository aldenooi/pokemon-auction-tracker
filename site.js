/* Public-website extras: the donate button and contact links, driven by site-config.js.
   Privacy: this file loads no analytics, ads or tracking scripts, and nothing on the site sends
   your data anywhere. Keep it that way (see privacy.html), or update the privacy page first. */
(function () {
  const cfg = window.PAT_SITE || {};
  const onWeb = /^https?:$/.test(location.protocol);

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
