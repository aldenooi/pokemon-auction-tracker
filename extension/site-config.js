/* Settings for the public website: ads and the donate button.
   Everything here is public (it ships to every visitor), so only put IDs here, never passwords or keys.
   Leave a value empty and that part stays hidden, so the site works fine before the accounts exist. */
window.PAT_SITE = {
  // The website's address. The extension's built-in tracker page links back here for Home, Guide and Contact.
  siteUrl: 'https://aldenooi.github.io/pokemon-auction-tracker/',

  // Contact page email, and the text every email subject starts with.
  contactEmail: 'ooizhenzhe@gmail.com',
  contactSubjectPrefix: 'POKEMON AUCTION TRACKER TICKET INQUIRY',

  // Donate button. Paste the link to your page, e.g. 'https://ko-fi.com/yourname',
  // 'https://buymeacoffee.com/yourname' or 'https://www.paypal.com/donate/?hosted_button_id=XXXX'.
  donateUrl: 'https://ko-fi.com/aldenooi',
  donateLabel: 'Support this project',

  // Google AdSense. After AdSense approves the site, paste your publisher ID ('ca-pub-1234567890123456')
  // and the ad unit IDs (the data-ad-slot numbers) for the two places ads can show.
  adsenseClient: '',
  adSlots: {
    top: '',     // under the page header
    bottom: '',  // above the footer
  },
};
