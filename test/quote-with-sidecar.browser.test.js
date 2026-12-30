'use strict';

// QUOTE WITH SIDECAR, end to end against the real extension: the right-clicked post arrives
// attached to a new note, never as a reply to it, over the page and in the panel. The note
// already in progress is left alone, an untouched quote leaves no draft, an unfinished one
// comes back, and it opens in a tab with everything it held.
//
// SHOT_DIR=/some/dir keeps screenshots of the overlay at three widths and of the panel.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const NT = globalThis.NostrTools;
const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const SHOTS = process.env.SHOT_DIR || '';

const isOverlay = (t) => t.type === 'iframe' && String(t.url).includes('reply-overlay.html?overlay=1');
async function until(fn, what, ms = 12000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v; }
  throw new Error('timed out waiting for ' + what);
}
const drafts = async (x) => (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result || {};
const asideKeys = (all) => Object.keys(all).filter((k) => k.includes('|n:'));
const typeIn = (p, words) => p.evaluate(`(() => { const ed = document.querySelector('.compose-editor'); ed.focus(); ed.textContent = ${JSON.stringify(words)}; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const escape = (p) => p.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);

// The post is under the words as a quote, or above them as what is answered.
const QUOTED = `(document.querySelector('.quote-block') || {}).textContent?.includes('sourdough') && !document.querySelector('.reply-target:not(.quote-block):not(.hidden)')`;
const ANSWERED = `(document.querySelector('.reply-target:not(.quote-block):not(.hidden)') || {}).textContent?.includes('sourdough') && !document.querySelector('.quote-block')`;
// The link under the post, which offers the other of the two.
async function flip(p, offer) {
  await p.waitFor(`(document.querySelector('.reply-target-foot .mode-switch-btn') || {}).textContent === ${JSON.stringify(offer)}`, 8000);
  await p.evaluate(`document.querySelector('.mode-switch-btn').click()`);
}
const words = `document.querySelector('.compose-editor').textContent`;

async function world() {
  const x = await startExtension();
  const now = Math.floor(Date.now() / 1000);
  x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
  const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
  const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, relays: [] });
  const srv = http.createServer((_q, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Client</title><body style="font-family:system-ui;padding:40px"><h1>Client feed</h1><p>Beatrix: Does anyone want sourdough this weekend?</p><a href="/notes/${nevent}">View note</a>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const page = await x.openPage(url);
  await sleep(500);
  return {
    x, note, page,
    quote: async (item = 'sidecar-quote-link') => {
      await x.worker(`(async () => {
        // A tab's address is not readable here outside a real click, so the page is the one
        // where Sidecar's content script answers.
        const tabs = await chrome.tabs.query({});
        const live = await Promise.all(tabs.map((t) => new Promise((r) => chrome.tabs.sendMessage(t.id, { type: 'SIDECAR_PING' }, { frameId: 0 }, (ok) => { void chrome.runtime.lastError; r(ok === true); }))));
        const tab = tabs[live.indexOf(true)];
        if (!tab) throw new Error('no page tab');
        startReply({ menuItemId: ${JSON.stringify(item)}, linkUrl: ${JSON.stringify(url + 'notes/' + nevent)}, pageUrl: ${JSON.stringify(url)} }, { id: tab.id, windowId: tab.windowId, url: ${JSON.stringify(url)} });
      })()`);
      const hit = await until(async () => (await x.targets()).find(isOverlay), 'the overlay');
      const frame = await x.attachTarget(hit.targetId);
      await frame.waitFor(`${item === 'sidecar-quote-link' ? QUOTED : ANSWERED}`, 12000);
      return frame;
    },
    gone: () => until(async () => !(await x.targets()).some(isOverlay), 'the overlay to close'),
    close: () => { srv.closeAllConnections(); srv.close(); x.close(); },
  };
}

test('over the page: a new note with the post attached, published with a q tag and no thread', opts, async (t) => {
  let w;
  try { w = await world(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x, note } = w;
  try {
    // A note already in progress must come through all of this untouched.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: { text: 'My other note', media: [], savedAt: 5 } } });

    let frame = await w.quote();
    const ui = await frame.evaluate(`({
      text: document.querySelector('.compose-editor').textContent,
      reply: !document.getElementById('compose-reply-target').classList.contains('hidden'),
      post: document.getElementById('compose-post').textContent,
      popout: !document.getElementById('compose-popout').classList.contains('hidden'),
    })`);
    assert.deepEqual(ui, { text: '', reply: false, post: 'Post', popout: true });
    if (SHOTS) for (const width of [1000, 390, 320]) {
      await w.page.screenshot(path.join(SHOTS, `overlay-${width}.png`), { width, height: 760 });
    }

    // Looked at and closed: nothing to keep.
    await escape(frame);
    await w.gone();
    assert.deepEqual(asideKeys(await drafts(x)), [], 'an untouched quote was saved as a draft');

    // Started and closed: kept, and there again for the same post.
    frame = await w.quote();
    await typeIn(frame, 'Yes please, a big one');
    await sleep(500);
    await escape(frame);
    await w.gone();
    const kept = await drafts(x);
    assert.equal(asideKeys(kept).length, 1);
    assert.equal(kept[x.me].text, 'My other note');
    frame = await w.quote();
    await frame.waitFor(`document.querySelector('.compose-editor').textContent === 'Yes please, a big one'`, 5000);

    await frame.evaluate(`document.getElementById('compose-post').click()`);
    await frame.waitFor(`[...document.querySelectorAll('#compose-countdown button')].some((b) => b.textContent === 'Post now')`, 10000);
    await frame.evaluate(`[...document.querySelectorAll('#compose-countdown button')].find((b) => b.textContent === 'Post now').click()`);
    const sent = await until(() => x.relay.events.find((e) => e.pubkey === x.me && e.kind === 1), 'the note');
    assert.match(sent.content, /^Yes please, a big one\n+nostr:nevent1[a-z0-9]+$/);
    assert.ok(sent.tags.some((g) => g[0] === 'q' && g[1] === note.id), 'no q tag');
    assert.equal(sent.tags.some((g) => g[0] === 'e'), false, 'it went out as a reply');
    await frame.waitFor(`(document.querySelector('.compose-done-title') || {}).textContent === 'Your note is live.'`, 10000);
    const after = await drafts(x);
    assert.deepEqual(asideKeys(after), [], 'the posted quote is still a draft');
    assert.equal(after[x.me].text, 'My other note');
    assert.deepEqual(x.errors, []);
  } finally { w.close(); }
});

test('opened in a tab: the quote and its words move there, and the note in progress goes to Saved drafts', opts, async (t) => {
  let w;
  try { w = await world(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x } = w;
  try {
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: { text: 'My other note', media: [], savedAt: 5 } } });
    const composeTabs = async () => (await x.targets()).filter((g) => g.type === 'page' && String(g.url).includes('/compose.html'));
    const moved = async (words) => {
      const frame = await w.quote();
      await typeIn(frame, words);
      await sleep(100);
      await frame.evaluate(`document.getElementById('compose-popout').click()`);
      await w.gone();
      const hit = await until(async () => (await composeTabs())[0], 'the composer tab');
      const tab = await x.attachTarget(hit.targetId);
      await tab.waitFor(`(document.querySelector('.compose-editor') || {}).textContent === ${JSON.stringify(words)}`, 10000);
      await tab.waitFor(`document.getElementById('compose-thumbs').textContent.includes('sourdough')`, 10000);
      assert.equal(await tab.evaluate(`location.search`), '');
      return tab;
    };
    await moved('First thought');
    let all = await drafts(x);
    assert.equal(all[x.me].text, 'First thought');
    assert.deepEqual(asideKeys(all).map((k) => all[k].text), ['My other note']);

    // The tab is open already, on that note: a second quote takes its place there.
    await moved('Second thought');
    assert.equal((await composeTabs()).length, 1, 'a second composer tab opened');
    all = await drafts(x);
    assert.equal(all[x.me].text, 'Second thought');
    assert.deepEqual(asideKeys(all).map((k) => all[k].text).sort(), ['First thought', 'My other note']);
    assert.deepEqual(x.errors, []);
  } finally { w.close(); }
});

test('in the panel: an article is attached to a new note by its address, and a feed is refused', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    x.put({ kind: 30023, created_at: now - 300, tags: [['d', 'apple-pie'], ['title', 'Apple pie']], content: 'Peel six apples.' }, 'bea');
    x.put({ kind: 31890, created_at: now - 300, tags: [['d', 'feed']], content: '' }, 'bea');
    const ask = async (kind, identifier) => {
      const naddr = NT.nip19.naddrEncode({ kind, pubkey: x.bea, identifier, relays: [] });
      await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify('https://client.example/' + naddr)}, quote: true, windowId: null, at: Date.now() } }).then(() => true)`);
      await x.reload();
    };
    await ask(31890, 'feed');
    await x.waitFor(`(document.querySelector('#modal .reply-loading') || {}).textContent === 'That isn’t a post you can quote.'`, 20000);
    assert.equal(await x.evaluate(`document.querySelector('#modal h3').textContent`), 'Quote');

    await ask(30023, 'apple-pie');
    await x.waitFor(`!!document.querySelector('#modal .compose-editor') && document.getElementById('modal').textContent.includes('Apple pie')`, 20000);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .reply-target:not(.quote-block)')`), false, 'it opened as a reply');
    if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel-360.png'), { width: 360, height: 760 });
    await typeIn(x, 'My favorite recipe');
    await sleep(300);
    await x.evaluate(`document.querySelector('#modal .actions .primary').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent === 'Post now')`, 10000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Post now').click()`);
    const sent = await until(() => x.relay.events.find((e) => e.pubkey === x.me && e.kind === 1), 'the note');
    assert.ok(sent.tags.some((g) => g[0] === 'q' && g[1] === `30023:${x.bea}:apple-pie`), 'no q tag for the article');
    assert.equal(sent.tags.some((g) => ['e', 'a', 'A'].includes(g[0])), false, 'it went out as a reply');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('over the page, a reply becomes a quote and back, with its words, and posts as what it last was', opts, async (t) => {
  let w;
  try { w = await world(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x, note } = w;
  try {
    const slot = x.me + '|r:' + note.id;
    let frame = await w.quote('sidecar-reply-link');
    await frame.waitFor(`!!document.querySelector('.mode-switch-btn')`, 8000);
    if (SHOTS) for (const width of [1000, 390, 320]) await w.page.screenshot(path.join(SHOTS, `switch-overlay-${width}.png`), { width, height: 760 });

    // Switched with nothing written, then closed: nothing to keep.
    await flip(frame, 'Quote instead');
    await frame.waitFor(QUOTED, 8000);
    await escape(frame);
    await w.gone();
    assert.deepEqual(Object.keys(await drafts(x)).filter((k) => k.includes('|')), []);

    frame = await w.quote('sidecar-reply-link');
    await typeIn(frame, 'A big one please');
    await flip(frame, 'Quote instead');
    await frame.waitFor(`${QUOTED} && ${words} === 'A big one please' && document.getElementById('compose-post').textContent === 'Post'`, 8000);
    let all = await drafts(x);
    assert.equal(all[slot], undefined);
    assert.equal(asideKeys(all).length, 1);

    // The words go on from there, and are saved where the draft now lives.
    await typeIn(frame, 'A very big one please');
    await sleep(700);
    await flip(frame, 'Reply instead');
    await frame.waitFor(`${ANSWERED} && ${words} === 'A very big one please' && document.getElementById('compose-post').textContent === 'Reply'`, 8000);
    all = await drafts(x);
    assert.equal(all[slot].text, 'A very big one please');
    assert.deepEqual(asideKeys(all), []);

    await frame.evaluate(`document.getElementById('compose-post').click()`);
    const now = `[...document.querySelectorAll('#compose-countdown button')].find((b) => b.className.includes('primary') || / now$/.test(b.textContent))`;
    await frame.waitFor(`!!${now}`, 10000);
    await frame.evaluate(`${now}.click()`);
    const sent = await until(() => x.relay.events.find((e) => e.pubkey === x.me && e.kind === 1), 'the reply');
    assert.equal(sent.content, 'A very big one please');
    assert.ok(sent.tags.some((g) => g[0] === 'e' && g[1] === note.id), 'it is not a reply');
    assert.equal(sent.tags.some((g) => g[0] === 'q'), false);
    assert.deepEqual(x.errors, []);
  } finally { w.close(); }
});

test('in a tab: both ways, and an older reply to the same post goes to Saved drafts', opts, async (t) => {
  let w;
  try { w = await world(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const { x, note } = w;
  try {
    const slot = x.me + '|r:' + note.id;
    const frame = await w.quote();
    await typeIn(frame, 'Second try');
    await sleep(100);
    await frame.evaluate(`document.getElementById('compose-popout').click()`);
    await w.gone();
    const hit = await until(async () => (await x.targets()).find((g) => g.type === 'page' && String(g.url).includes('/compose.html')), 'the tab');
    const tab = await x.attachTarget(hit.targetId);
    await tab.waitFor(`${QUOTED} && ${words} === 'Second try'`, 10000);
    // A reply to that post, started earlier.
    let all = await drafts(x);
    const post = { id: note.id, pubkey: note.pubkey, kind: 1, tags: [], content: note.content };
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { ...all, [slot]: { text: 'First try', media: [], replyTo: post, savedAt: 5 } } });

    await flip(tab, 'Reply instead');
    await tab.waitFor(`${ANSWERED} && ${words} === 'Second try'`, 8000);
    assert.equal(await tab.evaluate(`location.search`), '?reply=' + note.id);
    all = await drafts(x);
    assert.equal(all[slot].text, 'Second try');
    assert.deepEqual(asideKeys(all).map((k) => all[k].text), ['First try']);
    if (SHOTS) for (const width of [1000, 390, 320]) {
      await tab.cdp('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 2, mobile: false });
      await sleep(600);
      fs.writeFileSync(path.join(SHOTS, `switch-tab-${width}.png`), Buffer.from((await tab.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }

    await flip(tab, 'Quote instead');
    await tab.waitFor(`${QUOTED} && ${words} === 'Second try'`, 8000);
    assert.equal(await tab.evaluate(`location.search`), '');
    all = await drafts(x);
    assert.equal(all[x.me].text, 'Second try');
    assert.equal(all[slot], undefined);
    assert.deepEqual(x.errors, []);
  } finally { w.close(); }
});

test('in the panel: both ways, the warning kept; a pasted quote can be answered too, a feed cannot', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
    const nevent = NT.nip19.neventEncode({ id: note.id, author: x.bea, kind: 1, relays: [] });
    const post = { id: note.id, pubkey: note.pubkey, kind: 1, tags: [], content: note.content };
    x.put({ kind: 31890, created_at: now - 300, tags: [['d', 'feed'], ['title', 'A sourdough feed']], content: '' }, 'bea');
    const slot = x.me + '|r:' + note.id;
    const ask = async (quote) => {
      await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify('https://client.example/' + nevent)}, quote: ${quote}, windowId: null, at: Date.now() } }).then(() => true)`);
      await x.reload();
    };
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: { text: 'My other note', media: [], savedAt: 5 }, [slot]: { text: 'Half a reply', media: [], sensitive: true, replyTo: post, savedAt: 6 } } });
    await ask(false);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent === 'Resume draft')`, 20000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Resume draft').click()`);
    await x.waitFor(ANSWERED, 8000);
    if (SHOTS) {
      for (const width of [390, 320]) await x.screenshot(path.join(SHOTS, `switch-panel-reply-${width}.png`), { width, height: 760 });
    }
    await flip(x, 'Quote instead');
    await x.waitFor(`${QUOTED} && ${words} === 'Half a reply'`, 10000);
    let all = await drafts(x);
    assert.equal(all[x.me].text, 'Half a reply');
    assert.equal(all[x.me].sensitive, true);
    assert.deepEqual(asideKeys(all).map((k) => all[k].text), ['My other note']);
    if (SHOTS) {
      for (const width of [390, 320]) await x.screenshot(path.join(SHOTS, `switch-panel-quote-${width}.png`), { width, height: 760 });
    }
    await typeIn(x, 'A whole reply');
    await flip(x, 'Reply instead');
    await x.waitFor(`${ANSWERED} && ${words} === 'A whole reply'`, 10000);
    await sleep(600);
    all = await drafts(x);
    assert.equal(all[slot].text, 'A whole reply');
    assert.equal(all[slot].sensitive, true);
    assert.equal(all[x.me], undefined);

    // Quote with Sidecar opens one that can be made a reply, and so does a quote whose post is looked up.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} });
    await ask(true);
    await x.waitFor(QUOTED, 20000);
    assert.equal(await x.evaluate(`!!document.querySelector('.quote-block .mode-switch-btn')`), true);
    const resume = async (quote) => {
      await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: { text: 'Pasted', media: [{ quote }], savedAt: 5 } } });
      await x.reload();
      await x.evaluate(`document.getElementById('compose-fab').click()`);
      await sleep(400);
      await x.evaluate(`document.getElementById('compose-note-btn').click()`);
      await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent === 'Resume draft')`, 10000);
      await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Resume draft').click()`);
      await x.waitFor(QUOTED, 10000);
    };
    // A record an app keeps can be quoted, but there is nothing in it to answer.
    await resume('nostr:' + NT.nip19.naddrEncode({ kind: 31890, pubkey: x.bea, identifier: 'feed', relays: [] }));
    await sleep(300);
    assert.equal(await x.evaluate(`!!document.querySelector('.mode-switch-btn')`), false);

    await resume('nostr:' + nevent);
    await x.waitFor(`!!document.querySelector('.quote-block .mode-switch-btn')`, 8000);
    // Only looked at: the post is not copied into the draft until it is needed.
    assert.deepEqual((await drafts(x))[x.me].media, [{ quote: 'nostr:' + nevent }]);
    if (SHOTS) for (const width of [390, 320]) await x.screenshot(path.join(SHOTS, `pasted-panel-${width}.png`), { width, height: 760 });
    await flip(x, 'Reply instead');
    await x.waitFor(`${ANSWERED} && ${words} === 'Pasted'`, 10000);
    all = await drafts(x);
    assert.equal(all[slot].replyTo.id, note.id);
    assert.deepEqual(all[slot].media, []);
    assert.equal(all[x.me], undefined);
    await flip(x, 'Quote instead');
    await x.waitFor(`${QUOTED} && ${words} === 'Pasted'`, 10000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('in a tab: a quote pasted into a note becomes a reply, and posts as one', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
    const ref = 'nostr:' + NT.nip19.noteEncode(note.id); // no author, no kind: all of it comes from the lookup
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} });
    await x.evaluate(`void chrome.tabs.create({ url: chrome.runtime.getURL('compose.html') })`);
    const hit = await until(async () => (await x.targets()).find((g) => g.type === 'page' && String(g.url).includes('/compose.html')), 'the tab');
    const tab = await x.attachTarget(hit.targetId);
    await tab.waitFor(`!!document.querySelector('.compose-editor')`, 15000);
    await typeIn(tab, 'Save me a slice');
    await tab.evaluate(`(() => {
      const ed = document.querySelector('.compose-editor'); ed.focus();
      getSelection().selectAllChildren(ed); getSelection().collapseToEnd();
      const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(ref)});
      ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await tab.waitFor(QUOTED, 10000);
    if (SHOTS) for (const width of [1000, 390, 320]) {
      await tab.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 2, mobile: false });
      await sleep(500);
      fs.writeFileSync(path.join(SHOTS, `pasted-tab-${width}.png`), Buffer.from((await tab.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
    await flip(tab, 'Reply instead');
    await tab.waitFor(`${ANSWERED} && ${words} === 'Save me a slice' && document.getElementById('compose-post').textContent === 'Reply'`, 8000);
    await tab.evaluate(`document.getElementById('compose-post').click()`);
    const go = `[...document.querySelectorAll('#compose-countdown button')].find((b) => / now$/.test(b.textContent))`;
    await tab.waitFor(`!!${go}`, 10000);
    await tab.evaluate(`${go}.click()`);
    const sent = await until(() => x.relay.events.find((e) => e.pubkey === x.me && e.kind === 1), 'the reply');
    assert.equal(sent.content, 'Save me a slice');
    assert.ok(sent.tags.some((g) => g[0] === 'e' && g[1] === note.id), 'it is not a reply');
    assert.ok(sent.tags.some((g) => g[0] === 'p' && g[1] === note.pubkey), 'its author is not told');
    assert.equal(sent.tags.some((g) => g[0] === 'q'), false);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the switch keeps away from Show more, at one size, in a quote and in a reply', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend? '.repeat(16) }, 'bea');
    const post = { id: note.id, pubkey: note.pubkey, kind: 1, tags: [], content: note.content };
    const quote = 'nostr:' + NT.nip19.neventEncode({ id: note.id, author: x.bea, kind: 1, relays: [] });
    const links = (p) => p.evaluate(`(() => {
      const foot = document.querySelector('.reply-target-foot'), f = foot.getBoundingClientRect();
      return { room: f.width, over: foot.scrollWidth - foot.clientWidth, links: [...foot.children].map((e) => { const r = e.getBoundingClientRect(); return { cls: e.className, size: getComputedStyle(e).fontSize, left: Math.round(r.left - f.left), right: Math.round(f.right - r.right), top: Math.round(r.top - f.top) }; }) };
    })()`);
    // A screenshot sets the width, and draws the frame Show more waits for on a hidden page.
    const at = async (p, width, name) => {
      const file = path.join(SHOTS || os.tmpdir(), `row-${name}-${width}.png`);
      await p.screenshot(file, { width, height: 900 });
      await sleep(300);
      await p.screenshot(file, { width, height: 900 });
      if (!SHOTS) fs.rmSync(file, { force: true });
      assert.equal(await p.evaluate('innerWidth'), width);
      return links(p);
    };
    const apart = (got, size) => {
      const [more, sw] = got.links;
      assert.deepEqual([more.cls, sw.cls], ['show-toggle', 'mode-switch-btn'], JSON.stringify(got));
      assert.equal(more.left, 0);
      assert.ok(got.over <= 0, 'the row is cut: ' + JSON.stringify(got));
      assert.deepEqual([...new Set(got.links.map((l) => l.size))], [size]);
      return sw;
    };
    // A reply in the panel has the link to the thread as well: the switch is midway.
    await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify('https://client.example/' + quote.slice(6))}, quote: false, windowId: null, at: Date.now() } }).then(() => true)`);
    await x.reload();
    await x.waitFor(`!!document.querySelector('#modal .reply-target-open')`, 20000);
    for (const width of [390, 360, 320]) {
      const got = await at(x, width, 'panel-reply');
      const sw = apart(got, '12px');
      // The whole label where the three fit on one line, and Open with the same name where not.
      const open = got.links[2];
      assert.equal(open.right, 0);
      assert.equal(open.cls.includes('is-short'), width < 360, JSON.stringify(got));
      assert.ok(Math.abs(open.top - sw.top) < 8, 'the row wraps at ' + width + ': ' + JSON.stringify(got));
      assert.equal(await x.evaluate(`document.querySelector('.reply-target-open').getAttribute('aria-label')`), 'Open in Jumble');
    }
    // Longer words, as in German: Open, and then the arrow alone, leaves them the room.
    await x.evaluate(`(() => { document.querySelector('.show-toggle').textContent = 'Mehr'; document.querySelector('.mode-switch-btn').textContent = 'Stattdessen zitieren'; document.querySelector('.open-in-words').textContent = 'Öffnen in '; document.querySelector('.open-in-short').textContent = 'Öffnen'; })()`);
    for (const width of [360, 320]) {
      const got = await at(x, width, 'panel-reply-long');
      const sw = apart(got, '12px');
      assert.equal(got.links[2].cls.split(' ')[1], width === 360 ? 'is-short' : 'is-icon', JSON.stringify(got));
      assert.ok(Math.abs(got.links[2].top - sw.top) < 8, JSON.stringify(got));
    }
    // Where even the arrow does not fit, the link keeps its words, on a line of its own.
    await x.evaluate(`document.querySelector('.mode-switch-btn').textContent = 'Stattdessen lieber zitieren, bitte'`);
    const full = (await at(x, 320, 'panel-reply-full')).links;
    assert.deepEqual([/is-/.test(full[2].cls), full[2].top > full[1].top + 8], [false, true], JSON.stringify(full));
    await x.evaluate(`document.querySelector('.mode-switch-btn').textContent = 'Quote instead'`);
    await flip(x, 'Quote instead');
    await x.waitFor(`!!document.querySelector('.quote-block .mode-switch-btn')`, 10000);
    for (const width of [390, 320]) assert.equal(apart(await at(x, width, 'panel-quote'), '12px').right, 0);
    // More opens it and Less shuts it, and the triangle turns with the word.
    const fold = () => x.evaluate(`(() => { const b = document.querySelector('.quote-block .show-toggle'); return [b.textContent, b.getAttribute('aria-expanded'), getComputedStyle(b, '::after').clipPath]; })()`);
    const shut = await fold();
    assert.deepEqual(shut.slice(0, 2), ['More', 'false']);
    await x.evaluate(`document.querySelector('.quote-block .show-toggle').click()`);
    const opened = await fold();
    assert.deepEqual(opened.slice(0, 2), ['Less', 'true']);
    assert.notEqual(opened[2], shut[2], 'the triangle did not turn');
    apart(await at(x, 360, 'panel-quote-open'), '12px');

    await x.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: { text: '', media: [{ quote, post }], savedAt: 5 } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await until(() => tab.evaluate(`!!document.querySelector('.quote-block .show-toggle') && !!document.querySelector('.quote-block .mode-switch-btn')`), 'the quote');
    for (const width of [1000, 320]) assert.equal(apart(await at(tab, width, 'tab-quote'), '14px').right, 0);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a reply that quotes another post offers no switch until that quote is gone', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const note = x.put({ kind: 1, created_at: now - 300, tags: [], content: 'Does anyone want sourdough this weekend?' }, 'bea');
    const other = x.put({ kind: 1, created_at: now - 200, tags: [], content: 'Rye is better.' }, 'bea');
    const ref = NT.nip19.neventEncode({ id: note.id, author: x.bea, kind: 1, relays: [] });
    const post = { id: note.id, pubkey: note.pubkey, kind: 1, tags: [], content: note.content };
    const offers = (p) => p.evaluate(`[...document.querySelectorAll('.mode-switch-btn')].filter((b) => b.offsetWidth).map((b) => b.textContent)`);
    const check = async (p, where) => {
      await p.waitFor(`!!document.querySelector('.compose-editor') && !!document.querySelector('.reply-target:not(.quote-block) .mode-switch-btn')`, 20000);
      assert.deepEqual(await offers(p), ['Quote instead'], where);
      await p.evaluate(`(() => {
        const ed = document.querySelector('.compose-editor'); ed.focus();
        const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(NT.nip19.noteEncode(other.id))});
        ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);
      await p.waitFor(`(document.querySelector('.quote-block') || {}).textContent?.includes('Rye is better')`, 10000);
      assert.deepEqual(await offers(p), [], where + ': a switch is offered beside a pasted quote');
      if (SHOTS && p.screenshot) await p.screenshot(path.join(SHOTS, `reply-and-quote-${where}.png`), { width: where === 'panel' ? 360 : 900, height: 900 });
    };
    const removeQuote = async (p, where) => {
      const trash = `document.querySelector('.quote-block .quote-block-actions').children[1]`;
      await p.evaluate(`${trash}.click(); ${trash}.click()`);
      await p.waitFor(`!document.querySelector('.quote-block')`, 5000);
      assert.deepEqual(await offers(p), ['Quote instead'], where + ': the switch did not come back');
    };
    await x.evaluate(`chrome.storage.session.set({ sidecar_reply_request: { text: ${JSON.stringify('https://client.example/' + ref)}, quote: false, windowId: null, at: Date.now() } }).then(() => true)`);
    await x.reload();
    await check(x, 'panel');
    await removeQuote(x, 'panel');
    await escape(x);
    await sleep(400);

    // A saved draft with both comes back the same way.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me + '|r:' + note.id]: { text: 'Hm', media: [{ quote: 'nostr:' + NT.nip19.noteEncode(other.id) }], replyTo: post, savedAt: 5 } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html?reply=${note.id}`);
    await until(() => tab.evaluate(`(document.querySelector('.quote-block') || {}).textContent?.includes('Rye is better') && !!document.querySelector('#compose-reply-target .mode-switch-btn')`), 'the tab');
    assert.deepEqual(await offers(tab), []);
    if (SHOTS) await tab.screenshot(path.join(SHOTS, 'reply-and-quote-tab.png'), { width: 900, height: 900 });
    await tab.evaluate(`(() => { const b = document.querySelector('.quote-block .quote-block-actions').children[1]; b.click(); b.click(); })()`);
    await until(() => tab.evaluate(`!document.querySelector('.quote-block')`), 'the quote to go');
    assert.deepEqual(await offers(tab), ['Quote instead']);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
