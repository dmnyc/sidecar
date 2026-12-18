'use strict';

// THE DOCKED POST BAR LINES UP WITH THE CARD IN THE PAGE OVERLAY. On a reply long enough to
// push the footer out of sight, the footer floats at the bottom of the window (compose.js
// placeDock), lined up with the card. In the overlay it was placed a second card-width in
// from the left and hung below the window: the card kept the transform its entrance animation
// ended on, and the dimmed backdrop had a backdrop-filter, and either one makes an element the
// box that position: fixed measures from. Measured in real Chrome, in the overlay itself.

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

function serveHtml(htmlFn) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(typeof htmlFn === 'function' ? htmlFn(req) : htmlFn);
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      port: srv.address().port,
      close: () => { try { srv.closeAllConnections(); } catch (_) {} srv.close(); },
    }));
  });
}

async function waitForOverlayFrame(x, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const targets = await x.targets();
    const hit = targets.find((t) => t.type === 'iframe' && typeof t.url === 'string' && t.url.includes('reply-overlay.html?overlay=1'));
    if (hit) return x.attachTarget(hit.targetId);
    await sleep(100);
  }
  throw new Error('timed out waiting for overlay iframe target');
}

async function triggerReplyOnTab(x, pageUrl, linkUrl) {
  await x.worker(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(pageUrl)}))
      || tabs.find((t) => t.active && !(t.url || '').startsWith('chrome-extension://'))
      || tabs.find((t) => !(t.url || '').startsWith('chrome-extension://') && !(t.url || '').startsWith('about:'));
    if (!tab) throw new Error('page tab not found');
    startReply({ menuItemId: 'sidecar-reply-link', linkUrl: ${JSON.stringify(linkUrl)}, pageUrl: tab.url || ${JSON.stringify(pageUrl)} }, tab);
  })()`);
}

test('in the reply overlay, the docked Post bar lines up with the card at the bottom of the window', opts, async (t) => {
  let x;
  let srv;
  try {
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });
    srv = await serveHtml(`<!doctype html><html><head><title>Client Feed</title></head>
      <body style="background:#141418;color:#eee;padding:40px;"><a id="note-link" href="/notes/${nevent}">View note</a></body></html>`);
    const pageUrl = `http://127.0.0.1:${srv.port}/`;
    const page = await x.openPage(pageUrl);
    await page.viewport({ width: 1400, height: 640, scale: 1 });
    await sleep(600);
    await triggerReplyOnTab(x, pageUrl, `http://127.0.0.1:${srv.port}/notes/${nevent}`);
    const frame = await waitForOverlayFrame(x);
    await frame.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('sourdough')`, 12000);
    await sleep(500); // the card's entrance (180ms) has finished
    await frame.evaluate(`(() => {
      const ed = document.querySelector('#compose-slot .compose-editor'); ed.focus();
      document.execCommand('insertText', false, Array.from({ length: 14 }, (_, i) => 'line ' + i).join('\\n'));
    })()`);
    await frame.waitFor(`document.getElementById('compose-dock').classList.contains('is-docked')`, 8000);
    await sleep(300);
    const m = await frame.evaluate(`(() => {
      const s = document.querySelector('.compose-sheet').getBoundingClientRect();
      const d = document.getElementById('compose-dock').getBoundingClientRect();
      return { sheetL: s.left, sheetR: s.right, dockL: d.left, dockR: d.right, dockBottom: d.bottom, innerHeight };
    })()`);
    assert.ok(Math.abs(m.dockL - m.sheetL) <= 1 && Math.abs(m.dockR - m.sheetR) <= 1,
      `the docked bar spans ${Math.round(m.dockL)}-${Math.round(m.dockR)}, the card ${Math.round(m.sheetL)}-${Math.round(m.sheetR)}`);
    assert.ok(Math.abs(m.dockBottom - m.innerHeight) <= 1, `the docked bar ends at ${Math.round(m.dockBottom)}, the window at ${m.innerHeight}`);
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
    if (srv) srv.close();
  }
});
