'use strict';

// REPLY WITH SIDECAR — PAGE OVERLAY, end to end in real Chrome:
// 1. Right-click "Reply with Sidecar" on a real HTTP page mounts reply-overlay.html?overlay=1
//    inside a closed Shadow DOM over the page, with zero new tab and zero panel modal.
// 2. Typing a reply and pressing Escape saves the draft to the shared encrypted drafts store
//    (me|r:<noteId>) and unmounts the overlay; reopening restores the draft; posting publishes
//    a real kind-1 reply to the local relay and shows the overlay receipt.
// 3. Clicking "Open in a tab" (#compose-popout) closes the overlay and opens compose.html?reply=<id>
//    with the draft text and target intact.
// 4. Setting replyInOverlay: false falls back to the classic side panel modal.
// 5. A hostile page embedding reply-overlay.html?overlay=1 directly stays blank and cannot read state/drafts.
// 6. When Sidecar is locked, right-click triggers an unlock prompt; cancelling never mounts an
//    overlay, and unlocking immediately mounts the reply overlay with the clicked post loaded.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

{
  vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
}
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

async function waitForOverlayGone(x, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const targets = await x.targets();
    const hit = targets.find((t) => t.type === 'iframe' && typeof t.url === 'string' && t.url.includes('reply-overlay.html?overlay=1'));
    if (!hit) return true;
    await sleep(100);
  }
  throw new Error('timed out waiting for overlay iframe to unmount');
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

test('overlay reply mounts over the page, preserves draft on Escape, restores it, and publishes a real kind-1 reply', opts, async (t) => {
  let x;
  let srv;
  try {
    x = await startExtension();
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });

    srv = await serveHtml(`<!doctype html>
      <html><head><title>Client Feed</title></head>
      <body style="font-family:system-ui;background:#141418;color:#eee;padding:40px;">
        <h1>Client Feed</h1>
        <article style="max-width:600px;padding:20px;border:1px solid #333;border-radius:12px;">
          <strong>Beatrix</strong>
          <p>Does anyone want sourdough this weekend?</p>
          <a id="note-link" href="/notes/${nevent}">View note</a>
        </article>
      </body></html>`);
    const pageUrl = `http://127.0.0.1:${srv.port}/`;
    const linkUrl = `http://127.0.0.1:${srv.port}/notes/${nevent}`;
    const page = await x.openPage(pageUrl);
    await sleep(600);

    // 1. Trigger Reply with Sidecar on the link
    await triggerReplyOnTab(x, pageUrl, linkUrl);
    const frame = await waitForOverlayFrame(x);

    // Verify overlay layout: sheet visible, topbar/drafts/default hidden, popout visible, target loaded
    await frame.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('sourdough')`, 12000);
    await frame.waitFor(`(document.querySelector('#compose-reply-target .reply-target-name') || {}).textContent === 'Beatrix'`, 10000);
    const ui = await frame.evaluate(`(() => {
      const ed = document.querySelector('#compose-slot .compose-editor');
      const tabs = document.getElementById('compose-tabs');
      const actions = document.getElementById('compose-actions');
      return {
        hasOverlayClass: document.documentElement.classList.contains('compose-overlay'),
        topbarHidden: getComputedStyle(document.querySelector('.compose-topbar')).display === 'none',
        popoutVisible: !document.getElementById('compose-popout').classList.contains('hidden'),
        noLongformBar: !document.querySelector('.lf-mode-bar'),
        tabsVisible: !!tabs && getComputedStyle(tabs).display !== 'none' && tabs.getBoundingClientRect().height > 0,
        editorVisible: !!ed && getComputedStyle(ed).display !== 'none' && ed.getBoundingClientRect().height >= 40,
        actionsVisible: !!actions && getComputedStyle(actions).display !== 'none' && actions.getBoundingClientRect().height > 0,
        noReplyClientLink: !document.querySelector('#compose-reply-target .reply-target-open'),
        panelModalHidden: true,
      };
    })()`);
    assert.equal(ui.hasOverlayClass, true);
    assert.equal(ui.topbarHidden, true);
    assert.equal(ui.popoutVisible, true);
    assert.equal(ui.noLongformBar, true);
    assert.equal(ui.tabsVisible, true, 'Write/Preview tabs must be visible in overlay');
    assert.equal(ui.editorVisible, true, 'reply composer editor must be visible with non-zero height in overlay');
    assert.equal(ui.actionsVisible, true, 'composer action buttons must be visible in overlay');
    assert.equal(ui.noReplyClientLink, true, 'redundant Open in <client> link should be omitted in overlay');
    assert.equal(await x.evaluate(`document.getElementById('modal-overlay').classList.contains('hidden')`), true, 'panel modal should stay closed');

    // Also verify page script cannot inspect the closed shadow root
    assert.equal(await page.evaluate(`(() => {
      const divs = [...document.body.children].filter((el) => el.tagName === 'DIV');
      return divs.every((d) => d.shadowRoot === null);
    })()`), true, 'overlay shadow root must be closed');

    // 2. Type draft text and press Escape -> draft persists in shared store & overlay unmounts
    await frame.evaluate(`(() => {
      const ed = document.querySelector('.compose-editor');
      ed.focus();
      ed.textContent = 'Save me a country loaf please!';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(500);
    await frame.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitForOverlayGone(x);

    // Check shared encrypted draft store has the exact reply slot
    const saved = await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' });
    const slotKey = `${x.me}|r:${note.id}`;
    assert.ok(saved && saved.ok && saved.result && saved.result[slotKey], 'draft slot missing after Escape');
    assert.equal(saved.result[slotKey].text, 'Save me a country loaf please!');
    assert.equal(saved.result[slotKey].replyTo.id, note.id);

    // 3. Re-trigger Reply with Sidecar -> restores saved draft text, survives an MV3 worker
    // memory wipe (activeOverlayFrames.clear()), and publishes a real kind-1 reply
    await triggerReplyOnTab(x, pageUrl, linkUrl);
    const frame2 = await waitForOverlayFrame(x);
    await frame2.waitFor(`(document.querySelector('.compose-editor') || {}).textContent.includes('country loaf')`, 10000);
    await x.worker(`activeOverlayFrames.clear()`);
    await frame2.evaluate(`document.getElementById('compose-post').click()`);
    await frame2.waitFor(`[...document.querySelectorAll('#compose-countdown button')].some((b) => b.textContent === 'Post now')`, 10000);
    await frame2.evaluate(`[...document.querySelectorAll('#compose-countdown button')].find((b) => b.textContent === 'Post now').click()`);

    // Wait for real published kind-1 event on local relay
    const mine = () => x.relay.events.filter((e) => e.pubkey === x.me && e.kind === 1);
    for (let i = 0; i < 60 && !mine().length; i++) await sleep(200);
    const [reply] = mine();
    assert.ok(reply, 'reply event was not published');
    assert.equal(reply.content, 'Save me a country loaf please!');
    assert.ok(reply.tags.some((g) => g[0] === 'e' && g[1] === note.id && g[3] === 'root'), 'missing NIP-10 root tag');
    assert.ok(reply.tags.some((g) => g[0] === 'p' && g[1] === x.bea), 'missing author p tag');

    // Overlay shows streamlined receipt: plain Done button, quiet links, and Closing in 15s caption
    await frame2.waitFor(`(document.querySelector('.compose-done-title') || {}).textContent === 'Your reply is live.'`, 10000);
    const receipt = await frame2.evaluate(`(() => {
      const sheet = document.querySelector('.compose-sheet');
      const kids = [...sheet.children];
      const actions = sheet.querySelector('.compose-done-actions');
      const links = sheet.querySelector('.compose-done-links');
      const timer = sheet.querySelector('.compose-done-timer');
      return {
        primaryBtn: (actions && actions.querySelector('button.primary') || {}).textContent || '',
        timerText: (timer || {}).textContent || '',
        noOpenInClient: !sheet.querySelector('a.compose-done-open'),
        noMoreRow: !sheet.querySelector('.compose-done-more'),
        linksBelowActions: !!actions && !!links && kids.indexOf(actions) < kids.indexOf(links),
        timerBelowLinks: !!links && !!timer && kids.indexOf(links) < kids.indexOf(timer),
      };
    })()`);
    assert.equal(receipt.primaryBtn, 'Done');
    assert.match(receipt.timerText, /^Closing in (?:15|14)s$/, `expected Closing in 15s caption, got ${receipt.timerText}`);
    assert.equal(receipt.noOpenInClient, true);
    assert.equal(receipt.noMoreRow, true);
    assert.equal(receipt.linksBelowActions, true);
    assert.equal(receipt.timerBelowLinks, true);

    // Countdown ticks down live
    const initialSec = parseInt(receipt.timerText.match(/\d+/)[0], 10);
    await frame2.waitFor(`parseInt(((document.querySelector('.compose-done-timer') || {}).textContent.match(/\\d+/) || ['99'])[0], 10) < ${initialSec}`, 3000);

    // Clicking "Copy event ID" inside the overlay iframe must copy via clipboard (not fail Permissions-Policy)
    const copyPt = await frame2.evaluate(`(() => {
      const r = document.querySelector('.compose-done-copy').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: copyPt.x, y: copyPt.y, button: 'left', clickCount: 1 });
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: copyPt.x, y: copyPt.y, button: 'left', clickCount: 1 });
    await frame2.waitFor(`(document.querySelector('.compose-done-copy') || {}).textContent === 'Copied'`, 5000);

    // Clicking "Check my note" cancels the auto-close timer so relay results stay open to read
    await frame2.evaluate(`document.querySelector('.compose-done-check').click()`);
    await frame2.waitFor(`!document.querySelector('.compose-done-timer')`, 5000);
    await frame2.waitFor(`(document.querySelector('.compose-done-check') || {}).textContent === 'Check again'`, 8000);

    // Clicking "Done" must close the overlay even if activeOverlayFrames was wiped
    await x.worker(`activeOverlayFrames.clear()`);
    const donePt = await frame2.evaluate(`(() => {
      const r = document.querySelector('.compose-done-actions button.primary').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: donePt.x, y: donePt.y, button: 'left', clickCount: 1 });
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: donePt.x, y: donePt.y, button: 'left', clickCount: 1 });
    await waitForOverlayGone(x);

    // Sidecar-authored reply is recorded in Recent activity with host 'Sidecar' and renders
    // in the Activity tab's Recent activity pane — without polluting Connected sites.
    const actResp = await x.message({ type: 'SIDECAR_GET_ACTIVITY' });
    assert.equal(actResp && actResp.ok, true);
    const hit = (actResp.result || []).find((e) => e.id === reply.id);
    assert.ok(hit, 'published reply missing from SIDECAR_GET_ACTIVITY');
    assert.equal(hit.host, 'Sidecar');
    assert.equal(hit.method, 'signEvent');
    assert.equal(hit.kind, 1);
    assert.equal(hit.pubkey, x.me);
    assert.equal('content' in hit, false);
    assert.equal('tags' in hit, false);
    assert.equal('sig' in hit, false);

    await x.evaluate(`document.getElementById('tabbtn-activity').click()`);
    await x.waitFor(`!document.getElementById('tab-activity').classList.contains('hidden')`, 5000);
    await x.evaluate(`document.querySelector('#activity-subtabs [data-subtab="log"]').click()`);
    await x.waitFor(`document.querySelectorAll('#activity-list .activity-item').length >= 1`, 5000);
    const panelAct = await x.evaluate(`(() => {
      const row = [...document.querySelectorAll('#activity-list .activity-item')].find((r) => r.title === ${JSON.stringify(reply.id)});
      const sites = [...document.querySelectorAll('#sites-list .site-item')].map((r) => r.textContent);
      return {
        found: !!row,
        label: row ? (row.querySelector('.item-label') || {}).textContent : '',
        host: row ? (row.querySelector('.act-host') || {}).textContent : '',
        actionTitle: row ? ((row.querySelector('.item-actions button') || {}).title || '') : '',
        sidecarInSites: sites.some((s) => /sidecar/i.test(s)),
      };
    })()`);
    assert.equal(panelAct.found, true, 'Sidecar reply row not rendered in #activity-list');
    assert.equal(panelAct.label, 'Signed note');
    assert.equal(panelAct.host, 'Sidecar');
    assert.equal(panelAct.actionTitle, 'View this event');
    assert.equal(panelAct.sidecarInSites, false, 'Sidecar must not appear in Connected sites');

    assert.deepEqual(x.errors, []);
  } finally {
    if (srv) await srv.close();
    if (x) x.close();
  }
});

test('Open in a tab (#compose-popout) closes the overlay and opens compose.html?reply=<id> with text intact', opts, async (t) => {
  let x;
  let srv;
  try {
    x = await startExtension();
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Long thread worth expanding.' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });

    srv = await serveHtml(`<!doctype html><html><body><a href="/notes/${nevent}">note</a></body></html>`);
    const pageUrl = `http://127.0.0.1:${srv.port}/`;
    const linkUrl = `http://127.0.0.1:${srv.port}/notes/${nevent}`;
    await x.openPage(pageUrl);
    await sleep(600);

    await triggerReplyOnTab(x, pageUrl, linkUrl);
    const frame = await waitForOverlayFrame(x);
    await frame.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('Long thread')`, 10000);
    await frame.evaluate(`(() => {
      const ed = document.querySelector('.compose-editor');
      ed.focus();
      ed.textContent = 'Taking this to a full tab.';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(200);
    await frame.evaluate(`document.getElementById('compose-popout').click()`);
    await waitForOverlayGone(x);

    // Wait for top-level compose.html?reply=<id> page target
    let tabTarget = null;
    for (let i = 0; i < 80; i++) {
      const targets = await x.targets();
      tabTarget = targets.find((tg) => tg.type === 'page' && typeof tg.url === 'string' && tg.url.includes(`compose.html?reply=${note.id}`));
      if (tabTarget) break;
      await sleep(100);
    }
    assert.ok(tabTarget, 'full-size compose.html?reply=<id> tab did not open');
    const tab = await x.attachTarget(tabTarget.targetId);
    try {
      await tab.waitFor(`((document.querySelector('.compose-editor') || {}).textContent || '').includes('Taking this to a full tab.')`, 10000);
    } catch (e) {
      const diag = await tab.evaluate(`({ url: location.href, ready: document.readyState, cls: document.documentElement.className, ed: (document.querySelector('.compose-editor') || {}).textContent, body: document.body.innerText.slice(0, 300) })`);
      const drafts = await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' });
      throw new Error(e.message + ' | diag=' + JSON.stringify(diag) + ' | drafts=' + JSON.stringify(drafts));
    }
    await tab.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('Long thread')`, 10000);
    assert.deepEqual(x.errors, []);
  } finally {
    if (srv) await srv.close();
    if (x) x.close();
  }
});

test('hostile webpage embedding reply-overlay.html?overlay=1 directly stays blank and cannot access state or drafts', opts, async (t) => {
  let x;
  let srv;
  try {
    x = await startExtension();
    // Seed a draft to make sure a hostile iframe cannot read it
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: { text: 'Top secret draft', media: [] } } });

    const bogusToken = '0123456789abcdef0123456789abcdef';
    // Even if an attacker somehow guesses the dynamic URL (in test we inspect chrome.runtime.getURL),
    // the subframe token gate MUST fail closed.
    const dynamicComposeUrl = await x.worker(`chrome.runtime.getURL('reply-overlay.html')`);
    srv = await serveHtml(`<!doctype html><html><body>
      <iframe id="evil" src="${dynamicComposeUrl}?overlay=1&token=${bogusToken}" style="width:600px;height:400px;"></iframe>
    </body></html>`);
    await x.openPage(`http://127.0.0.1:${srv.port}/`);
    await sleep(1200);

    const targets = await x.targets();
    const evilTarget = targets.find((tg) => tg.type === 'iframe' && typeof tg.url === 'string' && tg.url.includes('reply-overlay.html?overlay=1'));
    if (evilTarget) {
      const evil = await x.attachTarget(evilTarget.targetId);
      await sleep(500);
      const bodyLen = await evil.evaluate(`document.body.innerHTML.trim().length`);
      assert.equal(bodyLen, 0, 'unclaimed overlay iframe must render completely blank');

      // Actively try to probe background messages from the unclaimed extension iframe
      const stateResp = await evil.evaluate(`new Promise((r) => chrome.runtime.sendMessage({ type: 'SIDECAR_GET_STATE' }, r))`);
      assert.equal(stateResp && stateResp.ok, false, 'unclaimed iframe must be denied SIDECAR_GET_STATE');
      const draftResp = await evil.evaluate(`new Promise((r) => chrome.runtime.sendMessage({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }, r))`);
      assert.equal(draftResp && draftResp.ok, false, 'unclaimed iframe must be denied SIDECAR_SECRET_GET');
    }
    assert.deepEqual(x.errors, []);
  } finally {
    if (srv) await srv.close();
    if (x) x.close();
  }
});

test('when Sidecar is locked, right-click triggers an unlock prompt and mounts the overlay only after unlock', opts, async (t) => {
  let x;
  let srv;
  try {
    x = await startExtension();
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Locked test note.' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });

    srv = await serveHtml(`<!doctype html><html><body><a href="/notes/${nevent}">note</a></body></html>`);
    const pageUrl = `http://127.0.0.1:${srv.port}/`;
    const linkUrl = `http://127.0.0.1:${srv.port}/notes/${nevent}`;
    await x.openPage(pageUrl);
    await sleep(600);

    await x.message({ type: 'SIDECAR_LOCK' });
    await sleep(300);

    // 1. Trigger Reply with Sidecar while locked: unlock prompt appears, NO overlay mounts yet
    await triggerReplyOnTab(x, pageUrl, linkUrl);
    await x.waitFor(`!document.getElementById('view-approval').classList.contains('hidden')`, 8000);
    const promptUi = await x.evaluate(`({
      ask: document.getElementById('approval-ask').textContent,
      allow: document.getElementById('approval-allow').textContent,
      reject: document.getElementById('approval-reject').textContent,
      unlockVisible: !document.getElementById('approval-unlock').classList.contains('hidden'),
    })`);
    assert.equal(promptUi.ask, 'Unlock Sidecar to reply to this post');
    assert.equal(promptUi.allow, 'Unlock & continue');
    assert.equal(promptUi.reject, 'Cancel');
    assert.equal(promptUi.unlockVisible, true);

    const targetsLocked = await x.targets();
    const overlayWhileLocked = targetsLocked.find((tg) => tg.type === 'iframe' && typeof tg.url === 'string' && tg.url.includes('reply-overlay.html?overlay=1'));
    assert.equal(overlayWhileLocked, undefined, 'overlay must NEVER mount while Sidecar is still locked');

    // 2. Cancelling the unlock prompt leaves Sidecar locked and mounts no overlay
    await x.evaluate(`document.getElementById('approval-reject').click()`);
    await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 5000);
    await sleep(500);
    const targetsAfterCancel = await x.targets();
    assert.equal(
      targetsAfterCancel.find((tg) => tg.type === 'iframe' && typeof tg.url === 'string' && tg.url.includes('reply-overlay.html?overlay=1')),
      undefined,
      'overlay must NOT mount after cancelling unlock prompt',
    );

    // 3. Trigger again and unlock via the prompt -> overlay immediately mounts with the post loaded
    await triggerReplyOnTab(x, pageUrl, linkUrl);
    await x.waitFor(`!document.getElementById('view-approval').classList.contains('hidden')`, 8000);
    await x.evaluate(`(async () => {
      const pin = document.getElementById('approval-pin');
      pin.value = ${JSON.stringify(_internals.PIN)};
      await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
      document.getElementById('approval-allow').click();
    })()`);
    const frame = await waitForOverlayFrame(x, 12000);
    await frame.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('Locked test note.')`, 12000);
    assert.deepEqual(x.errors, []);
  } finally {
    if (srv) await srv.close();
    if (x) x.close();
  }
});

function samplePngPixel(pngBuf, x, y) {
  const zlib = require('node:zlib');
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat = [];
  while (off + 8 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(off);
    const type = pngBuf.toString('ascii', off + 4, off + 8);
    const data = pngBuf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const recon = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
  };
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)];
    const src = row * (stride + 1) + 1;
    const dst = row * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? recon[dst + i - bpp] : 0;
      const b = row > 0 ? recon[dst - stride + i] : 0;
      const c = (row > 0 && i >= bpp) ? recon[dst - stride + i - bpp] : 0;
      const v = raw[src + i];
      if (filter === 0) recon[dst + i] = v;
      else if (filter === 1) recon[dst + i] = (v + a) & 255;
      else if (filter === 2) recon[dst + i] = (v + b) & 255;
      else if (filter === 3) recon[dst + i] = (v + ((a + b) >> 1)) & 255;
      else recon[dst + i] = (v + paeth(a, b, c)) & 255;
    }
  }
  const idx = y * stride + x * bpp;
  return { r: recon[idx], g: recon[idx + 1], b: recon[idx + 2] };
}

test('overlay backdrop stays transparent so the client window remains visible across dark/light themes and host color-schemes', opts, async () => {
  let x;
  let srv;
  try {
    x = await startExtension();
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Can you see the client behind me?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });

    srv = await serveHtml((req) => {
      const darkScheme = req.url && req.url.includes('dark=1');
      return `<!doctype html>
      <html style="${darkScheme ? 'color-scheme:dark;' : ''}background:#e62222;">
      <body style="margin:0;min-height:100vh;background:#e62222;color:#fff;font-family:system-ui;">
        <a id="note-link" href="/notes/${nevent}">note</a>
      </body></html>`;
    });

    // Case 1: Default dark Sidecar theme (speakeasy) over a light-scheme vivid red page
    const lightUrl = `http://127.0.0.1:${srv.port}/?dark=0`;
    const linkUrl = `http://127.0.0.1:${srv.port}/notes/${nevent}`;
    const page1 = await x.openPage(lightUrl);
    await page1.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 760, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    await triggerReplyOnTab(x, lightUrl, linkUrl);
    const frame1 = await waitForOverlayFrame(x);
    await frame1.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('behind me')`, 10000);
    await sleep(300);
    const shot1 = await page1.cdp('Page.captureScreenshot', { format: 'png' });
    const px1 = samplePngPixel(Buffer.from(shot1.data, 'base64'), 40, 40);
    assert.ok(px1.r > px1.g + 50 && px1.r > px1.b + 50, `expected red host page to show through dark-theme overlay, got rgb(${px1.r},${px1.g},${px1.b})`);
    await frame1.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitForOverlayGone(x);

    // Case 2: Light Sidecar theme (aegean) over a color-scheme:dark vivid red page
    await x.message({ type: 'SIDECAR_SET_THEME', theme: 'aegean' });
    const darkUrl = `http://127.0.0.1:${srv.port}/?dark=1`;
    const page2 = await x.openPage(darkUrl);
    await page2.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 760, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    await triggerReplyOnTab(x, darkUrl, linkUrl);
    const frame2 = await waitForOverlayFrame(x);
    await frame2.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('behind me')`, 10000);
    await sleep(300);
    const shot2 = await page2.cdp('Page.captureScreenshot', { format: 'png' });
    const px2 = samplePngPixel(Buffer.from(shot2.data, 'base64'), 40, 40);
    assert.ok(px2.r > px2.g + 50 && px2.r > px2.b + 50, `expected red host page to show through light-theme overlay on dark-scheme page, got rgb(${px2.r},${px2.g},${px2.b})`);
    assert.deepEqual(x.errors, []);
  } finally {
    if (srv) await srv.close();
    if (x) x.close();
  }
});

test('overlay confirmation window auto-closes after 15 seconds', opts, async () => {
  let x;
  let srv;
  try {
    x = await startExtension();
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Auto-close confirmation test.' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });

    srv = await serveHtml(`<!doctype html><html><body><a href="/notes/${nevent}">note</a></body></html>`);
    const pageUrl = `http://127.0.0.1:${srv.port}/`;
    const linkUrl = `http://127.0.0.1:${srv.port}/notes/${nevent}`;
    await x.openPage(pageUrl);
    await sleep(600);

    await triggerReplyOnTab(x, pageUrl, linkUrl);
    const frame = await waitForOverlayFrame(x);
    await frame.waitFor(`(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent.includes('Auto-close')`, 10000);
    await frame.evaluate(`(() => {
      const ed = document.querySelector('.compose-editor');
      ed.focus();
      ed.textContent = 'Closing automatically in 15s.';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await frame.evaluate(`document.getElementById('compose-post').click()`);
    await frame.waitFor(`[...document.querySelectorAll('#compose-countdown button')].some((b) => b.textContent === 'Post now')`, 10000);
    await frame.evaluate(`[...document.querySelectorAll('#compose-countdown button')].find((b) => b.textContent === 'Post now').click()`);

    await frame.waitFor(`(document.querySelector('.compose-done-title') || {}).textContent === 'Your reply is live.'`, 10000);
    const shownAt = Date.now();
    await waitForOverlayGone(x, 18500);
    const elapsed = Date.now() - shownAt;
    assert.ok(elapsed >= 13500 && elapsed <= 18000, `expected auto-close near 15s, closed after ${elapsed}ms`);
    assert.deepEqual(x.errors, []);
  } finally {
    if (srv) await srv.close();
    if (x) x.close();
  }
});
