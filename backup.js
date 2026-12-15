/* Backup of what the extension saved (tracked auctions, your settings, watched groups).

   A copy is kept in this website's own storage in your browser. Chrome keeps an extension's storage
   per install, so removing the extension, or loading a new version from another folder, used to start
   with an empty tracker. This copy doesn't belong to any one install: when the tracker opens with an
   extension that is missing auctions the copy has, it offers to put them back. You can also download
   the backup as a file and restore it from that file (on another computer, for example). Nothing leaves
   your browser. */
(function () {
  const ext = window.patBridge || (window.chrome && chrome.runtime && chrome.runtime.id && chrome.storage ? chrome : null);
  if (!ext || !ext.storage || !ext.storage.local) return;
  const area = ext.storage.local;
  const $ = id => document.getElementById(id);
  const LS = 'pat.backup.v1';
  const FORMAT = 'bidmon-backup';
  const KEEP = k => k.startsWith('auction:') || k === 'settings' || k === 'groups' || k === 'savedIds' || k === 'gone';
  const isAuctionKey = k => k.startsWith('auction:');
  const live = a => a && typeof a === 'object' && !a.dismissed;
  const plain = v => v && typeof v === 'object' && !Array.isArray(v);

  const readCopy = () => { try { const b = JSON.parse(localStorage.getItem(LS) || 'null'); return b && plain(b.data) ? b : null; } catch { return null; } };
  const pick = all => {
    const out = {};
    for (const [k, v] of Object.entries(all || {})) {
      if (!KEEP(k) || (isAuctionKey(k) && !live(v))) continue;
      // Leave out the big page copies kept only for reading (the price read from them is kept).
      if (isAuctionKey(k)) { const { pcPage, debug, ...rest } = v; out[k] = rest; } else out[k] = v;
    }
    return out;
  };
  const auctionCount = data => Object.entries(data || {}).filter(([k, v]) => isAuctionKey(k) && live(v)).length;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const ago = iso => {
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  };
  // Each install gets its own random id, so the page can tell a new install (offer the backup) from
  // the same one where you removed auctions yourself (just update the backup).
  async function installId() {
    const { installId: id } = await area.get('installId');
    if (id) return id;
    const fresh = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
    await area.set({ installId: fresh });
    return fresh;
  }
  function makeBackup(all, id) {
    return { format: FORMAT, v: 1, savedAt: new Date().toISOString(), extension: (ext.runtime && ext.runtime.getManifest && ext.runtime.getManifest().version) || null, installId: id, data: pick(all) };
  }
  // Photos added by hand are stored as pictures; if the browser runs out of room, keep the rest without them.
  function writeCopy(b) {
    const put = x => { try { localStorage.setItem(LS, JSON.stringify(x)); return true; } catch { return false; } };
    if (put(b)) return true;
    const slim = { ...b, data: {} };
    for (const [k, v] of Object.entries(b.data)) slim.data[k] = isAuctionKey(k) && typeof v.image === 'string' && v.image.startsWith('data:') ? { ...v, image: null } : v;
    return put(slim);
  }

  let id = null, held = false, timer = null, lastNote = '';
  async function save() {
    if (held || !id) return;
    const all = await area.get(null);
    const b = makeBackup(all, id);
    lastNote = writeCopy(b) ? `Backed up in this browser ${ago(b.savedAt)}: ${plural(auctionCount(b.data), 'auction')}.` : 'This browser ran out of room for the backup. Download a backup file instead.';
    showNote();
  }
  const saveSoon = () => { clearTimeout(timer); timer = setTimeout(save, 2500); };
  function showNote() { if ($('backupNote')) $('backupNote').textContent = lastNote; }

  // Put saved auctions back. Auctions already in the extension stay as they are (they're newer);
  // settings and watched groups are only filled in when this install has none.
  async function restore(data) {
    const all = await area.get(null);
    const add = {};
    let n = 0;
    for (const [k, v] of Object.entries(data || {})) {
      if (!KEEP(k) || !plain(v)) continue;
      if (isAuctionKey(k)) {
        if (!live(v) || typeof v.id !== 'string' || k !== 'auction:' + v.id || all[k]) continue;
        add[k] = v; n++;
      } else if (k === 'gone' || k === 'savedIds') add[k] = { ...v, ...(all[k] || {}) };
      else if (!all[k]) add[k] = v;
    }
    if (Object.keys(add).length) await area.set(add);
    return n;
  }
  function toast(text) {
    const t = $('toast'); if (!t) return;
    t.textContent = text; t.hidden = false;
    setTimeout(() => { t.hidden = true; }, 6000);
  }

  function offer(copy, missing) {
    const box = $('restoreBox'); if (!box) return;
    $('restoreText').textContent = `This browser kept a backup of ${plural(missing, 'tracked auction')} from ${ago(copy.savedAt)} that ${missing === 1 ? "isn't" : "aren't"} in the extension. It looks like the extension was reinstalled or updated from a new folder.`;
    box.hidden = false;
    $('restoreYes').onclick = async () => {
      $('restoreYes').disabled = true;
      const n = await restore(copy.data);
      box.hidden = true; held = false; save();
      toast(`Restored ${plural(n, 'auction')}.`);
    };
    $('restoreNo').onclick = () => { box.hidden = true; held = false; save(); };
  }

  function download() {
    area.get(null).then(all => {
      const b = makeBackup(all, id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(b)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = `bidmon-backup-${b.savedAt.slice(0, 10)}.json`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });
  }
  function fromFile(file) {
    const r = new FileReader();
    r.onload = async () => {
      let b = null;
      try { b = JSON.parse(r.result); } catch {}
      if (!b || b.format !== FORMAT || !plain(b.data)) { toast("That file isn't a tracker backup."); return; }
      const n = await restore(b.data);
      toast(n ? `Restored ${plural(n, 'auction')} from the file.` : 'Everything in that file is already in the tracker.');
      save();
    };
    r.readAsText(file);
  }

  async function init() {
    id = await installId();
    const copy = readCopy();
    if (copy && copy.installId !== id) {
      const all = await area.get(null);
      const missing = Object.entries(copy.data).filter(([k, v]) => isAuctionKey(k) && live(v) && !all[k]).length;
      // Don't overwrite the backup until you've chosen: it may be the only copy of those auctions.
      if (missing) { held = true; offer(copy, missing); }
    }
    if (copy && !held) lastNote = `Backed up in this browser ${ago(copy.savedAt)}: ${plural(auctionCount(copy.data), 'auction')}.`;
    ext.storage.onChanged.addListener((_c, name) => { if (!name || name === 'local') saveSoon(); });
    if (!held) save();
    if ($('backupToggle')) {
      $('backupToggle').hidden = false;
      $('backupToggle').addEventListener('click', () => { $('backupBox').hidden = !$('backupBox').hidden; showNote(); });
      $('backupDownload').addEventListener('click', download);
      $('backupFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) fromFile(f); e.target.value = ''; });
      $('backupLoad').addEventListener('click', () => $('backupFile').click());
    }
  }
  init().catch(() => {});
})();
