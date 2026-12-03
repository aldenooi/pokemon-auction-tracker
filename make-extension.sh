#!/bin/sh
# Copies the shared tracker page into the Chrome extension folder.
cd "$(dirname "$0")"
cp parser.js groups.js remind.js sync.js app.js bridge.js site-config.js site.js theme.js themes.css extension/
mkdir -p extension/vendor && cp vendor/qrcode.js extension/vendor/
cp app.html extension/dashboard.html
cp manifest.webmanifest extension/
mkdir -p extension/assets && cp assets/logo.svg assets/icon-16.png assets/icon-32.png assets/icon-48.png assets/icon-128.png extension/assets/
echo "extension/ is ready to load in chrome://extensions"
