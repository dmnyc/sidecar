'use strict';

// REPLY WITH SIDECAR OPENS THE PAGE OVERLAY IN EVERY BROWSER. Before mounting it, the worker
// checks the manifest lists reply-overlay.html as web-accessible. Firefox hands the manifest
// back with each resource as an absolute path ("/reply-overlay.html"), and an exact match on
// the bare name ruled the overlay out there: every Firefox reply went to the panel, or to the
// composer tab, instead. Runs in Chrome with npm test, and in Firefox with
//
//     SIDECAR_BROWSER=firefox node --test test/reply-overlay-mount.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const NT = globalThis.NostrTools;

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

test('Reply with Sidecar mounts the overlay over the page', opts, async (t) => {
  let x;
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Client Feed</title><body><p>Does anyone want sourdough this weekend?</p></body>');
  });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  try {
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });
    const pageUrl = `http://127.0.0.1:${srv.address().port}/`;
    const page = await x.openPage(pageUrl);
    await sleep(1500);
    await x.worker(`(async () => {
      // Chrome hides a page tab's address from the worker without the tabs permission, so there
      // the page is the active tab, the one just opened.
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)})) || tabs.find((t) => t.active);
      if (!tab) throw new Error("page tab not found");
      startReply({ menuItemId: 'sidecar-reply-link', linkUrl: ${JSON.stringify(pageUrl + 'notes/' + nevent)}, pageUrl: tab.url || ${JSON.stringify(pageUrl)} }, tab);
      return true;
    })()`);
    // The overlay's host is a closed shadow root on the page, and the page stops scrolling under it.
    let mounted = null;
    for (let i = 0; i < 60; i++) {
      mounted = JSON.parse(await page.evaluate(`JSON.stringify({ hosts: [...document.body.children].filter((e) => e.tagName === 'DIV').length, overflow: document.documentElement.style.overflow })`));
      if (mounted.hosts) break;
      await sleep(100);
    }
    assert.deepEqual(mounted, { hosts: 1, overflow: 'hidden' }, 'the reply did not open the overlay over the page');
  } finally {
    if (x) x.close();
    srv.close();
  }
});
