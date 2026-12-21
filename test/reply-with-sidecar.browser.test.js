'use strict';

// REPLY WITH SIDECAR, end to end against the REAL extension: a right-click's request is
// taken by the panel, the post is found on the relay, and the composer opens as a reply
// that publishes with the right kind (a note answered with a note, an article with a
// NIP-22 comment). And the compose menu offers "Reply to this post" when the tab shows one.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

{
  const vm = require('node:vm');
  vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
}
const NT = globalThis.NostrTools;

// A client's page, over https as clients are: Sidecar reads the address of an https tab.
async function clientSite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-with-sidecar-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const tls = { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
  return new Promise((r) => { const s = https.createServer(tls, (q, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>client</title><p>a page'); }); s.listen(0, '127.0.0.1', () => r(s)); });
}

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const ED = '#modal .compose-editor';
const POST = `document.querySelector('#modal .actions .primary')`;

// What the right-click leaves for the panel, as the worker writes it.
const request = (x, text) => x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify(text)}, windowId: null, at: Date.now() } }).then(() => true)`);

async function write(x, words) {
  await x.waitFor(`!!document.querySelector('${ED}')`, 10000);
  await sleep(500);
  await x.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.focus(); ed.textContent = ${JSON.stringify(words)}; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(300);
  await x.evaluate(`${POST}.click()`);
  // The review step a reply gets before it posts.
  await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent === 'Post now')`, 10000);
  await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Post now').click()`);
}
const mine = (x, kind) => x.relay.events.filter((e) => e.pubkey === x.me && e.kind === kind);

const menuShows = (x) => x.evaluate(`(async () => {
  document.getElementById('compose-fab').click();
  for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 100)); if (!document.getElementById('reply-post-btn').hidden) return true; }
  return false;
})()`);

test('a right-click on a note opens a reply to it, published as a kind 1 in its thread', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Who else is baking today?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });
    await request(x, `https://client.example/notes/${nevent}`);
    await x.reload();
    await x.waitFor(`(document.querySelector('#modal h3') || {}).textContent === 'Reply'`, 20000);
    await x.waitFor(`(document.querySelector('#modal .reply-target-name') || {}).textContent === 'Beatrix'`, 10000);
    assert.equal(await x.evaluate(`chrome.storage.session.get('sidecar_reply_request').then((o) => !!o.sidecar_reply_request)`), false, 'the request was left behind');
    await write(x, 'Me, a pie.');
    for (let i = 0; i < 60 && !mine(x, 1).length; i++) await sleep(250);
    const [reply] = mine(x, 1);
    assert.ok(reply, 'nothing was published');
    assert.equal(reply.content, 'Me, a pie.');
    assert.ok(reply.tags.some((g) => g[0] === 'e' && g[1] === note.id && g[3] === 'root'), 'not threaded under the note');
    assert.ok(reply.tags.some((g) => g[0] === 'p' && g[1] === x.bea), 'the author is not tagged');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a right-click on an article opens a reply that is published as a NIP-22 comment', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 30023, created_at: now - 600, tags: [['d', 'apple-pie'], ['title', 'Apple pie']], content: 'Old version.' }, 'bea');
    const pie = x.put({ kind: 30023, created_at: now - 300, tags: [['d', 'apple-pie'], ['title', 'Apple pie']], content: 'Peel six apples.' }, 'bea');
    const naddr = NT.nip19.naddrEncode({ kind: 30023, pubkey: x.bea, identifier: 'apple-pie', relays: [] });
    await request(x, `https://recipes.example/recipe/${naddr}`);
    await x.reload();
    await x.waitFor(`(document.querySelector('#modal h3') || {}).textContent === 'Reply'`, 20000);
    await write(x, 'Six is a lot of apples.');
    for (let i = 0; i < 60 && !mine(x, 1111).length; i++) await sleep(250);
    const [comment] = mine(x, 1111);
    assert.ok(comment, 'no kind 1111 was published');
    const tag = (n) => (comment.tags.find((g) => g[0] === n) || []).slice(0, 2);
    assert.deepEqual(tag('A'), ['A', `30023:${x.bea}:apple-pie`]);
    assert.deepEqual(tag('K'), ['K', '30023']);
    assert.deepEqual(tag('e'), ['e', pie.id], 'it answered an older version');
    assert.equal(mine(x, 1).length, 0, 'a kind 1 went out too');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the reply sheet opens at once and the post fills it in, even from a slow relay', opts, async (t) => {
  // Every read by id takes three seconds, as on a slow relay.
  const delay = (filters) => (filters.some((f) => f.ids) ? 3000 : 0);
  const site = await clientSite();
  let x;
  try { x = await startExtension({ relayDelayMs: delay, chromeArgs: ['--ignore-certificate-errors'] }); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Pie or cake?' }, 'bea');
    await x.reload();
    await x.openPage(`https://127.0.0.1:${site.address().port}/notes/${NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] })}`);
    await sleep(800);
    assert.equal(await menuShows(x), true);
    // The tap, and how long until the sheet is up, measured in the panel itself.
    // An observer, not a timer loop: the panel is a background tab here, where timers tick once a second.
    const ms = await x.evaluate(`new Promise((resolve) => {
      const t0 = performance.now();
      const seen = () => { if (document.querySelector('#modal .reply-loading')) { obs.disconnect(); resolve(performance.now() - t0); return true; } return false; };
      const obs = new MutationObserver(seen);
      obs.observe(document.getElementById('modal'), { childList: true, subtree: true });
      document.getElementById('reply-post-btn').click();
      seen();
    })`);
    assert.ok(ms >= 0 && ms < 1000, 'the sheet waited for the relay: ' + Math.round(ms) + 'ms');
    assert.equal(await x.evaluate(`document.querySelector('#modal .reply-loading').textContent`), 'Looking for the post…');
    await x.waitFor(`(document.querySelector('#modal .reply-target-body') || {}).textContent === 'Pie or cake?'`, 15000);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .reply-loading')`), false);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-editor')`), true);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); site.close(); }
});

test('a post no relay has is said so in the sheet', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await request(x, 'https://client.example/notes/' + NT.nip19.neventEncode({ id: 'ab'.repeat(32), author: x.bea, relays: [] }));
    await x.reload();
    await x.waitFor(`(document.querySelector('#modal .reply-loading') || {}).textContent === 'Couldn’t find that post on its relays.'`, 20000);
    assert.equal(await x.evaluate(`document.querySelector('#modal .actions button').textContent`), 'Close');
    await x.evaluate(`document.querySelector('#modal .actions button').click()`);
    await x.waitFor(`document.getElementById('modal-overlay').classList.contains('hidden')`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a link that names no post says so, and opens nothing', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await request(x, 'https://client.example/keynote1-of-the-year');
    await x.reload();
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].some((e) => e.textContent.includes('No post found in that link.'))`, 20000);
    assert.equal(await x.evaluate(`document.getElementById('modal-overlay').classList.contains('hidden')`), true);
  } finally { x.close(); }
});


test('the compose menu offers “Reply to this post” when the tab shows one, and it opens the reply', opts, async (t) => {
  const site = await clientSite();
  let x;
  try { x = await startExtension({ chromeArgs: ['--ignore-certificate-errors'] }); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Pie or cake?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });
    await x.reload();
    await x.openPage(`https://127.0.0.1:${site.address().port}/notes/${nevent}`);
    await sleep(800);
    assert.equal(await menuShows(x), true, 'the menu did not offer it');
    await x.evaluate(`document.getElementById('reply-post-btn').click()`);
    await x.waitFor(`(document.querySelector('#modal h3') || {}).textContent === 'Reply'`, 20000);
    await x.waitFor(`(document.querySelector('#modal .reply-target-name') || {}).textContent === 'Beatrix'`, 10000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); site.close(); }
});

test('with no post in the tab, the compose menu does not offer it', opts, async (t) => {
  const site = await clientSite();
  let x;
  try { x = await startExtension({ chromeArgs: ['--ignore-certificate-errors'] }); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.openPage(`https://127.0.0.1:${site.address().port}/users/${NT.nip19.npubEncode(x.bea)}`);
    await sleep(800);
    assert.equal(await menuShows(x), false);
  } finally { x.close(); site.close(); }
});

test('a reply asked for while a post is being mined waits for it, and the mine is not stopped', { ...opts, timeout: 300000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Pie or cake?' }, 'bea');
    await x.message({ type: 'SIDECAR_SET_POW', pubkey: x.me, bits: 16 });
    await x.reload();
    await sleep(1000);
    // THE MINE IS HELD OPEN, not left to luck: a mine can find its nonce before its pane is even
    // drawn, and then there is no mine in progress for the reply to wait on. The real worker mines;
    // its answer is kept until the test lets it through, and a terminate() is counted, which is what
    // stopping a mine does.
    await x.evaluate(`(() => {
      const Real = window.Worker;
      window.__mineHeld = []; window.__mineHold = true; window.__mineTerminated = 0;
      window.Worker = function (url, o) {
        const w = new Real(url, o);
        if (!String(url).includes('pow-worker')) return w;
        let handler = null;
        w.addEventListener('message', (e) => {
          const d = e.data || {};
          if (!d.progress && window.__mineHold) { window.__mineHeld.push(() => handler && handler(e)); return; }
          if (handler) handler(e);
        });
        Object.defineProperty(w, 'onmessage', { get: () => handler, set: (f) => { handler = f; } });
        const term = w.terminate.bind(w);
        w.terminate = () => { window.__mineTerminated++; term(); };
        return w;
      };
      window.Worker.prototype = Real.prototype;
      window.__releaseMine = () => { window.__mineHold = false; window.__mineHeld.splice(0).forEach((f) => f()); return true; };
      return true;
    })()`);
    // A note of our own, posted with proof of work: the review step, then the mine.
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(300);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    await write(x, 'Mined, with patience.');
    await x.waitFor(`!!document.querySelector('#modal .mining-mini')`, 15000);

    // The right-click arrives mid-mine, as the worker hands it to an open panel.
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });
    await x.worker(`chrome.storage.session.set({ sidecar_reply_request: { text: 'https://client.example/notes/${nevent}', windowId: null, at: Date.now() } }).then(() => { panelPort.postMessage({ type: 'SIDECAR_REPLY_REQUEST' }); return true; })`);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast')].some((e) => e.textContent.includes('Your reply opens as soon as the post in progress is out.'))`, 10000);
    // Sent to the bar, still going, and no reply sheet over it.
    const mid = await x.evaluate(`({ bar: !document.getElementById('mining-status').classList.contains('hidden'), reply: !!document.querySelector('#modal .reply-loading, #modal .reply-target') })`);
    const published = () => x.relay.events.some((e) => e.pubkey === x.me && e.kind === 1 && e.content === 'Mined, with patience.');
    assert.equal(published(), false, 'the held mine posted');
    assert.equal(mid.bar, true, 'the mine was not sent to the bar');
    assert.equal(mid.reply, false, 'the reply opened over the mine');
    // The mine finishes and posts: it was not stopped.
    await x.evaluate('window.__releaseMine()');
    for (let i = 0; i < 480 && !published(); i++) await sleep(250);
    assert.equal(await x.evaluate('window.__mineTerminated'), 0, 'the mine was stopped');
    const mined = x.relay.events.find((e) => e.pubkey === x.me && e.kind === 1 && e.content === 'Mined, with patience.');
    assert.ok(mined, 'the mined note never posted');
    assert.ok(mined.tags.some((g) => g[0] === 'nonce'), 'it posted without its proof of work');
    // And then the reply opens.
    await x.waitFor(`(document.querySelector('#modal .reply-target-body') || {}).textContent === 'Pie or cake?'`, 20000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a page whose address names a feed, not a post, is not answered', opts, async (t) => {
  const site = await clientSite();
  let x;
  try { x = await startExtension({ chromeArgs: ['--ignore-certificate-errors'] }); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    // A client's custom feed, addressed by its own event, as Coracle's /feeds/naddr1…/view is.
    x.put({ kind: 31890, created_at: now - 300, tags: [['d', 'my-feed'], ['title', 'My feed']], content: '' }, 'bea');
    const naddr = NT.nip19.naddrEncode({ kind: 31890, pubkey: x.bea, identifier: 'my-feed', relays: [] });
    await x.reload();
    await x.openPage(`https://127.0.0.1:${site.address().port}/feeds/${naddr}/view`);
    await sleep(800);
    assert.equal(await menuShows(x), true);
    await x.evaluate(`document.getElementById('reply-post-btn').click()`);
    await x.waitFor(`(document.querySelector('#modal .reply-loading') || {}).textContent === 'That isn’t a post you can reply to.'`, 15000);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-editor')`), false, 'a reply to a feed was opened');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); site.close(); }
});

// Plain HTTP local client page for testing real WebSocket + fetch() passive observation
// against x.relay (ws://127.0.0.1:<port>) without mixed-content interference.
async function httpSite(handler) {
  return new Promise((r) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => r(s));
  });
}

async function rightClickEl(page, selector) {
  const ok = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: r.left + Math.min(8, r.width / 2),
      clientY: r.top + Math.min(8, r.height / 2),
    }));
    return true;
  })()`);
  assert.equal(ok, true, 'element not found for right-click: ' + selector);
}

async function resolveFromTab(x, pageUrl, extra = {}) {
  return x.worker(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(pageUrl)}))
      || tabs.find((t) => t.active && !(t.url || '').startsWith('chrome-extension://'))
      || tabs.find((t) => !(t.url || '').startsWith('chrome-extension://') && !(t.url || '').startsWith('about:'));
    if (!tab) throw new Error('client tab not found for ' + ${JSON.stringify(pageUrl)} + ' in ' + JSON.stringify(tabs.map((t) => ({ id: t.id, url: t.url, active: t.active }))));
    return await new Promise((resolve) => {
      chrome.tabs.sendMessage(tab.id, { type: 'SIDECAR_RESOLVE_REPLY_TARGET', linkUrl: ${JSON.stringify(extra.linkUrl || '')}, mediaUrl: ${JSON.stringify(extra.mediaUrl || '')} }, (resp) => {
        void chrome.runtime.lastError;
        resolve(resp || null);
      });
    });
  })()`);
}

async function triggerPageReply(x, pageUrl, extra = {}) {
  return x.worker(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(pageUrl)}))
      || tabs.find((t) => t.active && !(t.url || '').startsWith('chrome-extension://'))
      || tabs.find((t) => !(t.url || '').startsWith('chrome-extension://') && !(t.url || '').startsWith('about:'));
    if (!tab) throw new Error('client tab not found for ' + ${JSON.stringify(pageUrl)} + ' in ' + JSON.stringify(tabs.map((t) => ({ id: t.id, url: t.url, active: t.active }))));
    startReply({
      menuItemId: ${JSON.stringify(extra.menuItemId || 'sidecar-reply-page')},
      pageUrl: tab.url || ${JSON.stringify(pageUrl)},
      linkUrl: ${JSON.stringify(extra.linkUrl || '')},
      srcUrl: ${JSON.stringify(extra.srcUrl || '')},
    }, tab);
    return true;
  })()`);
}

test('zero-attr WS-only client (Coracle / Zap Cooking style): dynamic host learning, 0ms verified handover, and real reply publishing', opts, async (t) => {
  // Slow relay reads by id (3s) so 0ms verified handover proves it did NOT round-trip to the relay.
  const delay = (filters) => (filters.some((f) => f.ids) ? 3000 : 0);
  let x;
  let site;
  try {
    x = await startExtension({ relayDelayMs: delay, settings: { replyInOverlay: false } });
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix', picture: 'https://cdn.example/bea.png' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Zero attributes and zero links in this Coracle-style feed note.' }, 'bea');
    const recipe = x.put({ kind: 30023, created_at: now - 200, tags: [['d', 'sourdough-loaf'], ['title', 'Weekend Sourdough Loaf']], content: 'Mix flour, water, salt, and starter.' }, 'bea');

    site = await httpSite((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>WS-only client</title><main id="feed"></main><script>
        const ws = new WebSocket(${JSON.stringify(x.relay.url)});
        ws.onopen = () => ws.send(JSON.stringify(['REQ', 'feed', { kinds: [0, 1, 30023] }]));
        const seen = new Map();
        ws.onmessage = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg[0] === 'EVENT') { seen.set(msg[2].id, msg[2]); }
          if (msg[0] === 'EOSE') {
            const feed = document.getElementById('feed');
            for (const e of seen.values()) {
              if (e.kind === 1) {
                const card = document.createElement('div');
                card.className = 'card note-card';
                card.innerHTML = '<div><strong>Beatrix</strong></div><p class="note-body"></p>';
                card.querySelector('.note-body').textContent = e.content;
                feed.appendChild(card);
              } else if (e.kind === 30023) {
                const card = document.createElement('div');
                card.className = 'card recipe-card';
                const title = (e.tags.find((t) => t[0] === 'title') || [])[1] || '';
                card.innerHTML = '<h2 class="recipe-title"></h2><p class="recipe-body"></p>';
                card.querySelector('.recipe-title').textContent = title;
                card.querySelector('.recipe-body').textContent = e.content;
                feed.appendChild(card);
              }
            }
            window.__ready = true;
          }
        };
      </script>`);
    });

    await x.reload();
    const pageUrl = `http://127.0.0.1:${site.address().port}/feed`;
    const page = await x.openPage(pageUrl);
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate('!!window.__ready')) break;
      await sleep(100);
    }
    assert.equal(await page.evaluate('!!window.__ready'), true, 'WS feed never finished loading');

    // Passive observer must have pinged background.js so 127.0.0.1 was auto-learned.
    let learned = false;
    for (let i = 0; i < 30; i++) {
      learned = await x.worker(`chrome.storage.local.get('sidecar_nostr_hosts').then((o) => Array.isArray(o.sidecar_nostr_hosts) && o.sidecar_nostr_hosts.includes('127.0.0.1'))`);
      if (learned) break;
      await sleep(100);
    }
    assert.equal(learned, true, 'sidecar_nostr_hosts did not learn 127.0.0.1 from WS events');

    // Right-click zero-attr note prose -> 0ms verified handover opens composer immediately.
    await rightClickEl(page, '.note-body');
    const t0 = Date.now();
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`(document.querySelector('#modal .reply-target-body') || {}).textContent === 'Zero attributes and zero links in this Coracle-style feed note.'`, 5000);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 2200, 'verified handover waited on slow 3s relay (' + elapsed + 'ms)');
    await write(x, 'Verified 0ms reply to Coracle note.');
    for (let i = 0; i < 60 && !mine(x, 1).length; i++) await sleep(200);
    const [noteReply] = mine(x, 1);
    assert.ok(noteReply, 'kind 1 reply was not published');
    assert.ok(noteReply.tags.some((g) => g[0] === 'e' && g[1] === note.id && g[3] === 'root'));

    // Right-click zero-attr recipe card -> publishes NIP-22 kind 1111 comment.
    await rightClickEl(page, '.recipe-body');
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`(document.querySelector('#modal h3') || {}).textContent === 'Reply'`, 5000);
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`, 5000);
    await write(x, 'Great sourdough crumb!');
    for (let i = 0; i < 60 && !mine(x, 1111).length; i++) await sleep(200);
    const [recipeReply] = mine(x, 1111);
    assert.ok(recipeReply, 'kind 1111 recipe comment was not published');
    assert.ok(recipeReply.tags.some((g) => g[0] === 'A' && g[1] === `30023:${x.bea}:sourdough-loaf`));
    assert.ok(recipeReply.tags.some((g) => g[0] === 'e' && g[1] === recipe.id));
    assert.deepEqual(x.errors, []);
  } finally { if (site) site.close(); if (x) x.close(); }
});

test('multi-level thread intent: parent-attr shadowing, nested L1/L2 replies, inline mentions, identical short replies, and threaded NIP-10/NIP-22 publishing', opts, async (t) => {
  let x;
  let site;
  try {
    x = await startExtension({ settings: { replyInOverlay: false } });
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix', picture: 'https://cdn.example/bea.png' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Calvin', picture: 'https://cdn.example/cal.png' }) }, 'cal');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Dana', picture: 'https://cdn.example/dan.png' }) }, 'dan');

    const mentioned = x.put({ kind: 1, created_at: now - 600, tags: [], content: 'Referenced side note about sourdough hydration.' }, 'dan');
    const root = x.put({ kind: 1, created_at: now - 500, tags: [], content: 'Root thread opener: what oven temp works best?' }, 'bea');
    const reply1 = x.put({
      kind: 1, created_at: now - 400,
      tags: [['e', root.id, '', 'root'], ['p', x.bea]],
      content: 'Level-1 reply mentioning another note directly inside the text.',
    }, 'cal');
    const reply2 = x.put({
      kind: 1, created_at: now - 300,
      tags: [['e', root.id, '', 'root'], ['e', reply1.id, '', 'reply'], ['p', x.bea], ['p', x.cal]],
      content: 'Level-2 nested reply answering Calvin specifically.',
    }, 'dan');
    const fireCal = x.put({ kind: 1, created_at: now - 240, tags: [['e', root.id, '', 'root']], content: '🔥' }, 'cal');
    const fireDan = x.put({ kind: 1, created_at: now - 120, tags: [['e', root.id, '', 'root']], content: '🔥' }, 'dan');

    const article = x.put({ kind: 30023, created_at: now - 500, tags: [['d', 'oven-guide'], ['title', 'Oven Guide']], content: 'Preheat your dutch oven for 45 minutes.' }, 'bea');
    const comment1 = x.put({
      kind: 1111, created_at: now - 250,
      tags: [
        ['A', `30023:${x.bea}:oven-guide`], ['K', '30023'], ['P', x.bea],
        ['e', article.id], ['k', '30023'], ['p', x.bea],
      ],
      content: 'Does 450F work for smaller boules too?',
    }, 'cal');

    const mentionedNevent = NT.nip19.neventEncode({ id: mentioned.id, author: x.dan, relays: [] });
    const rootNote = NT.nip19.noteEncode(root.id);

    site = await httpSite((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>Thread Intent</title>
        <header id="nav"><h1>Nostr Client</h1><a href="/home">Home</a></header>
        <main id="app"></main>
        <script>
          const ws = new WebSocket(${JSON.stringify(x.relay.url)});
          ws.onopen = () => ws.send(JSON.stringify(['REQ', 'thread', { kinds: [0, 1, 1111, 30023] }]));
          ws.onmessage = (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg[0] !== 'EOSE') return;
            document.getElementById('app').innerHTML = \`
              <article id="thread-shell" data-event="${root.id}">
                <div class="root-card">
                  <div class="author"><img src="https://cdn.example/bea.png"><span>Beatrix</span></div>
                  <p id="root-prose">Root thread opener: what oven temp works best?</p>
                </div>
                <section class="replies">
                  <div class="reply-card" id="r1-card">
                    <div class="meta"><img src="https://cdn.example/cal.png"><span>Calvin</span></div>
                    <p id="r1-prose">Level-1 reply mentioning another note directly inside the text.
                      <a id="inline-mention" href="nostr:${mentionedNevent}">see side note</a>
                    </p>
                    <div class="nested-reply" id="r2-card">
                      <div class="replying-to">Replying to <a href="/e/${rootNote}">Beatrix</a></div>
                      <div class="meta"><img src="https://cdn.example/dan.png"><span>Dana</span></div>
                      <p id="r2-prose">Level-2 nested reply answering Calvin specifically.</p>
                    </div>
                  </div>
                  <div class="short-reply" id="fire-cal">
                    <img src="https://cdn.example/cal.png"><span>Calvin</span>
                    <time datetime="${new Date(fireCal.created_at * 1000).toISOString()}">4m</time>
                    <p id="fire-cal-prose">🔥</p>
                  </div>
                  <div class="short-reply" id="fire-dan">
                    <img src="https://cdn.example/dan.png"><span>Dana</span>
                    <time datetime="${new Date(fireDan.created_at * 1000).toISOString()}">2m</time>
                    <p id="fire-dan-prose">🔥</p>
                  </div>
                </section>
              </article>
              <section id="article-section">
                <h2>Oven Guide</h2>
                <p>Preheat your dutch oven for 45 minutes.</p>
                <div class="comment-card">
                  <img src="https://cdn.example/cal.png"><span>Calvin</span>
                  <p id="comment1-prose">Does 450F work for smaller boules too?</p>
                </div>
              </section>
            \`;
            window.__ready = true;
          };
        </script>`);
    });

    await x.reload();
    const pageUrl = `http://127.0.0.1:${site.address().port}/thread`;
    const page = await x.openPage(pageUrl);
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate('!!window.__ready')) break;
      await sleep(100);
    }
    assert.equal(await page.evaluate('!!window.__ready'), true);

    const expectTarget = async (selector, expectedId, label, extra) => {
      await rightClickEl(page, selector);
      const resp = await resolveFromTab(x, pageUrl, extra);
      let gotId = resp && resp.ok && resp.result ? (resp.result.id || (resp.result.event && resp.result.event.id) || resp.result.ref) : null;
      if (gotId && /^(?:note|nevent)1/i.test(gotId)) { const d = NT.nip19.decode(gotId.toLowerCase()); gotId = d.type === 'note' ? d.data : d.data.id; }
      assert.equal(gotId, expectedId, label + ' (got ' + JSON.stringify(resp) + ')');
      return resp;
    };

    await expectTarget('#root-prose', root.id, 'root prose');
    await expectTarget('#r1-prose', reply1.id, 'L1 reply must override parent data-event=ROOT');
    const mentionResp = await expectTarget('#inline-mention', mentioned.id, 'direct right-click on inline nostr:nevent link', { linkUrl: 'nostr:' + mentionedNevent });
    assert.equal(mentionResp && mentionResp.result && mentionResp.result.event && mentionResp.result.event.id, mentioned.id, 'direct nevent1 link should resolve cached event on 0ms fast path');
    await expectTarget('#r2-prose', reply2.id, 'double-nested L2 reply must not be shadowed by L1 or Replying-to link');
    await expectTarget('#fire-cal-prose', fireCal.id, 'identical short reply #1 disambiguated by Calvin avatar/time');
    await expectTarget('#fire-dan-prose', fireDan.id, 'identical short reply #2 disambiguated by Dana avatar/time');
    await expectTarget('#comment1-prose', comment1.id, 'NIP-22 kind 1111 comment');
    await expectTarget('#nav h1', null, 'header negative control must return null');

    // Publish real threaded kind 1 reply to L2 -> preserves root + points reply tag at L2.
    await rightClickEl(page, '#r2-prose');
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`(document.querySelector('#modal .reply-target-body') || {}).textContent === 'Level-2 nested reply answering Calvin specifically.'`, 5000);
    await write(x, 'Level-3 reply from Sidecar!');
    for (let i = 0; i < 60 && !mine(x, 1).length; i++) await sleep(200);
    const [l3] = mine(x, 1);
    assert.ok(l3, 'L3 reply was not published');
    assert.ok(l3.tags.some((g) => g[0] === 'e' && g[1] === root.id && g[3] === 'root'), 'L3 lost original root');
    assert.ok(l3.tags.some((g) => g[0] === 'e' && g[1] === reply2.id && g[3] === 'reply'), 'L3 did not point reply at L2');

    // Publish real NIP-22 reply to kind 1111 comment -> preserves A/K root scope and points e/k at comment1.
    await rightClickEl(page, '#comment1-prose');
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`(document.querySelector('#modal .reply-target-body') || {}).textContent === 'Does 450F work for smaller boules too?'`, 5000);
    await write(x, 'Yes, 450F is great for 500g boules.');
    for (let i = 0; i < 60 && !mine(x, 1111).length; i++) await sleep(200);
    const [comment2] = mine(x, 1111);
    assert.ok(comment2, 'comment-on-comment was not published');
    assert.ok(comment2.tags.some((g) => g[0] === 'A' && g[1] === `30023:${x.bea}:oven-guide`));
    assert.ok(comment2.tags.some((g) => g[0] === 'K' && g[1] === '30023'));
    assert.ok(comment2.tags.some((g) => g[0] === 'e' && g[1] === comment1.id));
    assert.ok(comment2.tags.some((g) => g[0] === 'k' && g[1] === '1111'));
    assert.deepEqual(x.errors, []);
  } finally { if (site) site.close(); if (x) x.close(); }
});

test('two-column trap, kind 6 repost unwrap, nested quote data-event, fetch() video JSON, and Never-Guess toast', opts, async (t) => {
  let x;
  let site;
  try {
    x = await startExtension({ settings: { replyInOverlay: false } });
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Calvin' }) }, 'cal');
    const urlNote = x.put({ kind: 1, created_at: now - 600, tags: [], content: 'Note named in the browser URL bar only.' }, 'bea');
    const feedNote = x.put({ kind: 1, created_at: now - 500, tags: [], content: 'Distinct feed card in the left column of Jumble.' }, 'cal');
    const originalNote = x.put({ kind: 1, created_at: now - 400, tags: [], content: 'Original note wrapped inside a kind 6 repost.' }, 'bea');
    x.put({ kind: 6, created_at: now - 350, tags: [['e', originalNote.id], ['p', x.bea]], content: JSON.stringify(originalNote) }, 'cal');
    const outerQuote = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Outer commentary quoting an inner post.' }, 'cal');
    const innerQuote = x.put({ kind: 1, created_at: now - 320, tags: [], content: 'Inner quoted post inside Primal card.' }, 'bea');
    const videoEvent = x.sign({ kind: 34235, created_at: now - 200, tags: [['d', 'clip-1'], ['title', 'Fetching Video Clip']], content: 'Six-second looping clip served via fetch JSON.' }, 'bea');

    const urlNevent = NT.nip19.neventEncode({ id: urlNote.id, author: x.bea, relays: [] });

    site = await httpSite((req, res) => {
      if (req.url === '/api/video') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, event: videoEvent }));
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>Two-Column Client</title>
        <nav id="topbar"><span>Explore</span></nav>
        <main id="cols"></main>
        <script>
          Promise.all([
            new Promise((resolve) => {
              const ws = new WebSocket(${JSON.stringify(x.relay.url)});
              ws.onopen = () => ws.send(JSON.stringify(['REQ', 'all', { kinds: [0, 1, 6] }]));
              ws.onmessage = (ev) => { if (JSON.parse(ev.data)[0] === 'EOSE') resolve(); };
            }),
            fetch('/api/video').then((r) => r.json()),
          ]).then(() => {
            document.getElementById('cols').innerHTML = \`
              <section class="feed-col">
                <div class="card"><p id="feed-card">Distinct feed card in the left column of Jumble.</p></div>
                <div class="card repost"><small>Calvin reposted</small><p id="repost-body">Original note wrapped inside a kind 6 repost.</p></div>
                <article class="card quote-outer" data-event="${outerQuote.id}">
                  <p id="outer-prose">Outer commentary quoting an inner post.</p>
                  <div class="quote-inner" data-event="${innerQuote.id}">
                    <p id="inner-prose">Inner quoted post inside Primal card.</p>
                  </div>
                </article>
                <div class="card video-card">
                  <h3>Fetching Video Clip</h3>
                  <p id="video-prose">Six-second looping clip served via fetch JSON.</p>
                </div>
              </section>
            \`;
            window.__ready = true;
          });
        </script>`);
    });

    await x.reload();
    const pageUrl = `http://127.0.0.1:${site.address().port}/notes/${urlNevent}`;
    const page = await x.openPage(pageUrl);
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate('!!window.__ready')) break;
      await sleep(100);
    }
    assert.equal(await page.evaluate('!!window.__ready'), true);

    const idAt = async (sel) => {
      await rightClickEl(page, sel);
      const r = await resolveFromTab(x, pageUrl);
      return r && r.ok && r.result ? (r.result.id || (r.result.event && r.result.event.id)) : null;
    };

    assert.equal(await idAt('#feed-card'), feedNote.id, 'two-column feed card resolved to URL note instead of clicked card');
    assert.equal(await idAt('#repost-body'), originalNote.id, 'kind 6 repost did not unwrap to inner original note');
    assert.equal(await idAt('#outer-prose'), outerQuote.id, 'outer quote prose failed');
    assert.equal(await idAt('#inner-prose'), innerQuote.id, 'inner quoted note was shadowed by outer data-event');
    assert.equal(await idAt('#video-prose'), videoEvent.id, 'fetch() JSON video event was not observed');

    // Never-Guess negative control: right-clicking navbar must NOT fall back to urlNote in pageUrl.
    await rightClickEl(page, '#topbar span');
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].some((e) => e.textContent.includes('Couldn’t find a post where you clicked.'))`, 10000);
    assert.equal(await x.evaluate(`document.getElementById('modal-overlay').classList.contains('hidden')`), true, 'composer opened from navbar click via pageUrl fallback');
    assert.deepEqual(x.errors, []);
  } finally { if (site) site.close(); if (x) x.close(); }
});

test('a forged or tampered event handed over from a page is rejected by verifyHandedEvent', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const real = x.sign({ kind: 1, created_at: now - 100, tags: [], content: 'Real signed content' }, 'bea');
    const tampered = { ...real, content: 'Forged content injected by page' };
    await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: '', event: ${JSON.stringify(tampered)}, fromPage: true, windowId: null, at: Date.now() } }).then(() => true)`);
    await x.reload();
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].some((e) => e.textContent.includes('Couldn’t find a post where you clicked.'))`, 15000);
    assert.equal(await x.evaluate(`document.getElementById('modal-overlay').classList.contains('hidden')`), true, 'tampered event opened the reply composer');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('with full-size composer (composeInTab) on a cold panel, a reply opens compose.html immediately without waiting on slow NIP-65 relays', opts, async (t) => {
  // Simulate slow public relays answering kind:10002 (5s) so blocking on postRelays() fails the timing assertion.
  const delay = (filters) => (filters.some((f) => Array.isArray(f.kinds) && f.kinds.includes(10002)) ? 5000 : 0);
  let x;
  try { x = await startExtension({ relayDelayMs: delay, settings: { composeInTab: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const note = x.put({ kind: 1, created_at: now - 120, tags: [], content: 'Cold panel full-size tab reply test.' }, 'bea');
    await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify(note.id)}, event: ${JSON.stringify(note)}, fromPage: true, windowId: null, at: Date.now() } }).then(() => true)`);
    const t0 = Date.now();
    // Reload the panel so nip65Cache is completely cold, just like opening a closed panel.
    await x.evaluate('void location.reload()');
    let composeTab = null;
    for (let i = 0; i < 60 && !composeTab; i++) {
      composeTab = await x.worker(`(async () => {
        const needle = 'compose.html?reply=' + ${JSON.stringify(note.id)};
        if (chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
          const ctxs = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
          const hit = (ctxs || []).find((c) => (c.documentUrl || '').includes(needle));
          if (hit) return { id: hit.tabId, url: hit.documentUrl };
        }
        const tabs = await chrome.tabs.query({});
        const hit = tabs.find((tab) => (tab.url || '').includes(needle));
        return hit ? { id: hit.id, url: hit.url } : null;
      })()`).catch(() => null);
      if (!composeTab) await sleep(50);
    }
    const elapsed = Date.now() - t0;
    assert.ok(composeTab, 'compose.html tab never opened');
    assert.ok(elapsed < 3000, 'compose.html waited on the 5s cold NIP-65 lookup (' + elapsed + 'ms)');
    const drafts = await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' });
    const store = (drafts && drafts.result) || drafts;
    const slot = store && store[x.me + '|r:' + note.id];
    assert.ok(slot && slot.replyTo && slot.replyTo.id === note.id, 'draft slot missing replyTo');
    assert.ok(Array.isArray(slot.expandRelays) && slot.expandRelays.length > 0, 'draft slot missing expandRelays');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// A note quoting another note, drawn the way Jumble draws it: both notes' pictures sit in
// one card, so every container above the quote matches both notes equally. The card's
// own React components say which note owns each spot (the action bar under the name
// "stuff"), and that settles it. `cached`: the page draws the quoting note from its own
// cache and fetches only the quoted one, so the quoted note is the only one Sidecar sees
// arrive and its picture matches the whole card; the components still give each spot to
// its own note. Text unrelated to the post a component holds is never taken for it.
async function quoteCard(t, cached) {
  let x;
  let site;
  try {
    x = await startExtension({ settings: { replyInOverlay: false } });
    const now = Math.floor(Date.now() / 1000);
    const quoted = x.put({ kind: 1, created_at: now - 9000, tags: [], content: 'https://cdn.example/quoted-banner.jpg' }, 'cal');
    const quotedRef = NT.nip19.neventEncode({ id: quoted.id, author: x.cal, relays: [] });
    const quoting = x.put({ kind: 1, created_at: now - 600, tags: [['q', quoted.id]], content: `https://cdn.example/quoting-shot.jpg\nnostr:${quotedRef}` }, 'bea');
    const quotingJson = JSON.stringify(quoting);
    // A widget's component holds a post, but the text right-clicked in it is not that post's.
    const stray = NT.finalizeEvent({ kind: 1, created_at: now - 60, tags: [], content: 'Held by a component, never received.' }, NT.generateSecretKey());

    site = await httpSite((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>Quote card</title><main id="app"></main><script>
        const stray = ${JSON.stringify(stray)};
        // React keeps a fiber on each DOM node; its return chain reaches the component
        // that was handed the note.
        const owner = (props) => ({ memoizedProps: props, return: null });
        const host = (el, parent) => { el['__reactFiber$quotecard'] = { memoizedProps: {}, return: parent }; };
        const ws = new WebSocket(${JSON.stringify(x.relay.url)});
        ws.onopen = () => ws.send(JSON.stringify(['REQ', 'thread', { ids: ${cached ? JSON.stringify([quoted.id]) : JSON.stringify([quoting.id, quoted.id])} }]));
        const seen = new Map();
        ws.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          if (msg[0] === 'EVENT') seen.set(msg[2].id, msg[2]);
          if (msg[0] !== 'EOSE') return;
          const a = ${cached ? quotingJson : `seen.get(${JSON.stringify(quoting.id)})`}, b = seen.get(${JSON.stringify(quoted.id)});
          document.getElementById('app').innerHTML = \`
            <div class="note-card" id="a-card">
              <div class="hdr"><span class="name" id="a-name">npub1bea...x9</span><span class="badge" id="a-op">OP</span><span id="a-via">via Wisp</span><span id="a-time">10m</span><span id="a-pow">PoW 18</span></div>
              <div class="content">
                <img id="a-img" src="https://cdn.example/quoting-shot.jpg" width="400" height="200">
                <div class="embedded-note" id="b-card">
                  <div class="hdr"><span id="b-name">npub1cal...q2</span><span id="b-time">3h</span><span id="b-pow">PoW 16</span></div>
                  <img id="b-img" src="https://cdn.example/quoted-banner.jpg" width="400" height="200">
                </div>
              </div>
              <div class="actions"><button id="a-reply">1</button><button id="a-zap">zap</button></div>
            </div>
            <aside class="widget" id="w-card"><p id="w-badge">Sponsored: a longer line of widget copy that is no part of any post here.</p></aside>\`;
          const A = owner({ event: a }), B = owner({ event: b }), bar = owner({ stuff: a }), W = owner({ event: stray });
          for (const id of ['a-card', 'a-name', 'a-op', 'a-via', 'a-time', 'a-pow', 'a-img']) host(document.getElementById(id), A);
          for (const id of ['b-card', 'b-name', 'b-time', 'b-pow', 'b-img']) host(document.getElementById(id), B);
          for (const id of ['a-reply', 'a-zap']) host(document.getElementById(id), bar);
          for (const id of ['w-card', 'w-badge']) host(document.getElementById(id), W);
          window.__ready = true;
        };
      </script>`);
    });

    await x.reload();
    const pageUrl = `http://127.0.0.1:${site.address().port}/notes/quote`;
    const page = await x.openPage(pageUrl);
    for (let i = 0; i < 40 && !(await page.evaluate('!!window.__ready')); i++) await sleep(100);
    assert.equal(await page.evaluate('!!window.__ready'), true, 'the quote card never drew');

    const at = async (sel) => {
      await rightClickEl(page, sel);
      const resp = await resolveFromTab(x, pageUrl);
      const r = resp && resp.result;
      return r ? (r.id || (r.event && r.event.id) || null) : null;
    };
    for (const sel of ['#a-name', '#a-op', '#a-via', '#a-time', '#a-pow', '#a-img', '#a-reply', '#a-zap']) {
      assert.equal(await at(sel), quoting.id, sel + ' did not resolve to the quoting note');
    }
    for (const sel of ['#b-pow', '#b-img', '#b-time']) {
      assert.equal(await at(sel), quoted.id, sel + ' did not resolve to the quoted note');
    }
    assert.equal(await at('#w-badge'), null, 'unrelated text was taken for the post its component holds');
    assert.notEqual(await at('#a-card'), quoted.id, 'the quoting card\'s own space was handed to the quote');

    // And the whole path: the action bar's right-click opens a reply to the quoting note.
    await rightClickEl(page, '#a-zap');
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`, 8000);
    await write(x, 'Replying from the action bar.');
    for (let i = 0; i < 60 && !mine(x, 1).length; i++) await sleep(200);
    const [reply] = mine(x, 1);
    assert.ok(reply, 'the reply was not published');
    assert.ok(reply.tags.some((g) => g[0] === 'e' && g[1] === quoting.id), 'the reply does not answer the quoting note');
    assert.deepEqual(x.errors, []);
  } finally { if (site) site.close(); if (x) x.close(); }
}

test('a note quoting a note: header labels, timestamp and action bar reply to the quoting note, the quoted card to the quoted one', opts, async (t) => quoteCard(t, false));
test('a note quoting a note drawn from the page\'s cache: the quote\'s picture match does not take the quoting card', opts, async (t) => quoteCard(t, true));

// A single-note page drawn the way Jumble draws /notes/<nevent>: the main note has no
// permalink and no attribute, and a mention in its opening keeps its text from matching
// what the page received. Its component holds the note the address names, and that
// settles every spot inside it: the text block, the link-preview card, the action bar. A
// reply in the list below, which is matched by its picture and text, still resolves to
// itself.
test('a single-note page: the main note\'s text block, link card and action bar reply to the note the address names, a reply in the list to the reply', opts, async (t) => {
  let x;
  let site;
  try {
    x = await startExtension({ settings: { replyInOverlay: false } });
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Calvin' }) }, 'cal');
    const calNpub = NT.nip19.npubEncode(x.cal);
    const main = x.put({ kind: 1, created_at: now - 1400, tags: [['p', x.cal], ['client', 'example.xyz']], content: `I’m nominating nostr:${calNpub} for a builder grant.\n\nTwo projects worth funding\n\nNominate a builder: https://example.xyz/#nominate` }, 'bea');
    const reply = x.put({ kind: 1, created_at: now - 600, tags: [['e', main.id, '', 'root'], ['p', x.bea]], content: 'Make sure it has no rules attached!\nhttps://cdn.example/no-rules.gif' }, 'cal');
    const mainRef = NT.nip19.neventEncode({ id: main.id, author: x.bea, relays: [] });

    site = await httpSite((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>Note</title><div id="app"></div><script>
        const owner = (props, parent) => ({ memoizedProps: props, return: parent || null });
        // Every element in a component's subtree gets a fiber whose chain reaches that
        // component; a nested component's elements are claimed first and keep their own.
        const claim = (root, fib) => { for (const el of [root, ...root.querySelectorAll('*')]) if (!Object.keys(el).some((k) => k.startsWith('__reactFiber$'))) el['__reactFiber$notepage'] = { memoizedProps: {}, return: fib }; };
        const ws = new WebSocket(${JSON.stringify(x.relay.url)});
        ws.onopen = () => ws.send(JSON.stringify(['REQ', 'note', { ids: ${JSON.stringify([main.id, reply.id])} }]));
        const seen = new Map();
        ws.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          if (msg[0] === 'EVENT') seen.set(msg[2].id, msg[2]);
          if (msg[0] !== 'EOSE') return;
          const a = seen.get(${JSON.stringify(main.id)}), b = seen.get(${JSON.stringify(reply.id)});
          document.getElementById('app').innerHTML = \`
            <div class="titlebar"><button id="back">Note</button></div>
            <div>
              <div class="relative px-4">
                <div class="select-text" id="m-note">
                  <div class="flex hdr">
                    <div class="flex">
                      <a href="/users/${NT.nip19.npubEncode(x.bea)}"><img id="m-avatar" src="https://cdn.example/bea.png" width="40" height="40"></a>
                      <div class="w-0 flex-1">
                        <div class="flex"><div><a id="m-name" href="/users/${NT.nip19.npubEncode(x.bea)}"><span>Beatrix</span></a></div><span id="m-via">via example.xyz</span></div>
                        <div class="muted"><span>@beatrix</span><span id="m-time">23 minutes ago</span></div>
                      </div>
                    </div>
                    <div><button id="m-more"><svg width="20" height="20"><circle cx="10" cy="10" r="2"></circle></svg></button></div>
                  </div>
                  <div class="text-wrap" id="m-body">
                    <div class="whitespace-pre-wrap" id="m-content"><span id="m-text">I’m nominating </span><div class="inline"><a href="/users/${calNpub}">@<span>Calvin</span></a></div><span> for a builder grant.</span><span>

Two projects worth funding

Nominate a builder: </span><span id="m-link">example.xyz...</span></div>
                    <div class="container">
                      <a id="m-preview" href="https://example.xyz/#nominate" target="_blank" style="display:flex;height:112px">
                        <div class="flex-col" id="m-preview-body">
                          <div><span>example.xyz</span></div>
                          <div class="title">Example builders fund</div>
                          <div class="desc">Grants for people building freedom tech on Nostr and beyond it.</div>
                        </div>
                      </a>
                    </div>
                  </div>
                </div>
                <div class="select-none" id="m-stats"><div class="flex"><div class="grid"><button id="m-reply-btn" title="Reply"><svg width="16" height="16"><path d="M2 2h12v12H2z"></path></svg><div>1</div></button><button id="m-zap">33</button></div></div></div>
              </div>
            </div>
            <div id="interactions">
              <div class="tabs"><div id="tab-replies">Replies<span>1</span></div></div>
              <div class="list">
                <div class="relative border-b">
                  <div class="clickable" id="r-row">
                    <div class="flex">
                      <a href="/users/${calNpub}"><img id="r-avatar" src="https://cdn.example/cal.png" width="40" height="40"></a>
                      <div class="min-w-0 flex-1">
                        <div class="hdr"><a id="r-name" href="/users/${calNpub}"><span>Calvin</span></a><span id="r-via">via Example Vault</span><span id="r-time">10 minutes ago</span></div>
                        <div class="text-wrap"><div class="whitespace-pre-wrap"><span id="r-text">Make sure it has no rules attached!</span></div><div class="w-full"><div role="button"><img id="r-img" src="https://cdn.example/no-rules.gif" width="400" height="200"></div></div></div>
                      </div>
                    </div>
                    <div class="select-none" id="r-stats"><div class="flex"><div class="grid"><button id="r-reply-btn" title="Reply"><svg width="16" height="16"><path d="M2 2h12v12H2z"></path></svg></button></div></div></div>
                  </div>
                </div>
              </div>
            </div>\`;
          const page = owner({ index: 1 });
          const note = owner({ event: a }, page), stats = owner({ stuff: a }, page), inter = owner({ event: a }, page);
          const row = owner({ event: b }, inter), rowStats = owner({ stuff: b }, row);
          claim(document.getElementById('r-stats'), rowStats);
          claim(document.getElementById('r-row'), row);
          claim(document.getElementById('interactions'), inter);
          claim(document.getElementById('m-stats'), stats);
          claim(document.getElementById('m-note'), note);
          claim(document.getElementById('app'), page);
          window.__ready = true;
        };
      </script>`);
    });

    await x.reload();
    const pageUrl = `http://127.0.0.1:${site.address().port}/notes/${mainRef}`;
    const page = await x.openPage(pageUrl);
    for (let i = 0; i < 40 && !(await page.evaluate('!!window.__ready')); i++) await sleep(100);
    assert.equal(await page.evaluate('!!window.__ready'), true, 'the note page never drew');

    const at = async (sel) => {
      await rightClickEl(page, sel);
      const resp = await resolveFromTab(x, pageUrl);
      const r = resp && resp.result;
      return r ? (r.id || (r.event && r.event.id) || null) : null;
    };
    for (const sel of ['#m-note', '#m-body', '#m-content', '#m-text', '#m-link', '#m-preview', '#m-preview-body', '#m-name', '#m-via', '#m-time', '#m-more', '#m-reply-btn', '#m-zap']) {
      assert.equal(await at(sel), main.id, sel + ' did not resolve to the note the page shows');
    }
    for (const sel of ['#r-row', '#r-name', '#r-via', '#r-text', '#r-img', '#r-reply-btn']) {
      assert.equal(await at(sel), reply.id, sel + ' did not resolve to the reply');
    }

    // And the whole path: the link card's right-click opens a reply to the page's note.
    await rightClickEl(page, '#m-preview');
    await triggerPageReply(x, pageUrl);
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`, 8000);
    await write(x, 'Replying from the link card.');
    for (let i = 0; i < 60 && !mine(x, 1).length; i++) await sleep(200);
    const [sent] = mine(x, 1);
    assert.ok(sent, 'the reply was not published');
    assert.ok(sent.tags.some((g) => g[0] === 'e' && g[1] === main.id), 'the reply does not answer the page\'s note');
    assert.deepEqual(x.errors, []);
  } finally { if (site) site.close(); if (x) x.close(); }
});
