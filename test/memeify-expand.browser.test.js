'use strict';

// MEMEIFY'S EXPAND. In the panel, Memeify has the composer's Expand in its other corner: the
// draft goes to the full-size composer with the editor open on the same picture, and the
// caption typed but not applied goes with it. The full-size composer has no such button,
// and a reload of the tab does not open the editor a second time.
//
//     node --test test/memeify-expand.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const BLOSSOM = 'https://blossom.test';

const STUB = `(() => {
  if (window.__stubbed) return true;
  window.__stubbed = true; window.__uploads = []; window.__external = [];
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url === '${BLOSSOM}/upload') {
      const buf = await new Response(init.body).arrayBuffer();
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
      window.__uploads.push({ hex, bytes: buf.byteLength, at: Date.now() });
      return new Response(JSON.stringify({ url: '${BLOSSOM}/' + hex + '.jpg', sha256: hex }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (/^https?:/i.test(url) && !/^https?:\\/\\/127\\.0\\.0\\.1/.test(url)) {
      window.__external.push(url);
      return new Response('', { status: 404 });
    }
    return real(input, init);
  };
  return true;
})()`;

// A real 640x480 photo with uniform dark slate bottom-right so watermark pixel diffs are unmistakable.
const PHOTO = (bg = '#243447') => `(async () => {
  const c = new OffscreenCanvas(640, 480); const g = c.getContext('2d');
  g.fillStyle = '${bg}'; g.fillRect(0, 0, 640, 480);
  g.fillStyle = '#e07a5f'; g.beginPath(); g.arc(320, 240, 110, 0, 7); g.fill();
  return c.convertToBlob({ type: 'image/png' });
})()`;

const pickPhoto = (input, name, bg) => `(async () => {
  const f = new File([await ${PHOTO(bg)}], ${JSON.stringify(name)}, { type: 'image/png' });
  const dt = new DataTransfer(); dt.items.add(f);
  const el = document.querySelector(${JSON.stringify(input)});
  if (!el) return false;
  el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

const pickSizedPhoto = (input, name, w, h, bg = '#1b263b') => `(async () => {
  const c = new OffscreenCanvas(${w}, ${h}); const g = c.getContext('2d');
  g.fillStyle = ${JSON.stringify(bg)}; g.fillRect(0, 0, ${w}, ${h});
  // Draw an asymmetric top-left marker so 90° rotation and crop are visually obvious.
  g.fillStyle = '#e07a5f'; g.fillRect(0, 0, Math.round(${w} * 0.25), Math.round(${h} * 0.25));
  const blob = await c.convertToBlob({ type: 'image/png' });
  const f = new File([blob], ${JSON.stringify(name)}, { type: 'image/png' });
  const dt = new DataTransfer(); dt.items.add(f);
  const el = document.querySelector(${JSON.stringify(input)});
  if (!el) return false;
  el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

// Minimal valid 1x1 GIF89a so GIF bypass can be verified in the real composer.
const pickGif = (input, name) => `(() => {
  const bytes = new Uint8Array([
    0x47,0x49,0x46,0x38,0x39,0x61,0x01,0x00,0x01,0x00,0x80,0x00,0x00,
    0x00,0x00,0x00,0xff,0xff,0xff,0x21,0xf9,0x04,0x01,0x00,0x00,0x00,0x00,
    0x2c,0x00,0x00,0x00,0x00,0x01,0x00,0x01,0x00,0x00,0x02,0x02,0x44,0x01,0x00,0x3b,
  ]);
  const f = new File([bytes], ${JSON.stringify(name)}, { type: 'image/gif' });
  const dt = new DataTransfer(); dt.items.add(f);
  const el = document.querySelector(${JSON.stringify(input)});
  if (!el) return false;
  el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

const click = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`;
const clickText = (sel, text) => `(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)}); if (!e) return false; e.click(); return true; })()`;
const setVal = (sel, val) => `(() => {
  const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false;
  e.value = ${JSON.stringify(val)};
  e.dispatchEvent(new Event('input', { bubbles: true }));
  e.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

const STORED = `new Promise((res) => {
  const r = indexedDB.open('sidecar-staged-media', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
  r.onsuccess = () => {
    const q = r.result.transaction('files').objectStore('files').getAll();
    q.onsuccess = async () => {
      const out = [];
      for (const x of q.result) {
        const hashOf = async (b) => {
          if (!b) return '';
          const buf = await b.arrayBuffer();
          return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((v) => v.toString(16).padStart(2, '0')).join('');
        };
        out.push({
          id: x.id,
          name: x.name,
          mime: x.mime,
          hasBlob: !!x.blob,
          hasOriginal: !!x.originalBlob,
          blobHash: await hashOf(x.blob),
          origHash: await hashOf(x.originalBlob),
          boxes: x.meme && Array.isArray(x.meme.boxes) ? x.meme.boxes.length : 0,
        });
      }
      res(out);
    };
  };
})`;

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('timed out');
}

async function boot(settings) {
  const x = await startExtension({ settings });
  x.put({ kind: 10063, created_at: Math.floor(Date.now() / 1000) - 60, tags: [['server', BLOSSOM]], content: '' }, 'me');
  await x.reload();
  await x.evaluate(STUB);
  return x;
}

async function openPanelComposer(x) {
  await x.evaluate(click('#compose-note-btn'));
  await sleep(600);
  await x.evaluate(clickText('#modal button', 'Start fresh'));
  await x.waitFor(`!!document.querySelector('#modal .compose-editor')`);
}

test('Memeify in the panel expands to the full-size composer with its unapplied caption', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pickPhoto('#modal input[type=file]', 'one.png', '#243447')));
    assert.ok(await x.evaluate(pickPhoto('#modal input[type=file]', 'two.png', '#3a5a40')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 2`);

    // The second picture, so the tab has to find the right one.
    assert.ok(await x.evaluate(`(() => { const b = document.querySelectorAll('#modal .compose-thumb-meme')[1]; if (!b) return false; b.click(); return true; })()`));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box')`);
    const corners = await x.evaluate(`(() => {
      const card = document.querySelector('.meme-modal').getBoundingClientRect();
      const ex = document.querySelector('.meme-modal .meme-expand');
      const cl = document.querySelector('.meme-modal .modal-x:not(.meme-expand)').getBoundingClientRect();
      if (!ex) return null;
      const er = ex.getBoundingClientRect();
      return { left: Math.round(er.left - card.left), top: Math.round(er.top - card.top), closeTop: Math.round(cl.top - card.top), name: ex.getAttribute('aria-label') };
    })()`);
    assert.ok(corners, 'no Expand in the panel\'s Memeify');
    assert.ok(corners.left <= 16, `Expand is not in the top-left corner (${corners.left}px in)`);
    assert.equal(corners.top, corners.closeTop, 'Expand and Close are not on one line');
    assert.equal(corners.name, 'Expand');

    assert.ok(await x.evaluate(setVal('.meme-text-input', 'CARRIED ACROSS')));
    await x.evaluate(`(() => { window.__opened = null; chrome.tabs.create = (o) => { window.__opened = o.url; return Promise.resolve({ id: -1 }); }; return true; })()`);
    assert.ok(await x.evaluate(click('.meme-modal .meme-expand')));
    const opened = await x.waitFor(`window.__opened`);
    assert.match(opened, /compose\.html/);
    assert.equal(await x.evaluate(`!!document.querySelector('.meme-overlay')`), false, 'Memeify stayed open in the panel');
    // Nothing was applied in the panel: the caption travels unapplied.
    assert.equal((await x.evaluate(STORED)).filter((r) => r.hasOriginal).length, 0, 'the panel applied the caption on its way out');

    const tab = await x.openPage(opened);
    await tab.viewport({ width: 1024, height: 820 });
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-box')`));
    const inTab = await tab.evaluate(`(() => ({
      text: document.querySelector('.meme-text-input').value,
      expand: !!document.querySelector('.meme-modal .meme-expand'),
      thumbs: document.querySelectorAll('#compose-thumbs .compose-thumb').length,
    }))()`);
    assert.deepEqual(inTab, { text: 'CARRIED ACROSS', expand: false, thumbs: 2 });
    // Which picture: the one being edited is the second (its sky is the second color).
    const px = await tab.evaluate(`(() => { const c = document.querySelector('.meme-modal canvas'); const g = c.getContext('2d'); const d = g.getImageData(2, 2, 1, 1).data; return [d[0], d[1], d[2]]; })()`);
    assert.deepEqual(px, [0x3a, 0x5a, 0x40], 'the tab opened Memeify on the wrong picture');

    // Applied there, it lands on that picture.
    await tab.evaluate(STUB);
    assert.ok(await tab.evaluate(clickText('.meme-modal button', 'Apply')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`));
    await until(() => tab.evaluate(`[...document.querySelectorAll('#compose-thumbs .compose-thumb-meme')].map((b) => b.classList.contains('has-meme')).join() === 'false,true'`));

    // The handoff was read once: a reload opens the draft, not the editor again.
    const left = await x.evaluate(`chrome.runtime.sendMessage({ type: 'SIDECAR_SECRET_GET', store: 'drafts' }).then((all) => Object.values(all || {}).some((d) => d && d.memeifyOpen))`);
    assert.equal(left, false, 'the handoff stayed on the draft');
    await tab.evaluate('location.reload()', { wait: false }).catch(() => {});
    await sleep(1500);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(200);
    await sleep(800);
    assert.equal(await tab.evaluate(`!!document.querySelector('.meme-overlay')`), false, 'a reload opened Memeify again');
    assert.deepEqual(x.errors, []);
  } finally { if (x) x.close(); }
});
