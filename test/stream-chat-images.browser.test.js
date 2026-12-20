'use strict';

// PICTURES AND LONG ADDRESSES IN THE PANEL'S STREAM CHAT, the other place the chat is drawn
// (test/watch-chat.browser.test.js has the watch tab). The real extension at the panel's
// width: a live stream opened from its address, its chat shown, and in it a picture from
// someone the account follows, shown at once and opened in the lightbox when tapped; one from
// a stranger, not fetched until Show image is tapped; and a web address too long for the
// column, kept to one line inside it.
//
//     node --test test/stream-chat-images.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const HOSTS = ['chat.test', 'img.test', 'relay.damus.io', 'relay.primal.net', 'relay.ditto.pub', 'nostr.wine', 'relay.snort.social'];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function cert() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(d, 'k.pem'), '-out', path.join(d, 'c.pem'), '-days', '2', '-subj', '/CN=chat.test'], { stdio: 'ignore' });
  const out = { key: fs.readFileSync(path.join(d, 'k.pem')), cert: fs.readFileSync(path.join(d, 'c.pem')) };
  fs.rmSync(d, { recursive: true, force: true });
  return out;
}
async function until(fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await fn(); if (v) return v; }
  return fn();
}

test('the panel’s stream chat shows a follow’s picture, holds a stranger’s, and keeps a long address to one line', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  const asked = [];
  try {
    x = await startExtension({
      settings: { liveVideoEnabled: true, notifWotFilter: false },
      relayOptions: { tls: cert(), http: (q, r) => {
        asked.push(q.url);
        if (q.url.startsWith('/pic/')) { r.writeHead(200, { 'content-type': 'image/png' }); r.end(PNG); } else { r.writeHead(404); r.end(); }
      } },
      chromeArgsFor: (relay) => ['--host-resolver-rules=' + HOSTS.map((h) => `MAP ${h} 127.0.0.1:${relay.port}`).join(', ')],
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const address = `30311:${x.bea}:harbor`;
    x.put({ kind: 30311, created_at: now - 30, content: '', tags: [['d', 'harbor'], ['title', 'Morning at the harbor'], ['status', 'live'],
      ['streaming', 'https://127.0.0.1:9/live.m3u8'], ['starts', String(now - 600)], ['relays', 'wss://chat.test']] }, 'bea');
    x.put({ kind: 3, created_at: now - 3000, tags: [['p', x.bea]], content: '' }, 'me');
    x.put({ kind: 1311, created_at: now - 180, tags: [['a', address]], content: 'Look https://img.test/pic/from-bea.png' }, 'bea');
    x.put({ kind: 1311, created_at: now - 120, tags: [['a', address]], content: 'https://img.test/pic/from-cal.png' }, 'cal');
    x.put({ kind: 1311, created_at: now - 60, tags: [['a', address]], content: 'Long https://' + 'a-very-long-name-'.repeat(8) + 'example.test/path' }, 'bea');
    await x.reload();
    await x.screenshot(path.join(os.tmpdir(), 'sidecar-panel-width.png')); // the panel at its real width, 360px
    await x.front();

    const naddr = await x.evaluate(`NostrTools.nip19.naddrEncode({ kind: 30311, pubkey: ${JSON.stringify(x.bea)}, identifier: 'harbor', relays: ['wss://chat.test'] })`);
    await x.evaluate(`(async () => {
      const q = (s) => document.querySelector(s);
      if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click();
      await new Promise((r) => setTimeout(r, 300));
      if (q('#stream-url-toggle').getAttribute('aria-expanded') !== 'true') q('#stream-url-toggle').click();
      q('#stream-url').value = ${JSON.stringify(naddr)};
      q('#stream-form').requestSubmit();
      return true;
    })()`);
    await x.waitFor(`!!document.getElementById('stream-chat-toggle') && !document.getElementById('stream-chat-toggle').hidden`, 20000);
    await x.evaluate(`(() => { const b = document.getElementById('stream-chat-toggle'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);

    const rowOf = (text) => `[...document.querySelectorAll('#stream-chat-panel .stream-chat-message')].find((r) => r.textContent.includes(${JSON.stringify(text)}) || r.innerHTML.includes(${JSON.stringify(text)}))`;
    assert.ok(await until(() => x.evaluate(`!!(${rowOf('from-cal.png')}) && !!(${rowOf('a-very-long-name')})`)), 'the chat’s messages never showed in the panel');

    assert.ok(await until(() => x.evaluate(`(() => { const img = (${rowOf('from-bea.png')})?.querySelector('.stream-chat-image img'); return !!img && img.complete && img.naturalWidth > 0; })()`)), 'a follow’s picture did not show');
    const cal = JSON.parse(await x.evaluate(`(() => { const r = ${rowOf('from-cal.png')}; return JSON.stringify({ img: !!r.querySelector('img:not(.stream-chat-avatar img):not(.stream-chat-author img)'), button: !!r.querySelector('.stream-chat-image-hidden') }); })()`));
    assert.deepEqual(cal, { img: false, button: true }, 'a stranger’s picture was not held behind Show image');
    assert.ok(!asked.some((u) => u.includes('from-cal')), 'a stranger’s picture was fetched before a tap');
    await x.evaluate(`(${rowOf('from-cal.png')}).querySelector('.stream-chat-image-hidden').click()`);
    assert.ok(await until(() => x.evaluate(`(() => { const img = (${rowOf('from-cal.png')})?.querySelector('.stream-chat-image img'); return !!img && img.complete && img.naturalWidth > 0; })()`)), 'Show image did not show it');

    // Tapped, a picture opens in the lightbox, not as its address in a tab; Escape puts it away.
    const box = JSON.parse(await x.evaluate(`new Promise((done) => { const b = (${rowOf('from-bea.png')}).querySelector('.stream-chat-image'); b.click();
      setTimeout(() => { const l = document.querySelector('.media-lightbox'); done(JSON.stringify({ tag: b.tagName, href: b.getAttribute('href'), open: !!l, src: l && l.querySelector('.media-lightbox-item').src })); }, 200); })`));
    assert.deepEqual(box, { tag: 'BUTTON', href: null, open: true, src: 'https://img.test/pic/from-bea.png' }, 'the picture did not open in the lightbox');
    await x.screenshot(path.join(os.tmpdir(), 'sidecar-panel-chat-lightbox.png'));
    await x.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    assert.equal(await x.evaluate(`!!document.querySelector('.media-lightbox')`), false, 'Escape did not close the lightbox');

    const fit = JSON.parse(await x.evaluate(`(() => { const log = document.querySelector('#stream-chat-panel .stream-chat-log').getBoundingClientRect();
      const a = (${rowOf('a-very-long-name')}).querySelector('.stream-chat-url'), b = a.getBoundingClientRect();
      const img = (${rowOf('from-bea.png')}).querySelector('.stream-chat-image').getBoundingClientRect();
      return JSON.stringify({ width: innerWidth, height: b.height, line: parseFloat(getComputedStyle(a).lineHeight) || 20, over: b.right - log.right, cut: a.scrollWidth > a.clientWidth, imgOver: img.right - log.right }); })()`));
    assert.ok(fit.width <= 360, 'not at the panel’s width: ' + JSON.stringify(fit));
    assert.ok(fit.height <= fit.line + 2 && fit.over <= 1 && fit.cut, 'a long address broke the panel’s column: ' + JSON.stringify(fit));
    assert.ok(fit.imgOver <= 1, 'a picture ran past the panel’s column: ' + JSON.stringify(fit));
    await x.screenshot(path.join(os.tmpdir(), 'sidecar-panel-chat-images.png'));
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
