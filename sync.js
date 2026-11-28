/* Phone sync: the laptop's extension sends the auctions it tracks to a small online store, and the
   tracker on your phone reads them. Everything is locked (AES-GCM) with a secret that's only in the
   pairing link, after the "#", which browsers never send to any server. The store sees only a random
   id and scrambled bytes, so it can't read your auctions. Used by the extension's background worker
   (importScripts) and by the tracker page. */
(function (root) {
  const API = root.PAT_SYNC_API || 'https://pokemon-auction-tracker.vercel.app/api/sync';
  const enc = new TextEncoder(), dec = new TextDecoder();
  const toB64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
  const urlSafe = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sha = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));

  function newSecret() { return urlSafe(toB64(crypto.getRandomValues(new Uint8Array(24)))); }
  const validSecret = s => /^[A-Za-z0-9_-]{32}$/.test(String(s || ''));

  // The store's id and the lock's key both come from the secret, and neither gives away the other.
  async function keys(secret) {
    const id = urlSafe(toB64(await sha('pat-sync-id:' + secret))).slice(0, 32);
    const key = await crypto.subtle.importKey('raw', await sha('pat-sync-key:' + secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { id, key };
  }

  async function squeeze(bytes, mode) {
    const Stream = mode === 'gzip' ? root.CompressionStream : root.DecompressionStream;
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new Stream('gzip'))).arrayBuffer());
  }
  // Format: 1 byte (1 = gzipped, 0 = plain) + 12-byte IV + AES-GCM ciphertext, as base64.
  async function seal(key, value) {
    let body = enc.encode(JSON.stringify(value)), flag = 0;
    if (root.CompressionStream) { body = await squeeze(body, 'gzip'); flag = 1; }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, body));
    const out = new Uint8Array(13 + ct.length); out[0] = flag; out.set(iv, 1); out.set(ct, 13);
    return toB64(out);
  }
  async function open(key, sealed) {
    const all = fromB64(sealed);
    let body = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(1, 13) }, key, all.subarray(13)));
    if (all[0] === 1) body = await squeeze(body, 'gunzip');
    return JSON.parse(dec.decode(body));
  }

  async function call(op, id, body) {
    const res = await fetch(`${API}?op=${op}&id=${encodeURIComponent(id)}`, body == null ? { cache: 'no-store', credentials: 'omit' }
      : { method: 'POST', body, headers: { 'content-type': 'text/plain' }, credentials: 'omit' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'The sync service answered ' + res.status);
    return j;
  }
  // The laptop's latest list of auctions.
  async function putState(k, state) { return call('put', k.id, await seal(k.key, state)); }
  async function getState(k) { const j = await call('get', k.id); return j.data ? open(k.key, j.data) : null; }
  // Requests from the phone (track this post, stop tracking that one), picked up by the laptop.
  async function sendRequest(k, req) { return call('req', k.id, await seal(k.key, req)); }
  async function takeRequests(k) {
    const j = await call('take', k.id, '');
    const out = [];
    for (const s of j.items || []) { try { out.push(await open(k.key, s)); } catch { /* not ours */ } }
    return out;
  }
  async function forget(k) { return call('del', k.id, ''); }

  root.PatSync = { API, newSecret, validSecret, keys, seal, open, putState, getState, sendRequest, takeRequests, forget };
})(typeof self !== 'undefined' ? self : window);
