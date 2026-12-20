'use strict';

// A LIVE AUDIO ROOM OPENS ON ITS OWN SITE. The real extension in Chrome: an app's talk room,
// announced as a live activity labeled "audiospace" with its web page as the streaming
// address, shows in Live as an audio room on that site, and a tap opens the page in a new tab
// instead of handing a web page to the video player.
//
//     node --test test/stream-audio-rooms.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('a live audio room is labeled as one and opens its page in a tab, not in the player', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    // The directory reads public relays, which the harness sends to its local indexer relay.
    const announce = (template) => x.indexer.events.push(x.sign(template, 'bea'));
    announce({ kind: 30311, created_at: now - 60, content: '', tags: [['d', 'pier'], ['title', 'Morning talk at the pier'],
      ['service', 'https://rooms.example/pier'], ['streaming', 'https://rooms.example/pier'], ['status', 'live'],
      ['L', 'com.example'], ['l', 'audiospace', 'com.example']] });
    await x.evaluate(`(async () => {
      const q = (s) => document.querySelector(s);
      if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click();
      return true;
    })()`);
    const row = await x.waitFor(`(() => {
      const b = [...document.querySelectorAll('#stream-directory .stream-result')].find((el) => /Morning talk at the pier/.test(el.textContent));
      return b && b.textContent;
    })()`, 20000);
    assert.match(row, /Audio room on rooms\.example/, 'the row does not say it is an audio room, or where it opens');

    await x.evaluate(`[...document.querySelectorAll('#stream-directory .stream-result')].find((el) => /Morning talk at the pier/.test(el.textContent)).click()`);
    const tabs = () => x.evaluate(`chrome.tabs.query({}).then((ts) => JSON.stringify(ts.map((t) => t.pendingUrl || t.url)))`).then(JSON.parse);
    let opened = null;
    for (const end = Date.now() + 10000; !opened && Date.now() < end; await sleep(200)) {
      opened = (await tabs()).find((u) => u === 'https://rooms.example/pier');
    }
    assert.ok(opened, 'the room’s page did not open in a tab');
    const player = await x.evaluate(`JSON.stringify({ src: document.getElementById('stream-video')?.getAttribute('src') || '', watch: !document.getElementById('stream-watch-tab').hidden })`).then(JSON.parse);
    assert.equal(player.src, '', 'the room’s web page went to the video player');
    assert.equal(player.watch, false, 'the player started for a room');
  } finally {
    if (x) x.close();
  }
});
