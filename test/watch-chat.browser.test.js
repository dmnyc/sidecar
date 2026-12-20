'use strict';

// A STREAM'S CHAT COMES WITH IT TO THE WATCH TAB. The real extension in Chrome, with the
// test relay over TLS standing in for the stream's chat relays: the tab, handed a live
// stream with a chat address, shows its messages under the video, leaves out a message from
// someone on the account's mute list, posts a message signed by the account to the relays,
// draws no Mute (the tab has no sheet for it) and no Zap for someone with no lightning
// address (test/watch-chat-zaps.browser.test.js has the zaps), and puts the chat away when
// Sidecar locks.
//
//     node --test test/watch-chat.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const CHAT_HOSTS = ['chat.test', 'relay.damus.io', 'relay.primal.net', 'relay.ditto.pub', 'nostr.wine', 'relay.snort.social'];

function cert() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-chat-cert-'));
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

test('a stream handed to the watch tab brings its chat: read, muted, sent, and put away on lock', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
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
    x.put({ kind: 1311, created_at: now - 120, tags: [['a', address]], content: 'Hello from the pier' }, 'bea');
    x.put({ kind: 1311, created_at: now - 60, tags: [['a', address]], content: 'Muted line from cal' }, 'cal');
    x.put({ kind: 10000, created_at: now - 3000, tags: [['p', x.cal]], content: '' }, 'me');

    await x.evaluate(`chrome.storage.session.set({ sidecar_watch_request: {
      id: 'chat-1', url: 'https://127.0.0.1:9/none.webm', kind: 'live', title: 'Morning at the harbor',
      chat: { address: ${JSON.stringify(address)}, relays: ['wss://chat.test'] }, at: Date.now() } })`);
    const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);

    const read = () => page.evaluate(`(() => {
      const pane = document.getElementById('stream-chat-panel');
      const log = pane && pane.querySelector('.stream-chat-log');
      return JSON.stringify({
        section: !document.getElementById('watch-chat').hidden,
        open: !!pane && !pane.hidden,
        text: log ? log.textContent : '',
        zap: document.querySelectorAll('#watch-chat .stream-chat-zap-action').length,
        mute: document.querySelectorAll('#watch-chat .stream-chat-mute').length,
        toggle: !!document.querySelector('#watch-chat-slot #stream-chat-toggle'),
      });
    })()`).then(JSON.parse);

    const shown = await until(async () => { const r = await read(); return /Hello from the pier/.test(r.text) && r; });
    assert.ok(shown, 'the stream’s chat never showed in the tab');
    assert.equal(shown.section, true);
    assert.equal(shown.open, true);
    assert.equal(shown.toggle, true, 'the chat’s button is not in the tab’s head');
    await sleep(800);
    const settled = await read();
    assert.doesNotMatch(settled.text, /Muted line from cal/, 'a muted person’s message showed');
    assert.equal(settled.zap, 0, 'the tab drew Zap for someone with no lightning address');
    assert.equal(settled.mute, 0, 'the tab drew Mute, which it cannot do');

    // Typed and sent from the tab: signed by the account, for this stream, on the relay.
    await page.evaluate(`(() => {
      const box = document.querySelector('#watch-chat .stream-chat-form [contenteditable="true"]');
      box.focus();
      document.execCommand('insertText', false, 'Sent from the tab');
      return true;
    })()`);
    await sleep(300);
    await page.evaluate(`document.querySelector('#watch-chat .stream-chat-form').requestSubmit()`);
    const sent = await until(() => x.relay.events.find((e) => e.kind === 1311 && e.content === 'Sent from the tab'));
    assert.ok(sent, 'the message never reached the relay');
    assert.equal(sent.pubkey, x.me);
    assert.ok(sent.tags.some((g) => g[0] === 'a' && g[1] === address), 'the message is not tied to the stream');
    assert.ok(await until(async () => /Sent from the tab/.test((await read()).text)), 'the sent message did not show in the chat');

    // Over the picture, it keeps to a column at the end edge and stops above the controls.
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1345, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const box = await page.evaluate(`(() => { const v = document.getElementById('watch-video').getBoundingClientRect(),
      c = document.getElementById('watch-chat').getBoundingClientRect();
      return JSON.stringify({ inside: c.left >= v.left - 1 && c.right <= v.right + 1 && c.top >= v.top - 1,
        share: c.width / v.width, above: v.bottom - c.bottom, endEdge: Math.abs(v.right - c.right) }); })()`).then(JSON.parse);
    assert.ok(box.inside, 'the chat is not over the picture: ' + JSON.stringify(box));
    assert.ok(box.share <= 0.34, 'the chat covers too much of the picture: ' + JSON.stringify(box));
    assert.ok(box.above >= 48, 'the chat covers the controls: ' + JSON.stringify(box));
    assert.ok(box.endEdge <= 1, 'the chat is not at the end edge: ' + JSON.stringify(box));

    // In a squarer window it lies across the foot of the picture instead, the video at full size.
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 850, height: 700, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const band = await page.evaluate(`(() => { const v = document.getElementById('watch-video').getBoundingClientRect(),
      c = document.getElementById('watch-chat').getBoundingClientRect();
      return JSON.stringify({ across: Math.abs(c.left - v.left) <= 1 && Math.abs(c.right - v.right) <= 1, foot: c.top > v.top + v.height * 0.4,
        above: v.bottom - c.bottom, videoH: v.height }); })()`).then(JSON.parse);
    assert.ok(band.across && band.foot, 'the chat is not a band across the foot of the picture: ' + JSON.stringify(band));
    assert.ok(band.above >= 48, 'the band covers the controls: ' + JSON.stringify(band));
    assert.ok(band.videoH >= 400, 'the video gave up its height to the band: ' + JSON.stringify(band));
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1345, height: 960, deviceScaleFactor: 1, mobile: false });

    // Hidden by the head's button, it stays hidden until the button brings it back.
    // It slides out, messages still drawn, and only then goes.
    const sliding = await page.evaluate(`new Promise((done) => { document.getElementById('stream-chat-toggle').click();
      setTimeout(() => { const c = document.getElementById('watch-chat');
        done(JSON.stringify({ shown: !c.hidden, out: c.classList.contains('is-out'), rows: c.querySelectorAll('.stream-chat-message').length,
          drawn: getComputedStyle(document.getElementById('stream-chat-panel')).display !== 'none' })); }, 100); })`).then(JSON.parse);
    assert.equal(sliding.shown && sliding.out && sliding.drawn && sliding.rows > 0, true, 'the chat did not slide out: ' + JSON.stringify(sliding));
    assert.equal((await read()).open, false);
    assert.equal(await until(() => page.evaluate(`document.getElementById('watch-chat').hidden`), 2000), true, 'the chat never went after sliding out');
    await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await sleep(500);
    assert.equal((await read()).open, false, 'the hidden chat came back by itself');
    await page.evaluate(`document.getElementById('stream-chat-toggle').click()`);
    assert.equal((await read()).open, true);

    // Locked, the chat goes; nothing is read or written while Sidecar is locked.
    await x.message({ type: 'SIDECAR_LOCK' });
    assert.ok(await until(async () => !(await read()).open, 8000), 'the chat stayed open after Sidecar locked');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});

// The panel's half: a live stream opened from its address, sent to a tab, sends its chat's
// address and relays with it, and its host, whose zaps the tab's chat shows.
test('Watch in a tab sends a live stream’s chat with it', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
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
    const live = x.put({ kind: 30311, created_at: now - 30, content: '', tags: [['d', 'harbor'], ['title', 'Morning at the harbor'], ['status', 'live'],
      ['streaming', 'https://127.0.0.1:9/live.m3u8'], ['starts', String(now - 600)], ['relays', 'wss://chat.test', 'ws://192.168.1.5:7777']] }, 'bea');
    
    await x.reload();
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
    await x.waitFor(`!document.getElementById('stream-watch-tab').hidden`, 20000);
    await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
    const stored = await x.waitFor(`chrome.storage.session.get('sidecar_watch_request').then((o) => o.sidecar_watch_request && JSON.stringify(o.sidecar_watch_request))`);
    const req = JSON.parse(stored);
    assert.equal(req.kind, 'live');
    // With the version it was playing, for the tab's head: its viewers (none reported here) and status.
    assert.deepEqual(req.chat, { address: `30311:${x.bea}:harbor`, relays: ['wss://chat.test'], host: x.bea, id: live.id, status: 'live', viewers: null }, 'the chat did not go with the stream, or kept a relay that is not wss');
  } finally {
    if (x) x.close();
  }
});
