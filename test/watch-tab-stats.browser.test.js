'use strict';

// WHAT THE PANEL STILL SAYS ONCE THE VIDEO HAS MOVED TO A TAB. The real extension in Chrome:
//
//   - the panel's broadcast icon glows while the watch tab plays, as it does for its own player,
//     and stops when the tab pauses or closes; a flag left by a tab that is gone lights nothing;
//   - the tab's head shows the stream's reported viewers, read from its 30311 event and kept up
//     to date as the host publishes new versions, and its zap total, read as the chat reads its
//     zaps; neither is drawn for something that is not a NIP-53 stream;
//   - the bolt in the tab's head hands the panel a zap for the host, and the panel opens the
//     stream's own zap sheet for it.
//
//     node --test test/watch-tab-stats.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const chromeOnly = { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') };
const CHAT_HOSTS = ['chat.test', 'relay.damus.io', 'relay.primal.net', 'relay.ditto.pub', 'nostr.wine', 'relay.snort.social'];

function cert(cn = 'chat.test') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-stats-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(d, 'k.pem'), '-out', path.join(d, 'c.pem'), '-days', '2', '-subj', '/CN=' + cn], { stdio: 'ignore' });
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

// A clip long enough to still be playing when the test is done with it, served over HTTPS.
function makeClip(dir) {
  const file = path.join(dir, 'clip.webm');
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '120',
    '-c:v', 'libvpx', '-b:v', '60k', file], { encoding: 'utf8' });
  return r.status === 0 && fs.existsSync(file) ? fs.readFileSync(file) : null;
}
function serve(clip) {
  const srv = https.createServer(cert('localhost'), (req, res) => {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const headers = { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
    if (range) {
      const start = Number(range[1]), end = range[2] ? Number(range[2]) : clip.length - 1;
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${clip.length}`, 'content-length': end - start + 1 });
      res.end(clip.subarray(start, end + 1));
    } else {
      res.writeHead(200, { ...headers, 'content-length': clip.length });
      res.end(clip);
    }
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv)));
}

// A BOLT11 invoice for 21 sats that commits to `description` (as in watch-chat-zaps.browser.test.js).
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

const playInPanel = (url, name) => `(async () => {
  const q = (s) => document.querySelector(s);
  if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click();
  await new Promise((r) => setTimeout(r, 300));
  if (q('#stream-url-toggle').getAttribute('aria-expanded') !== 'true') q('#stream-url-toggle').click();
  q('#stream-url').value = ${JSON.stringify(url)};
  q('#stream-url-name').value = ${JSON.stringify(name)};
  q('#stream-form').requestSubmit();
  return true;
})()`;

test('the panel’s broadcast icon glows while the watch tab plays, and stops when it pauses or closes', chromeOnly, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-glow-'));
  const clip = makeClip(dir);
  if (!clip) { fs.rmSync(dir, { recursive: true, force: true }); return t.skip('ffmpeg could not make a clip'); }
  const srv = await serve(clip);
  let x;
  try {
    try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    await x.reload();
    await x.front();
    const glowing = () => x.evaluate(`document.getElementById('stream-entry').classList.contains('is-streaming')`);

    // A flag left by a tab that no longer exists lights nothing, and is cleared.
    await x.evaluate(`chrome.storage.session.set({ sidecar_watch_playing: { playing: true, tabId: 987654321, kind: 'video', at: Date.now() } })`);
    await sleep(1500);
    assert.equal(await glowing(), false, 'a flag from a closed tab lit the icon');
    assert.equal(await until(() => x.evaluate(`chrome.storage.session.get('sidecar_watch_playing').then((o) => !o.sidecar_watch_playing)`), 5000), true, 'the stale flag was kept');

    await x.evaluate(playInPanel(`https://127.0.0.1:${srv.address().port}/clip.webm`, 'Garden cam'));
    await x.waitFor(`!document.getElementById('stream-watch-tab').hidden`);
    await x.waitFor(`document.getElementById('stream-entry').classList.contains('is-streaming')`, 15000);
    await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
    let tabs = [];
    for (let i = 0; i < 80 && !tabs.length; i++) { tabs = (await x.targets()).filter((g) => g.type === 'page' && g.url.endsWith('/watch.html')); if (!tabs.length) await sleep(100); }
    assert.equal(tabs.length, 1, 'no watch tab opened');
    const tab = await x.attachTarget(tabs[0].targetId);
    await tab.waitFor(`(() => { const v = document.getElementById('watch-video'); return !v.paused && v.currentTime > 0.5; })()`, 20000);
    // The panel has stopped its own player, and still glows for the tab's.
    assert.equal(await x.evaluate(`document.getElementById('stream-video').getAttribute('src')`), null, 'the panel kept playing');
    assert.equal(await until(glowing, 8000), true, 'the icon went dark while the tab plays');

    await tab.evaluate(`document.getElementById('watch-video').pause()`);
    assert.equal(await until(async () => !(await glowing()), 8000), true, 'the icon still glows with the tab paused');
    await tab.evaluate(`document.getElementById('watch-video').play().then(() => true, () => false)`);
    assert.equal(await until(glowing, 8000), true, 'the icon did not glow again when the tab played again');

    // Closed from its own X: dark, and nothing left behind.
    await tab.evaluate(`document.getElementById('watch-x').click()`);
    assert.equal(await until(async () => !(await glowing()), 8000), true, 'the icon still glows with the tab closed');
    assert.equal(await x.evaluate(`chrome.storage.session.get('sidecar_watch_playing').then((o) => !o.sidecar_watch_playing || !o.sidecar_watch_playing.playing)`), true);
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the watch tab’s head shows the stream’s viewers and zap total, and its bolt asks the panel to zap the host', chromeOnly, async (t) => {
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
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Bea', lud16: 'bea@zap.test' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: 'Cal', lud16: 'cal@zap.test' }) }, 'cal');
    const stream = (at, viewers, status = 'live') => ({ kind: 30311, created_at: at, content: '', tags: [['d', 'harbor'], ['title', 'Morning at the harbor'],
      ['streaming', 'https://127.0.0.1:9/none.m3u8'], ['status', status], ['current_participants', String(viewers)], ['relays', 'wss://chat.test']] });
    const first = x.put(stream(now - 300, 126), 'bea');

    await x.reload();
    const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);
    await page.evaluate(`(() => {
      const real = window.fetch.bind(window);
      window.fetch = (url, init) => {
        const u = new URL(String(url));
        if (u.hostname !== 'zap.test') return real(url, init);
        return Promise.resolve(new Response(JSON.stringify({ tag: 'payRequest', callback: 'https://zap.test/cb', minSendable: 1000, maxSendable: 1e9,
          metadata: '[["text/plain","zap"]]', allowsNostr: true, nostrPubkey: ${JSON.stringify(x.dan)} }), { headers: { 'content-type': 'application/json' } }));
      };
      window.__asked = [];
      const set = chrome.storage.session.set.bind(chrome.storage.session);
      chrome.storage.session.set = (o) => { if (o.sidecar_zap_request) window.__asked.push(o.sidecar_zap_request); return set(o); };
      return true;
    })()`);
    await x.evaluate(`chrome.storage.session.set({ sidecar_watch_request: {
      id: 'stats-1', url: 'https://127.0.0.1:9/none.m3u8', kind: 'live', title: 'Morning at the harbor',
      chat: { address: ${JSON.stringify(address)}, id: ${JSON.stringify(first.id)}, relays: ['wss://chat.test'], host: ${JSON.stringify(x.bea)} }, at: Date.now() } })`);

    const viewers = () => page.evaluate(`(() => { const v = document.getElementById('watch-viewers'); return v && !v.hidden ? v.textContent : ''; })()`);
    assert.equal(await until(viewers), '126', 'the tab did not show the stream’s reported viewers');
    assert.match(await page.evaluate(`document.getElementById('watch-viewers').getAttribute('aria-label')`), /126/);

    // The host publishes a new version: the count follows it.
    const second = x.push(stream(now - 10, 140), 'bea');
    assert.equal(await until(async () => (await viewers()) === '140' && '140'), '140', 'the count did not follow a newer version');

    // A zap arrives: the total shows beside the bolt.
    const total = () => page.evaluate(`(() => { const z = document.getElementById('watch-zap-total'); return z && !z.hidden ? z.textContent : ''; })()`);
    // Sent now: the tab's live subscription asks only for receipts from when it started.
    const sent = Math.floor(Date.now() / 1000);
    const request = x.sign({ kind: 9734, created_at: sent - 1, content: 'Great show', tags: [['p', x.bea], ['a', address], ['relays', 'wss://chat.test']] }, 'cal');
    const description = JSON.stringify(request);
    x.push({ kind: 9735, created_at: sent + 1, content: '', tags: [['p', x.bea], ['a', address], ['P', x.cal], ['description', description], ['bolt11', invoice(description, '34'.repeat(32))]] }, 'dan');
    assert.match(await until(async () => /21/.test(await total()) && total()), /21/, 'the zap total never showed: ' + await total());

    // The bolt asks the panel for a zap to the host, for this stream.
    await page.evaluate(`document.getElementById('watch-zap').click()`);
    const asked = await until(() => page.evaluate(`window.__asked.length && JSON.stringify(window.__asked.at(-1))`).then((v) => v && JSON.parse(v)));
    assert.ok(asked, 'the bolt asked the panel for nothing');
    assert.equal(asked.pubkey, x.bea);
    assert.equal(asked.event, undefined, 'a host zap carried a chat message');
    // The version the tab is showing, as the player's bolt names the one it is playing.
    assert.deepEqual(asked.stream, { address, id: second.id });

    // The panel opens the stream's own zap sheet, to the host.
    await x.evaluate(`chrome.storage.session.set({ sidecar_zap_request: { ...${JSON.stringify(asked)}, windowId: null, at: Date.now() } })`);
    const sheet = await until(() => x.evaluate(`(() => { const m = document.getElementById('modal');
      return document.documentElement.classList.contains('modal-open') && m.classList.contains('stream-zap-modal') && JSON.stringify({ scope: m.dataset.zapScope, host: m.dataset.zapHost }); })()`), 15000);
    assert.ok(sheet, 'the panel never opened a zap sheet for the host');
    assert.deepEqual(JSON.parse(sheet), { scope: 'stream', host: x.bea });

    // The stream ends: the count goes, as in the panel.
    x.push(stream(now, 140, 'ended'), 'bea');
    assert.equal(await until(async () => (await viewers()) === '' && 'gone'), 'gone', 'the count stayed for an ended stream');

    // Something that is not a NIP-53 stream has neither.
    await x.evaluate(`chrome.storage.session.set({ sidecar_watch_request: { id: 'stats-2', url: 'https://127.0.0.1:9/clip.webm', kind: 'video', title: 'Garden cam', chat: null, at: Date.now() } })`);
    await until(() => page.evaluate(`document.getElementById('watch-title').textContent === 'Garden cam'`), 8000);
    await sleep(500);
    assert.deepEqual(JSON.parse(await page.evaluate(`JSON.stringify({ viewers: document.getElementById('watch-viewers').hidden, zap: document.getElementById('watch-zap').hidden })`)),
      { viewers: true, zap: true });
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
