'use strict';

// Departures and Turnstile hang a sign above the composer card on the composer tab, where
// the theme's wall is behind it. The reply overlay sits over someone else's web page with
// no wall, so the sign must stay off there, even in a window wide and tall enough for it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const NT = globalThis.NostrTools;

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

function serve(html) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      port: srv.address().port,
      close: () => { try { srv.closeAllConnections(); } catch (_) {} srv.close(); },
    }));
  });
}

async function overlayFrame(x, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = (await x.targets()).find((t) => t.type === 'iframe' && String(t.url || '').includes('reply-overlay.html?overlay=1'));
    if (hit) return x.attachTarget(hit.targetId);
    await sleep(100);
  }
  throw new Error('timed out waiting for the overlay iframe');
}

const SIGN = `(() => {
  const sheet = document.querySelector('.compose-sheet');
  return sheet ? getComputedStyle(sheet, '::before').content : 'no sheet';
})()`;

for (const theme of ['departures', 'turnstile']) {
  test(`${theme}: the sign shows on the composer tab and not on the reply overlay`, opts, async (t) => {
    let x; let srv;
    try {
      try { x = await startExtension({ settings: { theme } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

      // The reply overlay over a web page of the same size: no sign.
      x.put({ kind: 0, created_at: Math.floor(Date.now() / 1000) - 900, tags: [], content: JSON.stringify({ name: "Beatrix" }) }, "bea");
      const note = x.put({ kind: 1, created_at: Math.floor(Date.now() / 1000) - 300, tags: [], content: 'Sourdough this weekend?' }, 'bea');
      const link = `/notes/${NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] })}`;
      srv = await serve(`<!doctype html><title>Feed</title><body style="background:#141418"><a href="${link}">note</a></body>`);
      const pageUrl = `http://127.0.0.1:${srv.port}/`;
      const page = await x.openPage(pageUrl);
      await page.viewport({ width: 1280, height: 900, scale: 1 });
      await sleep(600);
      await x.worker(`(async () => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)}))
          || tabs.find((t) => t.active && !(t.url || '').startsWith('chrome-extension://'))
          || tabs.find((t) => !(t.url || '').startsWith('chrome-extension://') && !(t.url || '').startsWith('about:'));
        startReply({ menuItemId: 'sidecar-reply-link', linkUrl: ${JSON.stringify(`http://127.0.0.1:${srv.port}${link}`)}, pageUrl: tab.url || ${JSON.stringify(pageUrl)} }, tab);
      })()`);
      const frame = await overlayFrame(x);
      await frame.waitFor(`document.documentElement.classList.contains('compose-overlay') && !!document.querySelector('.compose-sheet')`, 12000);
      const size = await frame.evaluate(`[innerWidth, innerHeight]`);
      assert.ok(size[0] >= 900 && size[1] > 760, `the overlay is as large as the tab (${size})`);
      assert.equal(await frame.evaluate(`document.documentElement.dataset.theme`), theme);
      assert.equal(await frame.evaluate(SIGN), 'none', 'no sign above the overlay card');

      // The full tab, wide and tall enough for the sign: it is there.
      const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
      await tab.viewport({ width: 1280, height: 900, scale: 1 });
      await sleep(800);
      const onTab = await tab.evaluate(SIGN);
      assert.notEqual(onTab, 'none', 'the composer tab keeps its sign');
      assert.notEqual(onTab, 'no sheet');

      // Too narrow for it, the tab leaves it out, as before.
      await tab.viewport({ width: 800, height: 900, scale: 1 });
      await sleep(300);
      assert.equal(await tab.evaluate(SIGN), 'none', 'a narrow tab still leaves the sign out');
    } finally {
      if (srv) srv.close();
      if (x) await x.close();
    }
  });
}
