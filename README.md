# Pokémon Auction Tracker

A Chrome extension and web dashboard that tracks Pokémon card auctions run in Facebook groups and compares each live bid with what the same card recently sold for on eBay, so you can see at a glance which auctions are under market value.

**Live dashboard:** https://bidmon.vercel.app/ (copy on https://aldenooi.github.io/pokemon-auction-tracker/)

## The problem

Australian Pokémon collectors run thousands of auctions inside Facebook groups. Every post is free-form text full of emoji, time zones, reserve rules and anti-snipe clauses, and the bids live in the comments. Working out whether a bid is a good deal means reading the post, finding the exact card printing, and checking recent eBay sales by hand. This project automates all of that.

## Features

- **One-click tracking on Facebook.** A content script adds a **+ Track this auction** button to each auction post (or a right-click menu item).
- **Free-form post parser.** `parser.js` extracts the card name, set, card number, grade (PSA / CGC / BGS), reserve, postage, seller, end time in the post's own time zone (QLD, NSW, VIC, SA, WA…) and anti-snipe rule from messy, emoji-heavy text. Multi-card, tag-team and whole-lot posts are split and priced card by card.
- **Live bid tracking.** Takes the highest dollar comment as the current bid, ignores "F" follow comments and other posts' comments, and refreshes in the background more often as the auction nears its end. It also shows when you are the top bidder or have won.
- **Card identification from the photo.** Reads the printed name and card number off auction photos with in-browser OCR (Tesseract.js, WebAssembly), matches the photo against card pictures, and matches the result against the Pokémon TCG API with TCGdex as a fallback to find the exact printing.
- **Market price comparison.** Opens eBay AU sold listings and reads them through a content script, averaging the last 10 sales with the highest and lowest dropped. PriceCharting is available as a second price source, per card.
- **Deal dashboard.** Sort by best deal, ending soonest or recently added; an "Under market" view lists live auctions below their eBay average.
- **Themes.** Ten selectable looks (Classic, Midnight, Ember, Tide, Grove, Volt, Haunt, Frost, Pocket, Holo) plus Auto, on the website and in the extension. Ember is the default for new visitors (`DEFAULT` in `theme.js`). Palettes live in [`themes.css`](themes.css) as CSS custom properties; [`theme.js`](theme.js) applies the saved choice before the page paints and builds the picker.
- **Private by design.** No backend and no account. Everything is stored in the browser's extension storage, and any API keys you add stay there.

## Tech

- JavaScript (ES2020+), HTML and CSS with no framework and no build step
- Chrome Extension Manifest V3: service worker, content scripts, `chrome.storage`, alarms, context menus (no `tabs` permission, so it can't read your browsing history)
- Tesseract.js (WebAssembly OCR) for reading card photos in the browser
- Pokémon TCG API, TCGdex
- GitHub Pages hosts the dashboard; a small bridge script lets the page read the extension's saved auctions, so parser and UI updates go live on push
- Node.js regression tests over real-world sample posts

## Architecture

```
Facebook group ──content.js / fbjson.js──▶ background.js (service worker, storage, alarms)
                                                 │
eBay AU sold page ──ebay.js──────────────────────┤
PriceCharting ──pc-content.js────────────────────┤
                                                 ▼
             Dashboard (app.html + app.js + parser.js + photo-id.js)
             hosted on GitHub Pages, connected through site-bridge.js
```

| File | Role |
| --- | --- |
| `parser.js` | Turns a post and its comments into structured auction data |
| `app.js`, `app.html` | The tracker dashboard |
| `index.html`, `guide.html`, `contact.html`, `privacy.html`, `terms.html`, `site.css` | Website pages: home, how-to guide, contact, privacy, terms of use |
| `admin.html`, `admin.js`, `api/` | Owner-only stats page and the Vercel functions that count visits and downloads |
| `photo-id.js` | OCR and card-database lookup from auction photos |
| `extension/content.js`, `extension/fbjson.js` | Read Facebook posts, photos and comments |
| `extension/background.js` | Service worker: storage, background bid updates, eBay lookups |
| `extension/ebay.js` | Reads eBay sold listings and computes the trimmed average |
| `test/` | Sample posts with expected results |

## Install the extension

1. Clone the repo, or press **Code → Download ZIP** and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode** and click **Load unpacked**.
3. Choose the `extension` folder. Pin Pokémon Auction Tracker from the puzzle-piece menu.
4. Open a Facebook auction group and press **+ Track this auction** on any post. Click the extension icon to open the dashboard.

To update, pull the latest code, press the reload arrow on the extension in `chrome://extensions`, and refresh Facebook.

**Tracked auctions survive updates.** `extension/manifest.json` carries a fixed public `key`, so Chrome gives the extension the same ID (`chpoecjkndljhiapmimbfaedkjakdije`) whichever folder it is loaded from, and its storage carries over. Before this, each new folder was a new extension with empty storage. As a second safety net, [`backup.js`](backup.js) keeps a copy of the extension's auctions, settings and groups in the website's own browser storage; when the tracker opens with a fresh install that is missing auctions from that copy, it offers to restore them. The **Backup** button downloads or restores a JSON file.

**Removed and old auctions.** Removing an auction erases it, and auctions that ended more than a week ago (or, with no end time, whose last bid or add date is over a week old) are erased by the background worker. A small note of each (post number and post fingerprint) is kept in `gone` for 60 days so background checks or a duplicate copy can't bring it back; pressing **+ Track this auction** on the post again always works.

### Without the extension

Open `app.html` (or the live tracker) and paste a post with its comments. It is parsed the same way and saved in that browser.

## Running the public website

The dashboard is a static site with no build step. Anyone can use it without the extension by pasting posts; everything stays in their browser.

**Hosting on Vercel:** import this repo at vercel.com/new (Framework preset: Other, no build command, output directory `.`). `vercel.json` sets the headers and `.vercelignore` keeps the extension, tests and scripts out of the deployment. Every push to `main` redeploys. The site lives at `https://bidmon.vercel.app` (added under Project → Settings → Domains). The extension connects to it and to the GitHub Pages copy; if Vercel gives the project another address, add it to the `site-bridge.js` match in `extension/manifest.json`. GitHub Pages (Settings → Pages → `main`, root) keeps working too.

The site carries a donate button and contact links, set in [`site-config.js`](site-config.js). They stay hidden while their values are empty.

- **Contact email:** `contactEmail` and `contactSubjectPrefix` drive the contact page's email buttons; every subject starts with the prefix.
- **Donate button:** paste your Ko-fi (or Buy Me a Coffee / PayPal) `https://` link into `donateUrl`.
- **Visit and download counts.** Vercel Web Analytics (turn it on under the Vercel project's Analytics tab) plus the site's own anonymous counter: `middleware.js` counts each page view on the server as the page is served on bidmon.vercel.app (so ad blockers can't hide visitors; prefetches, bots and the owner's own browsers are skipped), and the guide's download links go through `api/download`, which counts and then redirects to the GitHub zip. Nothing personal is stored (unique visitors are a daily-salted HyperLogLog estimate). The extension sends no usage data, and tracked auctions and Facebook content never leave the browser. There are no ads.
- **Admin page:** `admin.html` (not linked anywhere, `noindex`) shows visitors, page views and downloads per day. Set up once in Vercel: connect **Upstash for Redis** under Storage, add an `ADMIN_PASSWORD` environment variable, and redeploy. Then open `/admin.html` and enter that password (at least 10 characters). Sign-in sets a signed, HttpOnly, Secure, SameSite=Strict session cookie for 7 days (changing the password signs everyone out); `api/stats` answers only with that cookie, and wrong passwords are limited to 5 per address per 15 minutes and 30 per hour overall.
- **Security headers:** `vercel.json` sends a Content Security Policy that only lets the site run its own scripts. If you add a new outside service (another price API), add its address to the matching part of that policy (`script-src`, `connect-src`, `frame-src`), or the browser will block it.
- [`privacy.html`](privacy.html) lists what stays in the browser and which outside services the browser talks to; [`terms.html`](terms.html) is the terms of use (no warranty, not financial advice, not affiliated, limitation of liability, donations).

## Development

```sh
node test/check-posts.js   # parse every sample post and check it against test/expected.json
./make-extension.sh        # copy the shared page files (and site-config.js, site.js, privacy.html) into extension/
```

`build-artifact.py` builds a single-file copy of the dashboard.
