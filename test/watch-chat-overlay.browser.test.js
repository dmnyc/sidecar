'use strict';

// THE WATCH TAB'S CHAT OVER THE PICTURE. The real extension in Chrome, with the test relay
// standing in for the stream's chat relays. Over the video, in both layouts (the band across
// the foot of a squarer window, the column at the edge of a wide one), a message reads as it
// does in the panel: the avatar, the name and the time, with what was said beneath. The wash
// behind the messages is dark where they sit, so text in the video does not run into them,
// and still fades to nothing at the top. The chat opens on its newest
// message even when the messages come from strangers, held back until the spam check answers,
// and stays on it when the window changes layout.
//
//     node --test test/watch-chat-overlay.browser.test.js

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

// What the overlay shows, read from the page: the layout, each row's parts, the scroll, and the wash.
const READ = `(() => {
  const chat = document.getElementById('watch-chat'), log = chat.querySelector('.stream-chat-log');
  const rows = [...chat.querySelectorAll('.stream-chat-message')];
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
  const last = rows.at(-1), lr = last.getBoundingClientRect(), vr = log.getBoundingClientRect();
  const wash = getComputedStyle(chat, '::before');
  const alphas = [...wash.backgroundImage.matchAll(/rgba[(]0, 0, 0, ([0-9.]+)[)]/g)].map((m) => Number(m[1]));
  return JSON.stringify({
    over: getComputedStyle(chat).position === 'absolute',
    rows: rows.length,
    avatars: rows.filter((r) => shown(r.querySelector('.stream-chat-avatar'))).length,
    times: rows.filter((r) => shown(r.querySelector('.stream-chat-time'))).length,
    bodyBelowName: rows.every((r) => r.querySelector('.stream-chat-body').getBoundingClientRect().top >= r.querySelector('.stream-chat-head').getBoundingClientRect().bottom - 1),
    overflows: log.scrollHeight > log.clientHeight + 2,
    atNewest: log.scrollHeight - log.scrollTop - log.clientHeight < 40 && lr.bottom <= vr.bottom + 1 && lr.top >= vr.top,
    darkest: Math.max(...alphas),
    fadesOut: alphas.at(-1) === 0,
    blurred: wash.backdropFilter !== 'none',
  });
})()`;

test('over the picture the watch tab’s chat reads as the panel’s, on a darker wash, and opens on the newest', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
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
    // Strangers to the account, so the spam check holds their messages back at first.
    const said = ['Hello from the pier', 'Is the sound coming through for everyone?', 'The slides are hard to read from here, can you zoom in a little',
      'gm', 'This roadmap looks ambitious, when does it ship?', 'Love the new layout', 'Thanks for streaming this'];
    said.forEach((content, i) => x.put({ kind: 1311, created_at: now - 300 + i * 30, tags: [['a', address]], content }, i % 2 ? 'cal' : 'bea'));

    await x.evaluate(`chrome.storage.session.set({ sidecar_watch_request: {
      id: 'overlay-1', url: 'https://127.0.0.1:9/none.webm', kind: 'live', title: 'Morning at the harbor',
      chat: { address: ${JSON.stringify(address)}, relays: ['wss://chat.test'] }, at: Date.now() } })`);
    const page = await x.openPage(`chrome-extension://${x.extId}/watch.html`);
    // The band: a squarer window, the chat across the foot of the picture, too short for all seven.
    await page.viewport({ width: 1000, height: 900, scale: 1 });
    assert.ok(await until(() => page.evaluate(`document.querySelectorAll('#watch-chat .stream-chat-message').length === ${said.length}`)), 'the messages never showed');
    await sleep(600);

    const band = JSON.parse(await page.evaluate(READ));
    assert.equal(band.over, true, 'the chat is not over the picture at this size: ' + JSON.stringify(band));
    assert.equal(band.avatars, said.length, 'rows over the picture have no avatar: ' + JSON.stringify(band));
    assert.equal(band.times, said.length, 'rows over the picture have no time: ' + JSON.stringify(band));
    assert.equal(band.bodyBelowName, true, 'a message is not beneath its name, as in the panel');
    assert.equal(band.overflows, true, 'the band held every message, so where it opens was not tested');
    assert.equal(band.atNewest, true, 'the chat opened away from its newest message: ' + JSON.stringify(band));
    assert.ok(band.darkest >= 0.85, 'the wash under the messages is too light for text in the picture: ' + JSON.stringify(band));
    assert.equal(band.fadesOut, true, 'the wash no longer fades to nothing');
    assert.equal(band.blurred, false, 'the wash blurs the picture, and the browser’s controls under it');

    // The column: a wide window, the chat at the edge.
    await page.viewport({ width: 1345, height: 960, scale: 1 });
    await sleep(600);
    const column = JSON.parse(await page.evaluate(READ));
    assert.equal(column.over, true);
    assert.equal(column.avatars, said.length, 'rows in the column have no avatar');
    assert.ok(column.darkest >= 0.85, 'the column’s wash is too light for text in the picture: ' + JSON.stringify(column));
    assert.equal(column.fadesOut, true, 'the column’s wash no longer fades to nothing');
    assert.equal(column.atNewest, true, 'the column is away from the newest message: ' + JSON.stringify(column));

    // Back to the band: the newest message stays in view through the change of layout.
    await page.viewport({ width: 1000, height: 900, scale: 1 });
    await sleep(600);
    const again = JSON.parse(await page.evaluate(READ));
    assert.equal(again.atNewest, true, 'a change of layout lost the newest message: ' + JSON.stringify(again));
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
