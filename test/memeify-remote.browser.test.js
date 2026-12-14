'use strict';

// MEMEIFY ON A LINKED PICTURE, IN THE REAL EXTENSION. A pasted image URL wears the Memeify
// pill and its row in the attachments list carries the button. Opening it reads the link's
// bytes (served here by a fetch stub, so nothing leaves the machine) and keeps nothing:
// Cancel leaves the link as it was. Apply turns the slot into a staged picture, the
// fetched original kept beside the edit and the description kept, and Post uploads the
// edit once, in place of the link. Reset makes it the link again and uploads nothing. An
// animated GIF link stays animated, and a link that is not a picture says so and stays.
//
// MEME_SHOTS=<dir> writes screenshots for visual inspection.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const SHOTS = process.env.MEME_SHOTS || '';
const BLOSSOM = 'https://blossom.test';
const PIC = 'https://pics.example/cat.png';
const ANIM = 'https://pics.example/party.gif';
const SVG = 'https://pics.example/logo.png'; // an SVG behind a .png name
const GONE = 'https://pics.example/gone.png';

// Uploads to the Blossom server are recorded; the link's bytes are drawn in the page; every
// other outside request is recorded and refused.
const STUB = `(() => {
  if (window.__stubbed) return true;
  window.__stubbed = true; window.__uploads = []; window.__external = []; window.__picReads = [];
  const real = window.fetch.bind(window);
  const png = async () => {
    const c = new OffscreenCanvas(640, 480); const g = c.getContext('2d');
    g.fillStyle = '#243447'; g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#e07a5f'; g.beginPath(); g.arc(320, 240, 110, 0, 7); g.fill();
    return c.convertToBlob({ type: 'image/png' });
  };
  const gif = () => {
    const w = 280, h = 220;
    const frame = (r, gg, b, delayMs) => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < rgba.length; i += 4) { rgba[i] = r; rgba[i + 1] = gg; rgba[i + 2] = b; rgba[i + 3] = 255; }
      return { rgba, delayMs };
    };
    return new Blob([window.SidecarMemeify.encodeGif({ width: w, height: h, loopCount: 0, frames: [frame(28, 52, 84, 80), frame(74, 38, 66, 120), frame(32, 74, 62, 160)] })], { type: 'image/gif' });
  };
  window.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url === '${BLOSSOM}/upload') {
      const buf = await new Response(init.body).arrayBuffer();
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
      window.__uploads.push({ hex, bytes: buf.byteLength });
      return new Response(JSON.stringify({ url: '${BLOSSOM}/' + hex + '.jpg', sha256: hex }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith('https://pics.example/')) {
      window.__picReads.push({ url, credentials: init && init.credentials, referrerPolicy: init && init.referrerPolicy });
      if (url === '${PIC}') return new Response(await png(), { status: 200, headers: { 'content-type': 'image/png' } });
      if (url === '${ANIM}') return new Response(gif(), { status: 200, headers: { 'content-type': 'image/gif' } });
      if (url === '${SVG}') return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>', { status: 200, headers: { 'content-type': 'image/png' } });
      return new Response('', { status: 404 });
    }
    if (/^https?:/i.test(url) && !/^https?:\\/\\/127\\.0\\.0\\.1/.test(url)) {
      window.__external.push(url);
      return new Response('', { status: 404 });
    }
    return real(input, init);
  };
  return true;
})()`;

const STORED = `new Promise((res) => {
  const r = indexedDB.open('sidecar-staged-media', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
  r.onsuccess = () => {
    const q = r.result.transaction('files').objectStore('files').getAll();
    q.onsuccess = async () => {
      const hashOf = async (b) => (b ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((v) => v.toString(16).padStart(2, '0')).join('') : '');
      const out = [];
      for (const x of q.result) {
        out.push({
          id: x.id, mime: x.mime, name: x.name, hasOriginal: !!x.originalBlob, originalMime: x.originalMime || '',
          blobHash: await hashOf(x.blob), boxes: x.meme && Array.isArray(x.meme.boxes) ? x.meme.boxes.length : 0,
          frames: x.blob && x.mime === 'image/gif' ? window.SidecarMemeify.decodeGif(new Uint8Array(await x.blob.arrayBuffer())).frames.length : 0,
        });
      }
      res(out);
    };
  };
})`;

const setVal = (sel, val) => `(() => {
  const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false;
  e.value = ${JSON.stringify(val)};
  e.dispatchEvent(new Event('input', { bubbles: true }));
  e.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;
const click = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`;
const clickText = (sel, text) => `(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)}); if (!e) return false; e.click(); return true; })()`;

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('timed out');
}

async function pasteAndAttach(tab, ED, url) {
  await tab.evaluate(`document.querySelector('${ED}').focus()`);
  await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(url)}], { type: 'text/plain' }) })]); })()`);
  await tab.press('v', { meta: true, commands: ['paste'] });
  await until(() => tab.evaluate(`(() => { const r = [...document.querySelectorAll('.attach-row')].find((x) => !x.classList.contains('hidden')); return !!(r && r.querySelector('.attach-accept')); })()`));
  await tab.evaluate(`[...document.querySelectorAll('.attach-row')].find((x) => !x.classList.contains('hidden')).querySelector('.attach-accept').click()`);
}

async function boot(x) {
  x.put({ kind: 10063, created_at: Math.floor(Date.now() / 1000) - 60, tags: [['server', BLOSSOM]], content: '' }, 'me');
  await x.reload();
}

test('panel composer: a pasted image link memeifies lazily — Cancel keeps the link, Apply stages it, Post uploads the edit once', opts, async (t) => {
  let x;
  try { x = await startExtension({ settings: { noteCountdown: false } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await boot(x);
    const ED = '#modal .compose-editor';
    const tab = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await tab.viewport({ width: 380, height: 820, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
    await sleep(1500);
    await tab.evaluate(STUB);
    await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(600);
    await tab.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1200);
    await tab.evaluate(clickText('#modal button', 'Start fresh'));
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}')`)); i++) await sleep(250);

    await pasteAndAttach(tab, ED, PIC);
    await until(() => tab.evaluate(`document.querySelectorAll('#modal .compose-thumb').length === 1`));
    assert.equal(await tab.evaluate(`!!document.querySelector('#modal .compose-thumb .compose-thumb-meme')`), true, 'the link wears the Memeify pill');
    assert.equal(await tab.evaluate(`window.__picReads.length`), 0, 'nothing is read until Memeify is asked for');

    // A description first: Memeify must carry it to the staged picture.
    assert.ok(await tab.evaluate(click('#modal .compose-thumb-alt')));
    await until(() => tab.evaluate(`!!document.querySelector('#modal .compose-alt-text')`));
    assert.ok(await tab.evaluate(setVal('#modal .compose-alt-text', 'A coral sun on slate')));

    // Open, then Cancel: the link stays, nothing is kept.
    assert.ok(await tab.evaluate(click('#modal .compose-thumb-meme')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-box')`));
    const read = await tab.evaluate(`window.__picReads[0]`);
    assert.deepEqual(read, { url: PIC, credentials: 'omit', referrerPolicy: 'no-referrer' });
    assert.ok(await tab.evaluate(clickText('.meme-overlay button', 'Cancel')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`));
    assert.deepEqual(await tab.evaluate(STORED), [], 'Cancel keeps nothing in this browser');
    assert.equal(await tab.evaluate(`!!document.querySelector('#modal .compose-thumb-alt.has-alt')`), true, 'the description was kept');

    // The row in the attachments list carries the button too.
    assert.ok(await tab.evaluate(click('#modal .compose-media-toggle')));
    await until(() => tab.evaluate(`!!document.querySelector('#modal .compose-media-drawer:not(.hidden) .compose-media-meme')`));
    const rowOrder = await tab.evaluate(`[...document.querySelector('#modal .compose-media-drawer:not(.hidden) .compose-media-row').children].map((e) => e.className)`);
    assert.deepEqual(rowOrder, ['compose-media-url', 'compose-media-meme', 'compose-media-copy'], 'Memeify sits before the copy button');

    // Open from the row, caption, Apply: staged, the original kept, the description kept.
    assert.ok(await tab.evaluate(click('#modal .compose-media-drawer:not(.hidden) .compose-media-meme')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-box')`));
    assert.ok(await tab.evaluate(setVal('.meme-text-input', 'LINKS CAN MEME NOW')));
    assert.ok(await tab.evaluate(click('.meme-apply-btn')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`));
    await until(() => tab.evaluate(`!!document.querySelector('#modal .compose-thumb-meme.has-meme')`));
    const stored = await tab.evaluate(STORED);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].hasOriginal, true, 'the fetched picture is kept as the original');
    assert.equal(stored[0].originalMime, 'image/png');
    assert.equal(stored[0].boxes, 1);
    assert.equal(stored[0].name, 'cat.jpg', 'named for its link');
    assert.equal(await tab.evaluate(`!!document.querySelector('#modal .compose-thumb-alt.has-alt')`), true, 'the description rode along');
    assert.equal(await tab.evaluate('window.__uploads.length'), 0, 'Apply uploads nothing');
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot(path.join(SHOTS, 'remote-meme-panel-applied.png')); }

    // Post: the edit goes up once and replaces the link; the description goes out with it.
    await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.textContent = 'Linked meme'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await tab.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.pubkey === x.me && e.content.startsWith('Linked meme')));
    const ups = await tab.evaluate('window.__uploads');
    assert.equal(ups.length, 1, 'uploaded once at Post');
    assert.equal(ups[0].hex, stored[0].blobHash, 'the edit went up, not the original');
    assert.ok(note.content.includes(BLOSSOM + '/' + stored[0].blobHash + '.jpg'));
    assert.ok(!note.content.includes(PIC), 'the original link is not posted');
    const imeta = note.tags.find((tg) => tg[0] === 'imeta');
    assert.ok(imeta && imeta.includes('alt A coral sun on slate'), 'the description went out: ' + JSON.stringify(imeta));
    assert.deepEqual(await tab.evaluate('window.__external'), []);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('full-size composer: Reset brings the link back, an animated GIF link stays animated, and a non-picture link says so', opts, async (t) => {
  let x;
  try { x = await startExtension({ settings: { noteCountdown: false } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await boot(x);
    const ED = '.compose-editor';
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 860, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(600);
    await tab.evaluate(STUB);

    // Apply, then Reset: the link again, nothing kept, nothing uploaded.
    await pasteAndAttach(tab, ED, PIC);
    await until(() => tab.evaluate(`document.querySelectorAll('.compose-thumb .compose-thumb-meme').length === 1`));
    assert.ok(await tab.evaluate(click('.compose-thumb-meme')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-box')`));
    assert.ok(await tab.evaluate(setVal('.meme-text-input', 'TOP TEXT')));
    assert.ok(await tab.evaluate(click('.meme-apply-btn')));
    await until(() => tab.evaluate(`!!document.querySelector('.compose-thumb-meme.has-meme')`));
    assert.equal((await tab.evaluate(STORED)).length, 1);
    assert.ok(await tab.evaluate(click('.compose-thumb-meme')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-reset-btn:not(.hidden)')`));
    assert.ok(await tab.evaluate(click('.meme-reset-btn')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`));
    await until(() => tab.evaluate(`!document.querySelector('.compose-thumb-meme.has-meme')`));
    assert.deepEqual(await tab.evaluate(STORED), [], 'Reset discards the kept copy');
    assert.equal(await tab.evaluate(`!!document.querySelector('.compose-thumb .compose-thumb-meme')`), true, 'the link can be memeified again');
    assert.equal(await tab.evaluate('window.__uploads.length'), 0, 'Reset uploads nothing');

    // An animated GIF link: the edit is still a multi-frame GIF.
    await pasteAndAttach(tab, ED, ANIM);
    await until(() => tab.evaluate(`document.querySelectorAll('.compose-thumb .compose-thumb-meme').length === 2`));
    assert.ok(await tab.evaluate(`(() => { document.querySelectorAll('.compose-thumb .compose-thumb-meme')[1].click(); return true; })()`));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-box')`));
    assert.ok(await tab.evaluate(setVal('.meme-text-input', 'STILL MOVING')));
    assert.ok(await tab.evaluate(click('.meme-apply-btn')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`), 30000);
    const gifRec = (await tab.evaluate(STORED)).find((r) => r.mime === 'image/gif');
    assert.ok(gifRec, 'the edited GIF is kept');
    assert.ok(gifRec.frames > 1, 'the edit is animated: ' + gifRec.frames + ' frames');
    assert.equal(gifRec.originalMime, 'image/gif');

    // An SVG behind a .png name, and a dead link: each says why and stays a link.
    for (const [url, msg] of [[SVG, 'Only JPEG, PNG, WebP, and GIF images can be edited.'], [GONE, 'Could not load this image for editing.']]) {
      const before = await tab.evaluate(`document.querySelectorAll('.compose-thumb').length`);
      await pasteAndAttach(tab, ED, url);
      await until(() => tab.evaluate(`document.querySelectorAll('.compose-thumb').length === ${before + 1}`));
      assert.ok(await tab.evaluate(`(() => { const b = [...document.querySelectorAll('.compose-thumb .compose-thumb-meme')].pop(); b.click(); return true; })()`));
      await until(() => tab.evaluate(`[...document.querySelectorAll('#toasts .toast, #toasts > *')].some((e) => e.textContent.includes(${JSON.stringify(msg)}))`));
      assert.equal(await tab.evaluate(`!!document.querySelector('.meme-overlay')`), false, 'no editor opens');
      assert.equal(await tab.evaluate(`document.querySelectorAll('.compose-thumb').length`), before + 1, 'the link stays attached');
      assert.equal(await tab.evaluate(`[...document.querySelectorAll('.compose-thumb .compose-thumb-meme')].pop().disabled`), false, 'its button is released');
    }
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot(path.join(SHOTS, 'remote-meme-tab.png')); }
    assert.equal(await tab.evaluate('window.__uploads.length'), 0);
    assert.deepEqual(await tab.evaluate('window.__external'), []);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
