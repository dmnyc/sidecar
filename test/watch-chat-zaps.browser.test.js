'use strict';

// ZAPS IN A STREAM'S CHAT, IN THE WATCH TAB AND HANDED TO THE PANEL. The real extension in
// Chrome, the test relay over TLS standing in for the stream's relays and the host's lightning
// address answered in the page:
//
//   - the tab reads the stream's zap receipts as the panel does, and shows each as a row in the
//     chat, with its sender among the top zappers;
//   - Zap is drawn only for someone it can reach: not on your own messages, not on someone
//     whose profile names no lightning address, and not before their profile is known;
//   - a zap row offers Zap back to the person who sent it;
//   - Zap in the tab writes a request for the panel, never a payment, and the panel opens its
//     own zap sheet for the message; locked, the request waits for the unlock, and one left
//     too long is dropped.
//
//     node --test test/watch-chat-zaps.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const CHAT_HOSTS = ['chat.test', 'relay.damus.io', 'relay.primal.net', 'relay.ditto.pub', 'nostr.wine', 'relay.snort.social'];

function cert() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-zap-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(d, 'k.pem'), '-out', path.join(d, 'c.pem'), '-days', '2', '-subj', '/CN=chat.test'], { stdio: 'ignore' });
  const out = { key: fs.readFileSync(path.join(d, 'k.pem')), cert: fs.readFileSync(path.join(d, 'c.pem')) };
  fs.rmSync(d, { recursive: true, force: true });
  return out;
}

async function until(fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const v = await fn();
    if (v) return v;
  }
  return fn();
}

// A BOLT11 invoice for 21 sats that commits to `description` by its hash, as a zap's must
// (the builder test/stream-zaps.test.js uses for the receipts the panel counts).
function invoice(description, hash) {
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const words = (hex) => { let bits = 0, value = 0; const out = []; for (const b of Buffer.from(hex, 'hex')) { value = (value << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out.push((value >>> bits) & 31); } } if (bits) out.push((value << (5 - bits)) & 31); return out; };
  const digest = crypto.createHash('sha256').update(description).digest('hex');
  const data = [...Array(7).fill(0), 1, 1, 20, ...words(hash), 23, 1, 20, ...words(digest), ...Array(104).fill(0)];
  const prefix = 'lnbc210n'; let chk = 1;
  const step = (v) => { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >>> i) & 1) chk ^= g; }); };
  for (const c of prefix) step(c.charCodeAt(0) >>> 5); step(0); for (const c of prefix) step(c.charCodeAt(0) & 31); for (const w of data) step(w); for (let i = 0; i < 6; i++) step(0); chk ^= 1;
  return prefix + '1' + [...data, ...Array.from({ length: 6 }, (_, i) => (chk >>> (5 * (5 - i))) & 31)].map((w) => alphabet[w]).join('');
}

// The tab, with the host's lightning address answered (dan stands in for the provider), and
// a stream with a chat handed to it.
async function openTab(x, address) {
  const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);
  await page.evaluate(`(() => {
    const real = window.fetch.bind(window);
    window.fetch = (url, init) => {
      const u = new URL(String(url));
      if (u.hostname !== 'zap.test') return real(url, init);
      return Promise.resolve(new Response(JSON.stringify({ tag: 'payRequest', callback: 'https://zap.test/cb', minSendable: 1000, maxSendable: 1e9,
        metadata: '[["text/plain","zap"]]', allowsNostr: true, nostrPubkey: ${JSON.stringify(x.dan)} }), { headers: { 'content-type': 'application/json' } }));
    };
    // What the tab asks the panel for, seen here whichever panel takes it.
    window.__asked = [];
    const set = chrome.storage.session.set.bind(chrome.storage.session);
    chrome.storage.session.set = (o) => { if (o.sidecar_zap_request) window.__asked.push(o.sidecar_zap_request); return set(o); };
    return true;
  })()`);
  await x.evaluate(`chrome.storage.session.set({ sidecar_watch_request: {
    id: 'zap-1', url: 'https://127.0.0.1:9/none.webm', kind: 'live', title: 'Morning at the harbor',
    chat: { address: ${JSON.stringify(address)}, relays: ['wss://chat.test'], host: ${JSON.stringify(x.bea)} }, at: Date.now() } })`);
  return page;
}

// The rows of the tab's chat: who, whether it is a zap, and whether it offers Zap.
const rows = (page) => page.evaluate(`JSON.stringify([...document.querySelectorAll('#watch-chat article.stream-chat-message')].map((r) => ({
  who: r.querySelector('.stream-chat-author').dataset.pubkey, zapRow: r.classList.contains('stream-chat-zap'),
  text: r.textContent, zap: !!r.querySelector('.stream-chat-zap-action'),
  label: r.querySelector('.stream-chat-zap-action') ? r.querySelector('.stream-chat-zap-action').getAttribute('aria-label') : null })))`).then(JSON.parse);

test('a stream’s zaps show in the watch tab’s chat, and Zap there is offered only to someone it can reach', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  try {
    x = await startExtension({
      settings: { liveVideoEnabled: true },
      relayOptions: { tls: cert() },
      chromeArgsFor: (relay) => ['--host-resolver-rules=' + CHAT_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${relay.port}`).join(', ')],
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const address = `30311:${x.bea}:harbor`;
    // bea hosts and has a lightning address; cal has one; dan's profile names none; you have one.
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Bea', lud16: 'bea@zap.test' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Cal', lud06: 'lnurl1calcal' }) }, 'cal');
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Dan' }) }, 'dan');
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Tester', lud16: 'me@zap.test' }) }, 'me');
    const calSaid = x.put({ kind: 1311, created_at: now - 240, tags: [['a', address]], content: 'Cal says hello' }, 'cal');
    x.put({ kind: 1311, created_at: now - 200, tags: [['a', address]], content: 'Dan says hello' }, 'dan');
    x.put({ kind: 1311, created_at: now - 160, tags: [['a', address]], content: 'I say hello' }, 'me');
    // A zap from cal to the stream: the request cal signed, and the provider's receipt for it.
    const request = x.sign({ kind: 9734, created_at: now - 120, content: 'Great show', tags: [['p', x.bea], ['a', address], ['relays', 'wss://chat.test']] }, 'cal');
    const description = JSON.stringify(request);
    x.put({ kind: 9735, created_at: now - 100, content: '', tags: [['p', x.bea], ['a', address], ['P', x.cal], ['description', description], ['bolt11', invoice(description, '12'.repeat(32))]] }, 'dan');

    await x.reload();
    const page = await openTab(x, address);
    const shown = await until(async () => { const r = await rows(page); return r.some((e) => e.zapRow) && r.find((e) => e.who === x.cal && !e.zapRow)?.zap && r; });
    assert.ok(shown, 'the zap row, or Zap on cal’s message, never showed: ' + JSON.stringify(await rows(page)));
    const zapRow = shown.find((e) => e.zapRow);
    assert.equal(zapRow.who, x.cal);
    assert.match(zapRow.text, /21/, 'the zap row does not say how much');
    assert.match(zapRow.text, /Great show/);
    assert.equal(zapRow.zap, true, 'a zap row does not offer to zap its sender back');
    const by = (who) => shown.find((e) => e.who === who && !e.zapRow);
    assert.equal(by(x.cal).zap, true, 'no Zap for someone with a lightning address');
    assert.equal(by(x.dan).zap, false, 'Zap drawn for someone whose profile names no lightning address');
    assert.equal(by(x.me).zap, false, 'Zap drawn on your own message');
    // The top zappers, with cal at the head.
    assert.equal(await page.evaluate(`[...document.querySelectorAll('#watch-chat .stream-top-zapper')].map((b) => b.dataset.pubkey).join()`), x.cal);

    // Zap on cal's message: a request for the panel, carrying the message, and nothing paid here.
    await page.evaluate(`document.getElementById('stream-chat-${calSaid.id}').querySelector('.stream-chat-zap-action').click()`);
    const asked = await until(() => page.evaluate(`window.__asked.length && JSON.stringify(window.__asked.at(-1))`).then((v) => v && JSON.parse(v)));
    assert.ok(asked, 'Zap in the tab asked the panel for nothing');
    assert.equal(asked.pubkey, x.cal);
    assert.equal(asked.event.id, calSaid.id);
    assert.equal(asked.event.sig, calSaid.sig, 'the message did not go whole, so the panel cannot check it');
    assert.ok(Date.now() - asked.at < 60000);

    // The panel opens its own zap sheet for it: a comment zap, to cal.
    await x.evaluate(`chrome.storage.session.set({ sidecar_zap_request: { ...${JSON.stringify(asked)}, windowId: null, at: Date.now() } })`);
    const sheet = await until(() => x.evaluate(`(() => { const m = document.getElementById('modal');
      return document.documentElement.classList.contains('modal-open') && m.classList.contains('stream-zap-modal') && JSON.stringify({ scope: m.dataset.zapScope, host: m.dataset.zapHost }); })()`), 15000);
    assert.ok(sheet, 'the panel never opened a zap sheet for the tab’s request');
    assert.deepEqual(JSON.parse(sheet), { scope: 'comment', host: x.cal });
    assert.equal(await x.evaluate(`chrome.storage.session.get('sidecar_zap_request').then((o) => !!o.sidecar_zap_request)`), false, 'the request was not taken');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});

test('a zap asked for in the tab waits for the panel’s unlock, and one left too long is dropped', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Cal', lud16: 'cal@zap.test' }) }, 'cal');
    const modal = () => x.evaluate(`(() => { const m = document.getElementById('modal');
      return document.documentElement.classList.contains('modal-open') && !m.classList.contains('is-closing') ? (m.dataset.zapHost || 'open') : ''; })()`);
    const stored = () => x.evaluate(`chrome.storage.session.get('sidecar_zap_request').then((o) => !!o.sidecar_zap_request)`);

    // Locked: the request is left where it is, and nothing opens.
    await x.message({ type: 'SIDECAR_LOCK' });
    await x.waitFor(`!document.getElementById('view-lock').classList.contains('hidden')`, 8000);
    await x.evaluate(`chrome.storage.session.set({ sidecar_zap_request: { id: 'w1', pubkey: ${JSON.stringify(x.cal)}, windowId: null, at: Date.now() } })`);
    await sleep(1500);
    assert.equal(await stored(), true, 'the request was dropped while locked');
    assert.equal(await modal(), '', 'a sheet opened over the lock screen');

    // Unlocked, it opens: a zap to cal, from the profile sheet as the panel's chat opens it.
    await x.evaluate(`(() => { document.getElementById('unlock-pin').value = ${JSON.stringify(_internals.PIN)};
      document.getElementById('unlock-pin').closest('form') ? document.getElementById('unlock-pin').closest('form').requestSubmit() : document.getElementById('unlock-btn').click(); return true; })()`);
    assert.equal(await until(modal, 15000), x.cal, 'the waiting request did not open after the unlock');
    assert.equal(await stored(), false);
    await x.evaluate(`document.querySelector('#modal .modal-x, #modal [data-close], #modal-close') ? document.querySelector('#modal .modal-x, #modal [data-close], #modal-close').click() : document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await until(async () => !(await modal()), 5000);

    // One asked for three minutes ago is not acted on, and is cleared away.
    await x.evaluate(`chrome.storage.session.set({ sidecar_zap_request: { id: 'w2', pubkey: ${JSON.stringify(x.cal)}, windowId: null, at: Date.now() - 180000 } })`);
    assert.equal(await until(async () => !(await stored()), 5000), true, 'a stale request was kept');
    assert.equal(await modal(), '', 'a stale request opened a sheet');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
