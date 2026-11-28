/* Theme picker shared by every page (website, tracker and the extension's dashboard).
   Loaded in <head>, after the stylesheets, so the saved theme is applied before the page paints.
   The choice is kept in localStorage under "pat-theme". With nothing saved the site uses DEFAULT (Ember);
   "auto" follows the device's light or dark setting. */
(function () {
  const KEY = 'pat-theme';
  const DEFAULT = 'ember';
  const THEMES = [
    { id: 'auto', name: 'Auto', note: 'Light or dark, following your device' },
    { id: 'light', name: 'Classic', note: 'Bright and clean' },
    { id: 'dark', name: 'Midnight', note: 'Easy on the eyes at night' },
    { id: 'ember', name: 'Ember', note: 'Warm reds and toasted orange (default)' },
    { id: 'tide', name: 'Tide', note: 'Deep-sea blues' },
    { id: 'grove', name: 'Grove', note: 'Fresh leafy greens' },
    { id: 'volt', name: 'Volt', note: 'Charcoal with a jolt of yellow' },
    { id: 'haunt', name: 'Haunt', note: 'Glowing midnight purple' },
    { id: 'frost', name: 'Frost', note: 'Icy blues and soft corners' },
    { id: 'pocket', name: 'Pocket', note: 'Retro handheld screen' },
    { id: 'holo', name: 'Holo', note: 'Shiny rainbow foil' },
  ];
  // Extra display fonts some themes use. Loaded only when needed.
  const FONTS = {
    pocket: 'Silkscreen:wght@400;700',
    frost: 'Fredoka:wght@500;600;700',
    holo: 'Space+Grotesk:wght@500;600;700',
  };
  const ids = THEMES.map(t => t.id);
  const root = document.documentElement;

  function read() {
    try { const v = localStorage.getItem(KEY); return ids.includes(v) ? v : DEFAULT; } catch (e) { return DEFAULT; }
  }
  function loadFont(id) {
    const fam = FONTS[id];
    if (!fam || document.querySelector('link[data-theme-font="' + id + '"]')) return;
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=' + fam + '&display=swap';
    l.dataset.themeFont = id;
    document.head.append(l);
  }
  function syncMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const c = getComputedStyle(root).getPropertyValue('--surface').trim();
    if (c) meta.content = c;
  }
  function apply(id, save) {
    if (!ids.includes(id)) id = DEFAULT;
    if (id === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', id);
    loadFont(id);
    if (save) { try { localStorage.setItem(KEY, id); } catch (e) {} }
    syncMeta();
    document.querySelectorAll('[data-theme-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === id)));
    document.querySelectorAll('[data-theme-current]').forEach(el => { el.textContent = THEMES.find(t => t.id === id).name; });
  }
  apply(read(), false);

  function chip(id) {
    const s = document.createElement('span');
    s.className = 'theme-chip';
    if (id !== 'auto') s.dataset.theme = id;
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<i></i><b></b>';
    return s;
  }

  function buildPicker(host, opts) {
    const wrap = document.createElement('div');
    wrap.className = 'theme-pick';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'theme-btn';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z"/></svg><span>Theme</span><span class="theme-now" data-theme-current></span>';
    const panel = document.createElement('div');
    panel.className = 'theme-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Choose a theme');
    panel.innerHTML = '<p class="theme-panel-title">Choose a look</p>';
    const list = document.createElement('div');
    list.className = 'theme-list';
    THEMES.forEach(t => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'theme-opt';
      b.dataset.themeChoice = t.id;
      b.title = t.note;
      b.append(chip(t.id));
      const n = document.createElement('span');
      n.textContent = t.name;
      b.append(n);
      list.append(b);
    });
    panel.append(list);
    wrap.append(btn, panel);
    if (opts && opts.before) host.insertBefore(wrap, opts.before); else host.append(wrap);

    function close(focus) {
      panel.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (focus) btn.focus();
    }
    function open() {
      panel.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      panel.style.left = ''; panel.style.right = '';
      const r = panel.getBoundingClientRect();
      if (r.left < 8) { panel.style.left = '0'; panel.style.right = 'auto'; }
      const cur = panel.querySelector('[aria-pressed="true"]');
      if (cur) cur.focus();
    }
    btn.addEventListener('click', () => (panel.hidden ? open() : close()));
    list.addEventListener('click', e => {
      const b = e.target.closest('[data-theme-choice]');
      if (b) apply(b.dataset.themeChoice, true);
    });
    document.addEventListener('click', e => { if (!wrap.contains(e.target)) close(); });
    wrap.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !panel.hidden) { e.preventDefault(); close(true); }
      if (/^Arrow(Up|Down|Left|Right)$/.test(e.key) && !panel.hidden) {
        const opts = [...list.children];
        const i = opts.indexOf(document.activeElement);
        if (i < 0) return;
        e.preventDefault();
        const step = /Up|Left/.test(e.key) ? -1 : 1;
        opts[(i + step + opts.length) % opts.length].focus();
      }
    });
  }

  function init() {
    const nav = document.querySelector('.nav');
    const appNav = document.querySelector('.app-nav');
    if (nav) buildPicker(nav, { before: nav.querySelector('[data-donate]') });
    else if (appNav) buildPicker(appNav);

    // Home page gallery: every tile previews its own theme; clicking one applies it.
    const gallery = document.querySelector('[data-theme-gallery]');
    if (gallery) {
      Object.keys(FONTS).forEach(loadFont);
      gallery.addEventListener('click', e => {
        const b = e.target.closest('[data-theme-choice]');
        if (b) apply(b.dataset.themeChoice, true);
      });
    }
    apply(read(), false);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // Keep other open tabs in step when the theme is changed in one of them.
  window.addEventListener('storage', e => { if (e.key === KEY) apply(read(), false); });
  // In Auto, the meta colour follows the device switching between light and dark.
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', syncMeta);
  }
})();
