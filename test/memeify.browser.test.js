'use strict';

// MEMEIFY IN THE REAL EXTENSION — tests both the side panel composer and the full-size tab
// composer against the real unpacked extension, real bundled fonts, real IndexedDB staged
// store, and real canvas export.
//
// Proves:
//   - staged local images (JPEG/PNG/WebP/GIF) show Memeify on both the thumbnail and the
//     attachments drawer; remote GIF-picker URLs do not
//   - opening Memeify starts with 1 white-on-black uppercase box, lets the user type, add
//     more boxes with +, remove with ×, drag, resize, pick bundled fonts, toggle AA and ink,
//     and renders the live preview with no forced watermark
//   - Apply bakes text into a new blob without uploading anything, keeps
//     originalBlob intact for non-destructive re-edit, and Reset restores original bytes
//   - Post uploads the baked meme image (not the untouched original) once
//   - Panel -> full-size tab handoff preserves the memeified image and lets the tab edit it
//   - Zero horizontal overflow in 320px narrow panel, 360px panel, full-size tab, light
//     themes, and RTL (Arabic)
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

test('panel composer: Memeify edits non-destructively without watermarks, accepts local GIFs, and uploads baked meme on Post', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pickPhoto('#modal input[type=file]', 'scene.png', '#243447')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    // Also attach a local GIF to verify local staged GIFs get the Memeify button too.
    assert.ok(await x.evaluate(pickGif('#modal input[type=file]', 'loop.gif')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 2`);

    const thumbButtons = await x.evaluate(`[...document.querySelectorAll('#modal .compose-thumb')].map((c) => !!c.querySelector('.compose-thumb-meme'))`);
    assert.deepEqual(thumbButtons, [true, true], 'both local static PNG and local staged GIF get Memeify button');
    const pillFit = await x.evaluate(`(() => [...document.querySelectorAll('#modal .compose-thumb')].map((c) => {
      const cr = c.getBoundingClientRect();
      const b = c.querySelector('.compose-thumb-meme');
      const br = b.getBoundingClientRect();
      const mv = c.querySelector('.compose-thumb-move');
      const mr = mv ? mv.getBoundingClientRect() : null;
      const cropVis = getComputedStyle(b.querySelector('svg[data-icon="crop"]')).display !== 'none';
      const overlapsMove = mr ? !(br.right <= mr.left + 0.5 || br.left >= mr.right - 0.5) : false;
      const inside = br.left >= cr.left - 0.5 && br.right <= cr.right + 0.5 && br.bottom <= cr.bottom + 0.5;
      return { cropVis, overlapsMove, inside };
    }))()`);
    assert.deepEqual(pillFit, [
      { cropVis: true, overlapsMove: false, inside: true },
      { cropVis: true, overlapsMove: false, inside: true },
    ], 'T | crop pill fits inside 72px thumbs without overlapping reorder steppers');
    assert.equal(await x.evaluate('window.__uploads.length'), 0, 'staging never uploads');

    const beforeStored = await x.evaluate(STORED);
    const pngBefore = beforeStored.find((r) => r.name === 'scene.png');
    assert.ok(pngBefore && pngBefore.hasBlob && !pngBefore.hasOriginal);

    // Open Memeify from the thumbnail button
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box')`);

    // Default state: 1 box, AA on, Oswald selected, Reset hidden
    const initState = await x.evaluate(`(() => ({
      boxes: document.querySelectorAll('.meme-box').length,
      font: document.querySelector('.meme-font-select').value,
      caps: document.querySelector('.meme-caps-btn').getAttribute('aria-pressed'),
      white: document.querySelector('.meme-ink-white').getAttribute('aria-pressed'),
      resetHidden: document.querySelector('.meme-reset-btn').classList.contains('hidden'),
    }))()`);
    assert.deepEqual(initState, { boxes: 1, font: 'oswald', caps: 'true', white: 'true', resetHidden: true });

    // Type bottom caption, add 2nd box at top, change font & ink, add 3rd box and remove it via ×
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'WHEN THE RELAY ANSWERS')));
    assert.ok(await x.evaluate(click('.meme-add-btn')));
    await x.waitFor(`document.querySelectorAll('.meme-box').length === 2`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'FIRST TRY')));
    assert.ok(await x.evaluate(setVal('.meme-font-select', 'bangers')));
    assert.ok(await x.evaluate(click('.meme-ink-yellow')));
    assert.ok(await x.evaluate(click('.meme-ctrl-btn[title="Larger text"]')));

    // Drag the active box to upper third (1/3), dead center (0.5, 0.5), and lower third (2/3)
    // and verify alignment guides appear, lock magnetically, and hide on release.
    const dragResult = await x.evaluate(`(() => {
      const box = document.querySelector('.meme-box.is-active');
      const stage = document.querySelector('.meme-stage');
      const guides = document.querySelector('.meme-overlay-guides');
      const dot = document.querySelector('.meme-guide-dot');
      const beforeTop = parseFloat(box.style.top);
      const sr = stage.getBoundingClientRect();
      const r = box.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const snappedCount = () => document.querySelectorAll('.meme-guide-line.is-snapped').length;

      box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: cx, clientY: cy }));
      // Drag near (0.5 + 3px, 1/3 + 2px) -> should snap to both x=0.5 and y=1/3
      const targetUpperY = sr.top + sr.height / 3 + 2;
      const targetCenterX = sr.left + sr.width / 2 + 3;
      box.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: targetCenterX, clientY: targetUpperY }));
      const upperActive = guides.classList.contains('is-active');
      const upperSnapped = snappedCount();
      const upperDot = dot.classList.contains('is-snapped');

      // Drag near dead center (0.5 - 2px, 0.5 + 3px) -> should snap to (0.5, 0.5)
      box.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: sr.left + sr.width / 2 - 2, clientY: sr.top + sr.height / 2 + 3 }));
      const centerSnapped = snappedCount();
      const centerDot = dot.classList.contains('is-snapped');

      // Drag near lower third off-center horizontally -> should snap only Y (1 line)
      box.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: sr.left + sr.width * 0.28, clientY: sr.top + (sr.height * 2) / 3 - 2 }));
      const lowerSnapped = snappedCount();
      const lowerDot = dot.classList.contains('is-snapped');

      // Return near upper third centered before release so the box stays visibly moved down
      box.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: targetCenterX, clientY: targetUpperY }));
      box.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: targetCenterX, clientY: targetUpperY }));
      const hiddenAfterUp = !guides.classList.contains('is-active') && snappedCount() === 0 && !dot.classList.contains('is-snapped');
      const afterTop = parseFloat(box.style.top);
      const afterCenterY = parseFloat(box.style.top) + parseFloat(box.style.height) / 2;
      const afterCenterX = parseFloat(box.style.left) + parseFloat(box.style.width) / 2;
      return {
        beforeTop,
        afterTop,
        afterCenterX,
        afterCenterY,
        upperActive,
        upperSnapped,
        upperDot,
        centerSnapped,
        centerDot,
        lowerSnapped,
        lowerDot,
        hiddenAfterUp,
      };
    })()`);
    assert.equal(dragResult.upperActive, true, 'guides activate while dragging');
    assert.equal(dragResult.upperSnapped, 2, 'upper third + center snaps both guides');
    assert.equal(dragResult.upperDot, true, 'intersection lock dot lights when both axes snap');
    assert.equal(dragResult.centerSnapped, 2, 'dead center snaps both guides');
    assert.equal(dragResult.centerDot, true, 'dead center lights intersection lock dot');
    assert.equal(dragResult.lowerSnapped, 1, 'lower third off-center snaps horizontal guide only');
    assert.equal(dragResult.lowerDot, false, 'single-axis snap hides intersection dot');
    assert.equal(dragResult.hiddenAfterUp, true, 'guides hide cleanly on pointerup');
    assert.ok(Math.abs(dragResult.afterCenterX - 50) < 0.6, `snapped X center is 50% (got ${dragResult.afterCenterX})`);
    assert.ok(Math.abs(dragResult.afterCenterY - 33.333) < 0.6, `snapped Y center is 33.33% (got ${dragResult.afterCenterY})`);
    assert.ok(dragResult.afterTop > dragResult.beforeTop + 2, `dragging moved box down (${dragResult.beforeTop} -> ${dragResult.afterTop})`);

    // Verify the single-line text input has no spurious vertical scrollbar
    const inputScroll = await x.evaluate(`(() => {
      const ta = document.querySelector('.meme-text-input');
      return { overflowY: getComputedStyle(ta).overflowY, scrollH: ta.scrollHeight, clientH: ta.clientHeight };
    })()`);
    assert.equal(inputScroll.overflowY, 'hidden', 'short text input hides vertical scrollbar');
    assert.ok(inputScroll.scrollH <= inputScroll.clientH + 1, 'short text input fits without vertical overflow: ' + JSON.stringify(inputScroll));

    // Add up to the 5-box cap, confirm + disables at 5, test bottom-edge overhang drag, then delete the 3 extra boxes back to 2
    for (let n = 3; n <= 5; n++) {
      assert.ok(await x.evaluate(click('.meme-add-btn')));
      await x.waitFor(`document.querySelectorAll('.meme-box').length === ${n}`);
    }
    assert.equal(await x.evaluate(`document.querySelector('.meme-add-btn').disabled`), true, 'Add text disables at 5 boxes');
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'FLUSH BOTTOM')));
    const bottomDrag = await x.evaluate(`(() => {
      const box = document.querySelector('.meme-box.is-active');
      const stage = document.querySelector('.meme-stage');
      const outer = document.querySelector('.meme-stage-outer');
      const scale = box.querySelector('.meme-box-scale');
      const sr = stage.getBoundingClientRect();
      const r = box.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: cx, clientY: cy }));
      box.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: cx, clientY: sr.bottom + 40 }));
      box.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, clientX: cx, clientY: sr.bottom + 40 }));
      const afterBox = box.getBoundingClientRect();
      const afterScale = scale.getBoundingClientRect();
      const or = outer.getBoundingClientRect();
      return {
        styleBottomPct: parseFloat(box.style.top) + parseFloat(box.style.height),
        boxOverhangPx: afterBox.bottom - sr.bottom,
        scaleInsideOuter: afterScale.bottom <= or.bottom + 0.5 && afterScale.top >= or.top - 0.5,
      };
    })()`);
    assert.ok(bottomDrag.styleBottomPct > 101, `bottom caption box overhangs frame bottom (${bottomDrag.styleBottomPct}%)`);
    assert.ok(bottomDrag.boxOverhangPx > 2, `DOM box overlaps bottom edge of stage (${bottomDrag.boxOverhangPx}px)`);
    assert.equal(bottomDrag.scaleInsideOuter, true, 'scale handle remains unclipped inside .meme-stage-outer when box overhangs bottom');
    for (let n = 4; n >= 2; n--) {
      assert.ok(await x.evaluate(click('.meme-box.is-active .meme-box-x')));
      await x.waitFor(`document.querySelectorAll('.meme-box').length === ${n}`);
    }
    assert.equal(await x.evaluate(`document.querySelector('.meme-add-btn').disabled`), false, 'Add text re-enables below 5 boxes');

    // Verify zero horizontal overflow in the panel modal
    const overflow = await x.evaluate(`(() => {
      const card = document.querySelector('.meme-modal');
      return { scrollW: card.scrollWidth, clientW: card.clientWidth, over: card.scrollWidth - card.clientWidth };
    })()`);
    assert.ok(overflow.over <= 1, 'panel Memeify modal has no horizontal overflow: ' + JSON.stringify(overflow));

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await x.screenshot(path.join(SHOTS, 'panel-memeify-speakeasy.png'));
    }

    // Apply: bakes canvas locally, zero uploads
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    await x.waitFor(`!!document.querySelector('#modal .compose-thumb-meme.has-meme')`);
    assert.equal(await x.evaluate('window.__uploads.length'), 0, 'Apply never uploads');
    assert.deepEqual(await x.evaluate('window.__external'), [], 'zero external requests');

    const afterApply = await x.evaluate(STORED);
    const pngMemed = afterApply.find((r) => r.id === pngBefore.id);
    assert.ok(pngMemed.hasOriginal, 'originalBlob preserved');
    assert.equal(pngMemed.origHash, pngBefore.blobHash, 'originalBlob is byte-identical to untouched photo');
    assert.notEqual(pngMemed.blobHash, pngBefore.blobHash, 'rendered meme blob differs from original');
    assert.equal(pngMemed.boxes, 2);

    // Inspect actual baked pixels: caption pixels changed, while bottom-right corner has NO watermark
    const pixelCheck = await x.evaluate(`(async () => {
      const r = indexedDB.open('sidecar-staged-media', 1);
      const rec = await new Promise((res) => { r.onsuccess = () => { const q = r.result.transaction('files').objectStore('files').get(${JSON.stringify(pngBefore.id)}); q.onsuccess = () => res(q.result); }; });
      const origBmp = await createImageBitmap(rec.originalBlob);
      const memeBmp = await createImageBitmap(rec.blob);
      const c1 = new OffscreenCanvas(origBmp.width, origBmp.height);
      const c2 = new OffscreenCanvas(memeBmp.width, memeBmp.height);
      c1.getContext('2d').drawImage(origBmp, 0, 0);
      c2.getContext('2d').drawImage(memeBmp, 0, 0);
      const all1 = c1.getContext('2d').getImageData(0, 0, origBmp.width, origBmp.height).data;
      const all2 = c2.getContext('2d').getImageData(0, 0, memeBmp.width, memeBmp.height).data;
      let changedPixels = 0;
      for (let i = 0; i < all1.length; i += 4) {
        const diff = Math.abs(all2[i] - all1[i]) + Math.abs(all2[i + 1] - all1[i + 1]) + Math.abs(all2[i + 2] - all1[i + 2]);
        if (diff > 180) changedPixels++;
      }
      // Sample bottom-right corner where the old watermark used to sit
      const d1 = c1.getContext('2d').getImageData(origBmp.width - 110, origBmp.height - 28, 105, 24).data;
      const d2 = c2.getContext('2d').getImageData(memeBmp.width - 110, memeBmp.height - 28, 105, 24).data;
      let cornerDiff = 0;
      for (let i = 0; i < d1.length; i += 4) {
        const diff = Math.abs(d2[i] - d1[i]) + Math.abs(d2[i + 1] - d1[i + 1]) + Math.abs(d2[i + 2] - d1[i + 2]);
        if (diff > 120) cornerDiff++;
      }
      origBmp.close(); memeBmp.close();
      return { changedPixels, cornerDiff };
    })()`);
    assert.ok(pixelCheck.changedPixels > 300, `caption text pixels rendered on exported image (changedPixels=${pixelCheck.changedPixels})`);
    assert.equal(pixelCheck.cornerDiff, 0, `exported meme leaves bottom-right corner watermark-free (cornerDiff=${pixelCheck.cornerDiff})`);

    if (SHOTS) {
      await x.screenshot(path.join(SHOTS, 'panel-composer-after-apply.png'));
    }

    // Re-open via attachments drawer row button -> Reset restores original cleanly
    assert.ok(await x.evaluate(click('#modal .compose-media-toggle')));
    await x.waitFor(`!!document.querySelector('#modal .compose-media-meme.has-meme')`);
    assert.ok(await x.evaluate(click('#modal .compose-media-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-reset-btn:not(.hidden)')`);
    assert.equal(await x.evaluate(`document.querySelectorAll('.meme-box').length`), 2, 'reopening restores both boxes');
    assert.ok(await x.evaluate(click('.meme-reset-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    await x.waitFor(`!document.querySelector('#modal .compose-thumb-meme.has-meme')`);

    const afterReset = await x.evaluate(STORED);
    const pngReset = afterReset.find((r) => r.id === pngBefore.id);
    assert.equal(pngReset.blobHash, pngBefore.blobHash, 'Reset restores exact original photo bytes');
    assert.equal(pngReset.hasOriginal, false);

    // Remove the GIF, re-apply a meme on the PNG, and Post -> uploads baked meme blob
    assert.ok(await x.evaluate(`(() => { const xs = document.querySelectorAll('#modal .compose-thumb-x'); xs[1].click(); return true; })()`));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb').length === 1`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box')`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'SHIP IT')));
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    const finalMemedHash = (await x.evaluate(STORED)).find((r) => r.id === pngBefore.id).blobHash;
    assert.notEqual(finalMemedHash, pngBefore.blobHash);

    await x.evaluate(`(() => { const ed = document.querySelector('#modal .compose-editor'); ed.textContent = 'Meme note'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.pubkey === x.me && e.content.startsWith('Meme note')));
    const ups = await x.evaluate('window.__uploads');
    assert.equal(ups.length, 1, 'uploaded once at Post');
    assert.equal(ups[0].hex, finalMemedHash, 'uploaded bytes match the baked meme, not the untouched original');
    assert.ok(note.content.includes(BLOSSOM + '/' + finalMemedHash + '.jpg'));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('full-size composer + themes + narrow 320px + RTL: Memeify works and fits without overflow', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false, theme: 'par-avion' }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pickPhoto('#modal input[type=file]', 'paravion.png', '#1b4c8c')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box')`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'PAR AVION MEME')));
    await sleep(150);

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await x.screenshot(path.join(SHOTS, 'panel-320px-par-avion.png'), { width: 320, height: 740 });
    }
    const narrow = await x.evaluate(`(() => {
      const card = document.querySelector('.meme-modal');
      return { w: card.clientWidth, scrollW: card.scrollWidth, over: card.scrollWidth - card.clientWidth };
    })()`);
    assert.ok(narrow.over <= 1, 'panel Memeify modal has no horizontal overflow: ' + JSON.stringify(narrow));

    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    // Expand to full-size tab composer (`compose.html`) and verify handoff + full-size Memeify
    await x.evaluate(`(() => { window.__opened = null; chrome.tabs.create = (o) => { window.__opened = o.url; return Promise.resolve({ id: -1 }); }; return true; })()`);
    await x.evaluate(click('#modal .compose-expand'));
    const opened = await x.waitFor(`window.__opened`);
    assert.match(opened, /compose\.html/);
    const tab = await x.openPage(opened);
    await tab.viewport({ width: 1024, height: 820 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(200);
    await tab.evaluate(STUB);
    await until(() => tab.evaluate(`!!document.querySelector('#compose-thumbs .compose-thumb-meme.has-meme')`));

    // Re-open Memeify in the full-size tab and verify the box carried across from the panel!
    assert.ok(await tab.evaluate(click('#compose-thumbs .compose-thumb-meme')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-box')`));
    const tabText = await tab.evaluate(`document.querySelector('.meme-text-input').value`);
    assert.equal(tabText, 'PAR AVION MEME', 'full-size tab inherits saved meme state from panel');

    // Bottom box: long caption, right-aligned, narrowed via left side handle -> stays anchored bottom-right
    assert.ok(await tab.evaluate(setVal('.meme-text-input', "No, Neo. I'm trying to tell you that when you're ready, you won't have to")));
    assert.ok(await tab.evaluate(click('.meme-align-btn[data-align="right"]')));
    assert.equal(await tab.evaluate(`document.querySelector('.meme-align-btn[data-align="right"]').getAttribute('aria-pressed')`), 'true');
    const rightBlock = await tab.evaluate(`(() => {
      const box = document.querySelector('.meme-box.is-active');
      const handle = box.querySelector('.meme-box-w-l');
      const stage = document.querySelector('.meme-stage');
      const sr = stage.getBoundingClientRect();
      const beforeLeft = parseFloat(box.style.left);
      const beforeRight = beforeLeft + parseFloat(box.style.width);
      const hr = handle.getBoundingClientRect();
      const sx = hr.left + hr.width / 2;
      const sy = hr.top + hr.height / 2;
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: sx, clientY: sy }));
      handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: sx + sr.width * 0.44, clientY: sy }));
      handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, clientX: sx + sr.width * 0.44, clientY: sy }));
      const afterLeft = parseFloat(box.style.left);
      const afterW = parseFloat(box.style.width);
      return { beforeLeft, beforeRight, afterLeft, afterW, afterRight: afterLeft + afterW };
    })()`);
    assert.ok(rightBlock.afterW < 58, `left handle narrowed bottom-right box (w=${rightBlock.afterW}%)`);
    assert.ok(rightBlock.afterLeft > 40, `bottom-right box sits in right half (left=${rightBlock.afterLeft}%)`);
    assert.ok(Math.abs(rightBlock.afterRight - rightBlock.beforeRight) < 3, `right edge stayed anchored (${rightBlock.beforeRight}% -> ${rightBlock.afterRight}%)`);

    // Add a second box at top: left-aligned, narrowed via right side handle -> stays anchored top-left
    assert.ok(await tab.evaluate(click('.meme-add-btn')));
    await until(() => tab.evaluate(`document.querySelectorAll('.meme-box').length === 2`));
    assert.ok(await tab.evaluate(setVal('.meme-text-input', 'What are you trying to tell me? That I can dodge bullets?')));
    assert.ok(await tab.evaluate(click('.meme-align-btn[data-align="left"]')));
    const leftBlock = await tab.evaluate(`(() => {
      const box = document.querySelector('.meme-box.is-active');
      const handle = box.querySelector('.meme-box-w-r');
      const stage = document.querySelector('.meme-stage');
      const sr = stage.getBoundingClientRect();
      const beforeLeft = parseFloat(box.style.left);
      const hr = handle.getBoundingClientRect();
      const sx = hr.left + hr.width / 2;
      const sy = hr.top + hr.height / 2;
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: sx, clientY: sy }));
      handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 3, clientX: sx - sr.width * 0.44, clientY: sy }));
      handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, clientX: sx - sr.width * 0.44, clientY: sy }));
      const afterLeft = parseFloat(box.style.left);
      const afterW = parseFloat(box.style.width);
      return { beforeLeft, afterLeft, afterW, afterRight: afterLeft + afterW };
    })()`);
    assert.ok(leftBlock.afterW < 58, `right handle narrowed top-left box (w=${leftBlock.afterW}%)`);
    assert.ok(leftBlock.afterRight < 60, `top-left box sits in left half (right=${leftBlock.afterRight}%)`);
    assert.ok(Math.abs(leftBlock.afterLeft - leftBlock.beforeLeft) < 3, `left edge stayed anchored (${leftBlock.beforeLeft}% -> ${leftBlock.afterLeft}%)`);
    await sleep(150);

    const tabMetrics = await tab.evaluate(`(() => {
      const card = document.querySelector('.meme-modal');
      return { w: card.clientWidth, scrollW: card.scrollWidth, over: card.scrollWidth - card.clientWidth };
    })()`);
    assert.ok(tabMetrics.w > 450, 'full-size composer gives Memeify a wider modal: ' + JSON.stringify(tabMetrics));
    assert.ok(tabMetrics.over <= 1, 'full-size Memeify modal has no horizontal overflow');

    if (SHOTS) {
      await tab.screenshot(path.join(SHOTS, 'tab-memeify-par-avion.png'), { width: 1024, height: 820 });
      await tab.evaluate(`document.documentElement.setAttribute('data-theme', 'borealis')`);
      await sleep(100);
      await tab.screenshot(path.join(SHOTS, 'tab-memeify-borealis.png'), { width: 1024, height: 820 });
      await tab.evaluate(`document.documentElement.setAttribute('data-theme', 'ben-day')`);
      await sleep(100);
      await tab.screenshot(path.join(SHOTS, 'tab-memeify-benday.png'), { width: 1024, height: 820 });
    }

    assert.ok(await tab.evaluate(click('.meme-apply-btn')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`));
    assert.equal(await tab.evaluate('window.__uploads.length'), 0, 'tab Apply never uploads');

    // Reopen and confirm saved align & narrowed widths survived Apply
    assert.ok(await tab.evaluate(click('#compose-thumbs .compose-thumb-meme')));
    await until(() => tab.evaluate(`document.querySelectorAll('.meme-box').length === 2`));
    const reopenedAlign = await tab.evaluate(`(() => {
      const boxes = [...document.querySelectorAll('.meme-box')];
      return {
        b0Left: parseFloat(boxes[0].style.left),
        b0Width: parseFloat(boxes[0].style.width),
        b0RightPressed: document.querySelector('.meme-align-btn[data-align="right"]').getAttribute('aria-pressed'),
        b1Left: parseFloat(boxes[1].style.left),
        b1Width: parseFloat(boxes[1].style.width),
      };
    })()`);
    assert.equal(reopenedAlign.b0RightPressed, 'true', 'reopening restores box 0 right alignment');
    assert.ok(reopenedAlign.b0Width < 58 && reopenedAlign.b0Left > 40, 'reopening restores bottom-right narrowed box');
    assert.ok(reopenedAlign.b1Width < 58 && reopenedAlign.b1Left < 10, 'reopening restores top-left narrowed box');
    assert.ok(await tab.evaluate(click('.meme-modal .modal-x')));
    await until(() => tab.evaluate(`!document.querySelector('.meme-overlay')`));

    // Close the full-size tab before returning to the side panel for the RTL check.
    await tab.close();
    await sleep(300);
    await x.front();

    // Check RTL (Arabic) in panel at 360px (composeInTab off again: the pop-out above chose the tab)
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {} });
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { language: 'ar', theme: 'speakeasy', composeInTab: false } });
    await x.reload();
    await x.evaluate(STUB);
    await x.waitFor(`document.documentElement.dir === 'rtl' && !!document.querySelector('#compose-note-btn')`);
    await x.evaluate(click('#compose-note-btn'));
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`);
    assert.ok(await x.evaluate(pickPhoto('#modal input[type=file]', 'rtl.png', '#2b4162')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box')`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'ميم تجريبي')));
    await sleep(150);
    if (SHOTS) {
      await x.screenshot(path.join(SHOTS, 'panel-memeify-rtl-ar.png'), { width: 360, height: 740 });
    }
    const rtlMetrics = await x.evaluate(`(() => {
      const card = document.querySelector('.meme-modal');
      return { dir: document.documentElement.dir, title: document.querySelector('.meme-title').textContent, over: card.scrollWidth - card.clientWidth };
    })()`);
    assert.equal(rtlMetrics.dir, 'rtl');
    assert.equal(rtlMetrics.title, 'ميميفاي');
    assert.ok(rtlMetrics.over <= 1, 'RTL Memeify modal has no horizontal overflow: ' + JSON.stringify(rtlMetrics));

    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('crop & rotate: blocks <200px, auto-crops >3:1 wide/tall, and composes cleanly with text without watermarks', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);

    // 1) Image smaller than 200x200 is refused cleanly with a toast and does not open Memeify
    assert.ok(await x.evaluate(pickSizedPhoto('#modal input[type=file]', 'tiny.png', 120, 120, '#3d405b')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`(document.querySelector('#toasts')?.textContent || '').includes('200')`);
    assert.equal(await x.evaluate(`!!document.querySelector('.meme-overlay')`), false, 'modal does not mount for <200px images');

    // Remove the tiny photo
    assert.ok(await x.evaluate(click('#modal .compose-thumb-x')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 0`);

    // 2) Wide 1200x300 (4:1) banner opens straight into Crop & rotate with a valid 3:1 frame pre-fitted
    assert.ok(await x.evaluate(pickSizedPhoto('#modal input[type=file]', 'wide.png', 1200, 300, '#1b263b')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-crop-frame') && !document.querySelector('.meme-overlay-crop').classList.contains('hidden')`);

    const wideInit = await x.evaluate(`(() => {
      const stage = document.querySelector('.meme-stage');
      const card = document.querySelector('.meme-modal');
      return {
        dim: document.querySelector('.meme-dim-readout').textContent.trim(),
        hint: document.querySelector('.meme-hint').textContent.trim(),
        stageRatio: stage.clientWidth / Math.max(1, stage.clientHeight),
        over: card.scrollWidth - card.clientWidth,
      };
    })()`);
    assert.equal(wideInit.dim, '900 × 300', 'wide 4:1 banner auto-fits to 3:1 (900x300)');
    assert.ok(wideInit.hint.includes('3:1'), 'explains why crop mode opened: ' + wideInit.hint);
    assert.ok(Math.abs(wideInit.stageRatio - 4) < 0.25, 'wide preview preserves exact 4:1 aspect ratio: ' + wideInit.stageRatio);
    assert.ok(wideInit.over <= 1, 'wide crop modal has zero horizontal overflow');

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await x.screenshot(path.join(SHOTS, 'panel-crop-wide-banner.png'));
    }

    // Open More (...) presets drawer, verify tall presets that fall below 200px on 1200x300 are disabled,
    // pick 4:3 -> 400x300, confirm zero overflow & active state when collapsed
    assert.equal(await x.evaluate(`document.querySelector('.meme-preset-more').classList.contains('hidden')`), true);
    assert.ok(await x.evaluate(click('.meme-preset-more-btn')));
    await x.waitFor(`!document.querySelector('.meme-preset-more').classList.contains('hidden')`);
    const wideDisabled = await x.evaluate(`({
      p916: document.querySelector('.meme-preset-btn[data-preset="9:16"]').disabled,
      p12: document.querySelector('.meme-preset-btn[data-preset="1:2"]').disabled,
      p43: document.querySelector('.meme-preset-btn[data-preset="4:3"]').disabled,
      p169: document.querySelector('.meme-preset-btn[data-preset="16:9"]').disabled,
    })`);
    assert.deepEqual(wideDisabled, { p916: true, p12: true, p43: false, p169: false }, 'narrow tall presets grey out on 1200x300');
    assert.ok(await x.evaluate(click('.meme-preset-btn[data-preset="4:3"]')));
    await x.waitFor(`document.querySelector('.meme-dim-readout').textContent.trim() === '400 \u00d7 300'`);
    const moreMetrics = await x.evaluate(`(() => {
      const card = document.querySelector('.meme-modal');
      return {
        over: card.scrollWidth - card.clientWidth,
        expanded: document.querySelector('.meme-preset-more-btn').getAttribute('aria-expanded'),
      };
    })()`);
    assert.equal(moreMetrics.expanded, 'true');
    assert.ok(moreMetrics.over <= 1, 'expanded More presets drawer has zero horizontal overflow: ' + JSON.stringify(moreMetrics));
    assert.ok(await x.evaluate(click('.meme-preset-more-btn')));
    await x.waitFor(`document.querySelector('.meme-preset-more').classList.contains('hidden')`);
    assert.equal(await x.evaluate(`document.querySelector('.meme-preset-more-btn').classList.contains('is-active')`), true, 'More button stays highlighted while extra preset is active');

    // Pick 1:1 preset -> 300x300, rotate right 90°, verify wide presets now grey out while tall presets enable, and Apply WITHOUT adding text
    assert.ok(await x.evaluate(click('.meme-preset-btn[data-preset="1:1"]')));
    await x.waitFor(`document.querySelector('.meme-dim-readout').textContent.trim() === '300 × 300'`);
    assert.ok(await x.evaluate(click('.meme-rot-btn[title="Rotate right"]')));
    await sleep(100);
    const rotDisabled = await x.evaluate(`({
      p916: document.querySelector('.meme-preset-btn[data-preset="9:16"]').disabled,
      p12: document.querySelector('.meme-preset-btn[data-preset="1:2"]').disabled,
      p169: document.querySelector('.meme-preset-btn[data-preset="16:9"]').disabled,
      p31: document.querySelector('.meme-preset-btn[data-preset="3:1"]').disabled,
    })`);
    assert.deepEqual(rotDisabled, { p916: false, p12: false, p169: true, p31: true }, 'rotation flips which presets are disabled');
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    // Verify rendered blob is 300x300 AND has NO watermark in the bottom-right corner
    const cropOnlyCheck = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').getAll();
          q.onsuccess = () => res(q.result[0]);
        };
      });
      const bmp = await createImageBitmap(rec.blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      // Sample bottom-right corner (where watermark would be) for subtle white text pixels
      const corner = g.getImageData(bmp.width - 110, bmp.height - 32, 105, 28).data;
      let bright = 0;
      for (let i = 0; i < corner.length; i += 4) {
        if (corner[i] > 115 && corner[i + 1] > 115 && corner[i + 2] > 115) bright++;
      }
      const dims = { w: bmp.width, h: bmp.height, bright, rotate: rec.meme && rec.meme.rotate, hasCrop: !!(rec.meme && rec.meme.crop) };
      bmp.close();
      return dims;
    })()`);
    assert.equal(cropOnlyCheck.w, 300);
    assert.equal(cropOnlyCheck.h, 300);
    assert.equal(cropOnlyCheck.rotate, 90);
    assert.equal(cropOnlyCheck.hasCrop, true);
    assert.equal(cropOnlyCheck.bright, 0, 'crop/rotate-only edit leaves NO sidecar.top watermark');

    // Re-open Memeify -> returns to Crop mode with 300x300 preserved, switch to Text, add caption -> text bakes cleanly with NO watermark
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-crop-frame') && !document.querySelector('.meme-overlay-crop').classList.contains('hidden')`);
    assert.equal(await x.evaluate(`document.querySelector('.meme-dim-readout').textContent.trim()`), '300 × 300');
    assert.ok(await x.evaluate(clickText('.meme-mode-btn', 'Text')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box') && !document.querySelector('.meme-overlay-boxes').classList.contains('hidden')`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'CROPPED & ROTATED')));
    await sleep(120);
    if (SHOTS) {
      await x.screenshot(path.join(SHOTS, 'panel-crop-then-text.png'));
    }
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    const withTextCheck = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').getAll();
          q.onsuccess = () => res(q.result[0]);
        };
      });
      const bmp = await createImageBitmap(rec.blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      // Bottom caption band (around y = 0.86) should have bright white caption pixels
      const captionBand = g.getImageData(0, Math.floor(bmp.height * 0.7), bmp.width, Math.floor(bmp.height * 0.25)).data;
      let captionBright = 0;
      for (let i = 0; i < captionBand.length; i += 4) {
        if (captionBand[i] > 200 && captionBand[i + 1] > 200 && captionBand[i + 2] > 200) captionBright++;
      }
      // Very bottom-right corner strip should remain watermark-free
      const corner = g.getImageData(bmp.width - 90, bmp.height - 16, 86, 14).data;
      let cornerBright = 0;
      for (let i = 0; i < corner.length; i += 4) {
        if (corner[i] > 115 && corner[i + 1] > 115 && corner[i + 2] > 115) cornerBright++;
      }
      bmp.close();
      return { captionBright, cornerBright };
    })()`);
    assert.ok(withTextCheck.captionBright > 100, 'adding meme text bakes caption pixels: ' + withTextCheck.captionBright);
    assert.equal(withTextCheck.cornerBright, 0, 'captioned meme leaves bottom-right corner watermark-free: ' + withTextCheck.cornerBright);

    // 3) Very tall 300x1200 (1:4) image opens in Crop mode with 300x900 crop and vertical scroll stage
    assert.ok(await x.evaluate(click('#modal .compose-thumb-x')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 0`);
    assert.ok(await x.evaluate(pickSizedPhoto('#modal input[type=file]', 'tall.png', 300, 1200, '#2b4162')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-crop-frame') && !document.querySelector('.meme-overlay-crop').classList.contains('hidden')`);

    const tallInit = await x.evaluate(`(() => {
      const outer = document.querySelector('.meme-stage-outer');
      const stage = document.querySelector('.meme-stage');
      const card = document.querySelector('.meme-modal');
      return {
        dim: document.querySelector('.meme-dim-readout').textContent.trim(),
        stageW: stage.clientWidth,
        stageH: stage.clientHeight,
        ratio: stage.clientWidth / Math.max(1, stage.clientHeight),
        scrollable: outer.classList.contains('is-tall-scroll') && outer.scrollHeight > outer.clientHeight,
        over: card.scrollWidth - card.clientWidth,
      };
    })()`);
    assert.equal(tallInit.dim, '300 × 900', 'tall 1:4 image auto-fits to 1:3 (300x900)');
    assert.ok(tallInit.stageW >= 145, 'tall stage keeps usable editing width instead of crushing to a sliver: ' + tallInit.stageW);
    assert.ok(Math.abs(tallInit.ratio - 0.25) < 0.02, 'tall stage preserves exact 1:4 aspect ratio: ' + tallInit.ratio);
    assert.equal(tallInit.scrollable, true, 'tall stage scrolls vertically inside .meme-stage-outer');
    assert.ok(tallInit.over <= 1, 'tall crop modal has zero horizontal overflow');

    if (SHOTS) {
      await x.screenshot(path.join(SHOTS, 'panel-crop-tall-scroll.png'));
    }

    assert.equal(await x.evaluate('window.__uploads.length'), 0, 'none of the crop/rotate/meme edits uploaded anything');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('animated local GIFs: live preview, caption + crop + rotate, multi-frame GIF89a export, and Reset', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);

    // Build and stage a real 3-frame 280x220 animated local GIF with distinct colors & delays
    const staged = await x.evaluate(`(() => {
      const w = 280; const h = 220;
      const makeFrame = (r, g, b, delayMs) => {
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < rgba.length; i += 4) {
          rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
        }
        return { rgba, delayMs };
      };
      const bytes = window.SidecarMemeify.encodeGif({
        width: w,
        height: h,
        loopCount: 0,
        frames: [
          makeFrame(28, 52, 84, 80),
          makeFrame(74, 38, 66, 120),
          makeFrame(32, 74, 62, 160),
        ],
      });
      const f = new File([bytes], 'party.gif', { type: 'image/gif' });
      const dt = new DataTransfer(); dt.items.add(f);
      const el = document.querySelector('#modal input[type=file]');
      if (!el) return false;
      el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    assert.ok(staged);
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-thumb-meme')`), true, 'local staged GIF gets Memeify button');
    assert.equal(
      await x.evaluate(`window.SidecarCore.isMemeableSlot({ url: 'https://image.nostr.build/i/captioned.gif', mime: 'image/gif' })`),
      false,
      'remote nostr.build GIF URL is excluded from Memeify'
    );

    const beforeStored = await x.evaluate(STORED);
    assert.equal(beforeStored.length, 1);
    const gifBefore = beforeStored[0];
    assert.equal(gifBefore.mime, 'image/gif');
    assert.equal(gifBefore.name, 'party.gif');

    // Open Memeify on the animated GIF and confirm live canvas playback changes pixels across frames
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-box')`);

    const animSawDifferentFrames = await x.evaluate(`(async () => {
      const c = document.querySelector('.meme-canvas');
      const g = c.getContext('2d');
      const sample = () => {
        const d = g.getImageData(Math.floor(c.width * 0.2), Math.floor(c.height * 0.2), 1, 1).data;
        return d[0] + ',' + d[1] + ',' + d[2];
      };
      const seen = new Set([sample()]);
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 45));
        seen.add(sample());
        if (seen.size >= 2) break;
      }
      return seen.size;
    })()`);
    assert.ok(animSawDifferentFrames >= 2, 'live Memeify preview animates GIF frames (distinct samples=' + animSawDifferentFrames + ')');

    // Add caption text, switch to Crop & rotate -> 1:1 -> Rotate right 90° -> Apply
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'ANIMATED MEME')));
    assert.ok(await x.evaluate(clickText('.meme-mode-btn', 'Crop & rotate')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-crop-frame') && !document.querySelector('.meme-overlay-crop').classList.contains('hidden')`);
    assert.ok(await x.evaluate(click('.meme-preset-btn[data-preset="1:1"]')));
    await x.waitFor(`document.querySelector('.meme-dim-readout').textContent.trim() === '220 \u00d7 220'`);
    assert.ok(await x.evaluate(click('.meme-rot-btn[title="Rotate right"]')));
    await sleep(60);

    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    await x.waitFor(`!!document.querySelector('#modal .compose-thumb-meme.has-meme')`);
    assert.equal(await x.evaluate('window.__uploads.length'), 0, 'Apply never uploads');

    // Inspect the baked GIF89a blob stored in IndexedDB
    const gifResult = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').get(${JSON.stringify(gifBefore.id)});
          q.onsuccess = () => res(q.result);
        };
      });
      const bytes = new Uint8Array(await rec.blob.arrayBuffer());
      const dec = window.SidecarMemeify.decodeGif(bytes);
      const px = (f, x, y) => {
        const o = (y * dec.width + x) * 4;
        return [f.rgba[o], f.rgba[o + 1], f.rgba[o + 2]];
      };
      // Check caption band bright pixels on frame 0 and confirm bottom-right corner has NO watermark
      let captionBright = 0;
      for (let y = Math.floor(dec.height * 0.72); y < Math.floor(dec.height * 0.94); y++) {
        for (let x = 0; x < dec.width; x++) {
          const o = (y * dec.width + x) * 4;
          if (dec.frames[0].rgba[o] > 180 && dec.frames[0].rgba[o + 1] > 180 && dec.frames[0].rgba[o + 2] > 180) captionBright++;
        }
      }
      let cornerBright = 0;
      for (let y = dec.height - 14; y < dec.height; y++) {
        for (let x = dec.width - 72; x < dec.width; x++) {
          const o = (y * dec.width + x) * 4;
          if (dec.frames[0].rgba[o] > 180 && dec.frames[0].rgba[o + 1] > 180 && dec.frames[0].rgba[o + 2] > 180) cornerBright++;
        }
      }
      return {
        mime: rec.mime,
        name: rec.name,
        hasOriginal: !!rec.originalBlob,
        isGif: window.SidecarMemeify.isGifBytes(bytes),
        width: dec.width,
        height: dec.height,
        frameCount: dec.frames.length,
        delays: dec.frames.map((f) => f.delayMs),
        bg0: px(dec.frames[0], 10, 10),
        bg1: px(dec.frames[1], 10, 10),
        bg2: px(dec.frames[2], 10, 10),
        captionBright,
        cornerBright,
      };
    })()`);

    assert.equal(gifResult.mime, 'image/gif');
    assert.equal(gifResult.name, 'party.gif');
    assert.equal(gifResult.hasOriginal, true);
    assert.equal(gifResult.isGif, true);
    assert.equal(gifResult.width, 220);
    assert.equal(gifResult.height, 220);
    assert.equal(gifResult.frameCount, 3, 'all 3 animation frames preserved');
    assert.deepEqual(gifResult.delays, [80, 120, 160], 'frame delays preserved');
    assert.notDeepEqual(gifResult.bg0, gifResult.bg1, 'frame 0 and frame 1 remain distinct');
    assert.notDeepEqual(gifResult.bg1, gifResult.bg2, 'frame 1 and frame 2 remain distinct');
    assert.ok(gifResult.captionBright > 60, 'caption text baked onto animated GIF frames (captionBright=' + gifResult.captionBright + ')');
    assert.equal(gifResult.cornerBright, 0, 'animated GIF leaves bottom-right corner watermark-free (cornerBright=' + gifResult.cornerBright + ')');

    // Re-open Memeify and Reset -> restores exact original GIF bytes
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-reset-btn:not(.hidden)')`);
    assert.ok(await x.evaluate(click('.meme-reset-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    await x.waitFor(`!document.querySelector('#modal .compose-thumb-meme.has-meme')`);

    const afterReset = (await x.evaluate(STORED)).find((r) => r.id === gifBefore.id);
    assert.equal(afterReset.blobHash, gifBefore.blobHash, 'Reset restores exact untouched original GIF bytes');
    assert.equal(afterReset.hasOriginal, false);
    assert.equal(afterReset.mime, 'image/gif');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('accidental backdrop click never discards unapplied Memeify edits, while clean backdrop and explicit Cancel still close', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pickSizedPhoto('#modal input[type=file]', 'guard.png', 640, 480, '#2a3d66')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);

    // 1) Clean backdrop click closes immediately
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-text-input')`);
    assert.ok(await x.evaluate(`(() => { const b = document.querySelector('.meme-overlay'); if (!b) return false; b.click(); return true; })()`));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    // 2) Pointer drag starting inside modal and releasing on backdrop never closes even when clean
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-text-input')`);
    await x.evaluate(`(() => {
      const b = document.querySelector('.meme-overlay');
      const inp = document.querySelector('.meme-text-input');
      inp.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`);
    await sleep(80);
    assert.equal(await x.evaluate(`!!document.querySelector('.meme-overlay')`), true, 'drag release from inside modal onto backdrop stays open');

    // 3) Unapplied text elements block accidental outside click, keep text + boxes intact, and show inline hint
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'DO NOT LOSE ME')));
    assert.ok(await x.evaluate(click('.meme-add-btn')));
    await x.waitFor(`document.querySelectorAll('.meme-box').length === 2`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'SECOND LINE')));
    await sleep(60);

    await x.evaluate(`(() => {
      const b = document.querySelector('.meme-overlay');
      b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`);
    await sleep(100);

    const kept = await x.evaluate(`(() => ({
      open: !!document.querySelector('.meme-overlay'),
      boxes: document.querySelectorAll('.meme-box').length,
      val: document.querySelector('.meme-text-input')?.value || '',
      hint: document.querySelector('.meme-hint')?.textContent.trim() || '',
    }))()`);
    assert.equal(kept.open, true, 'outside click with unapplied text keeps Memeify open');
    assert.equal(kept.boxes, 2, 'all unapplied text boxes remain intact');
    assert.equal(kept.val, 'SECOND LINE', 'active text input preserves unsaved text');
    assert.equal(kept.hint, 'Apply to keep your changes, or Cancel to close.', 'inline hint points to Apply or Cancel');

    // 4) Resuming editing clears the guard notice
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'SECOND LINE EDITED')));
    await sleep(60);
    assert.equal(await x.evaluate(`document.querySelector('.meme-hint')?.textContent.trim() || ''`), '', 'typing again clears the guard hint');

    // 5) Explicit Cancel still closes cleanly
    assert.ok(await x.evaluate(clickText('.meme-foot button', 'Cancel')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Size & compression: composes with Text + Crop & rotate, supports size-only edits, fits 320px, and shrinks animated GIFs', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);

    // 1) Stage a rich 1200x800 PNG (gradient + stripes so PNG is sizable and WebP/JPEG compression saves real bytes)
    const stagedStatic = await x.evaluate(`(async () => {
      const w = 1200; const h = 800;
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#12263a');
      grad.addColorStop(0.5, '#2b5876');
      grad.addColorStop(1, '#c94b4b');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 60; i++) {
        g.fillStyle = i % 2 ? 'rgba(255,216,61,0.35)' : 'rgba(255,255,255,0.22)';
        g.beginPath();
        g.arc((i * 73) % w, (i * 59) % h, 18 + (i % 5) * 11, 0, Math.PI * 2);
        g.fill();
      }
      const blob = await c.convertToBlob({ type: 'image/png' });
      const f = new File([blob], 'photo-big.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f);
      const el = document.querySelector('#modal input[type=file]');
      if (!el) return null;
      el.files = dt.files;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { bytes: blob.size };
    })()`);
    assert.ok(stagedStatic && stagedStatic.bytes > 10000, 'staged rich 1200x800 PNG');
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);

    const beforeRec = (await x.evaluate(STORED))[0];
    assert.ok(beforeRec.mime === 'image/jpeg' || beforeRec.mime === 'image/png', 'staged static image stored');

    // Open Memeify -> zoom bar is hidden in Text mode, visible in Size mode
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-mode-btn[data-mode="size"]')`);
    assert.equal(
      await x.evaluate(`document.querySelector('.meme-zoom-bar')?.classList.contains('hidden')`),
      true,
      'zoom bar stays hidden in Text mode'
    );
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="size"]')));
    await x.waitFor(`!document.querySelector('.meme-size-pane').classList.contains('hidden')`);
    assert.equal(
      await x.evaluate(`document.querySelector('.meme-zoom-bar')?.classList.contains('hidden')`),
      false,
      'zoom bar appears in Size mode'
    );

    // Check preset states (1200 is the 1200x800 source itself; 1600 enlarges it; 800 and 600 reduce it)
    const initialSizeState = await x.evaluate(`(() => {
      const btn = (v) => document.querySelector('.meme-size-preset-btn[data-max-edge="' + v + '"]');
      const card = document.querySelector('.meme-modal');
      return {
        d1600: btn('1600')?.disabled,
        d1200: btn('1200')?.disabled,
        d800: btn('800')?.disabled,
        d600: btn('600')?.disabled,
        w: document.querySelector('.meme-size-w')?.value,
        h: document.querySelector('.meme-size-h')?.value,
        zoomLabel: document.querySelector('.meme-zoom-reset')?.textContent.trim(),
        zoomOutDisabled: document.querySelector('.meme-zoom-out')?.disabled,
        over: card.scrollWidth - card.clientWidth,
      };
    })()`);
    assert.equal(initialSizeState.d1600, false, '1600 preset enlarges a 1200px source');
    assert.equal(initialSizeState.d1200, true, '1200 preset disabled when already 1200px');
    assert.equal(initialSizeState.d800, false, '800 preset enabled');
    assert.equal(initialSizeState.d600, false, '600 preset enabled');
    assert.equal(initialSizeState.w, '1200');
    assert.equal(initialSizeState.h, '800');
    assert.equal(initialSizeState.zoomLabel, 'Fit');
    assert.equal(initialSizeState.zoomOutDisabled, true, 'zoom out disabled at Fit');
    assert.ok(initialSizeState.over <= 1, 'Size pane + zoom bar have zero horizontal overflow: ' + JSON.stringify(initialSizeState));
    assert.equal(await x.evaluate(`document.querySelector('.meme-size-w')?.max`), '2048', 'width input allows enlarging to the 2048px cap');
    assert.equal(await x.evaluate(`document.querySelector('.meme-size-double')?.classList.contains('hidden')`), true, 'no 2x for a 1200px image: doubling passes the 2048px cap');

    // The scroll wheel over a focused size leaves it alone.
    const { cdp } = await x.attachTarget((await x.targets()).find((g) => g.type === 'page' && g.url.includes('sidepanel.html')).targetId);
    await x.front(); // a hidden page takes no wheel
    for (const sel of ['.meme-size-w', '.meme-size-h']) {
      const [cx, cy, was] = await x.evaluate(`(() => { const e = document.querySelector('${sel}'); e.scrollIntoView({ block: 'center' }); e.focus(); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2, e.value]; })()`);
      for (const deltaY of [-120, 120, 120]) await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY });
      await sleep(200);
      assert.equal(await x.evaluate(`document.querySelector('${sel}').value`), was, sel + ' changed on scroll');
      await x.evaluate(`document.querySelector('${sel}').blur()`);
    }

    // Enlarge: the 1600 preset and a typed width both scale a 1200x800 source up
    assert.ok(await x.evaluate(click('.meme-size-preset-btn[data-max-edge="1600"]')));
    assert.deepEqual(await x.evaluate(`[document.querySelector('.meme-size-w')?.value, document.querySelector('.meme-size-h')?.value]`), ['1600', '1067'], '1600 preset enlarges to 1600x1067');
    assert.ok(await x.evaluate(setVal('.meme-size-w', '2400')));
    assert.deepEqual(await x.evaluate(`[document.querySelector('.meme-size-w')?.value, document.querySelector('.meme-size-h')?.value]`), ['2048', '1365'], 'a typed width past the cap clamps to 2048');

    // Pick 800px preset + WebP + 70% quality, wait for live before/after summary estimate
    assert.ok(await x.evaluate(click('.meme-size-preset-btn[data-max-edge="800"]')));
    assert.ok(await x.evaluate(click('.meme-format-btn[data-format="image/webp"]')));
    assert.ok(await x.evaluate(setVal('.meme-quality-slider', '70')));
    await x.waitFor(`(document.querySelector('.meme-size-summary')?.textContent || '').includes('\u2192') && !(document.querySelector('.meme-size-summary')?.textContent || '').includes('\u2026')`);

    const afterSizePick = await x.evaluate(`(() => ({
      w: document.querySelector('.meme-size-w')?.value,
      h: document.querySelector('.meme-size-h')?.value,
      qVal: document.querySelector('.meme-quality-val')?.textContent.trim(),
      summary: document.querySelector('.meme-size-summary')?.textContent.trim(),
      isSmaller: document.querySelector('.meme-size-summary')?.classList.contains('is-smaller'),
    }))()`);
    assert.equal(afterSizePick.w, '800');
    assert.equal(afterSizePick.h, '533');
    assert.equal(afterSizePick.qVal, '70%');
    assert.match(afterSizePick.summary, /800 × 533 · WebP ·/);
    assert.equal(afterSizePick.isSmaller, true, 'live summary highlights byte savings: ' + afterSizePick.summary);

    // Zoom in to inspect detail (+ button, drag pan, wheel zoom, reset pill, double-click toggle)
    // and confirm zoomed preview fills the ENTIRE artboard area edge-to-edge (not a tight Fit crop)
    const zoomInteraction = await x.evaluate(`(async () => {
      const outer = document.querySelector('.meme-stage-outer');
      const canvas = document.querySelector('.meme-canvas');
      const stage = document.querySelector('.meme-stage');
      const g = canvas.getContext('2d');
      const sample = () => {
        const d = g.getImageData(Math.floor(canvas.width * 0.25), Math.floor(canvas.height * 0.25), 16, 16).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] * 2 + d[i + 2] * 3;
        return sum;
      };
      const alphaAt = (px, py) => g.getImageData(px, py, 1, 1).data[3];
      const waitTick = () => new Promise((r) => setTimeout(r, 30));

      const artboardFull = outer.classList.contains('is-size-artboard')
        && stage.clientWidth >= outer.clientWidth - 2
        && stage.clientHeight >= outer.clientHeight - 2;
      const fitCornerAlpha = alphaAt(2, 2);
      const fitSample = sample();
      document.querySelector('.meme-zoom-in').click();
      document.querySelector('.meme-zoom-in').click();
      document.querySelector('.meme-zoom-in').click();
      await waitTick();
      const labelAfterPlus = document.querySelector('.meme-zoom-reset').textContent.trim();
      const zoomedSample = sample();
      const zoomedTopLeftAlpha = alphaAt(2, 2);
      const zoomedBotRightAlpha = alphaAt(canvas.width - 3, canvas.height - 3);
      const isZoomedClass = stage.classList.contains('is-zoomed');

      // Drag-pan across the zoomed preview -> sampled pixels shift cleanly
      const sr = stage.getBoundingClientRect();
      const sx = sr.left + sr.width * 0.6;
      const sy = sr.top + sr.height * 0.6;
      stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9, clientX: sx, clientY: sy }));
      stage.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 9, clientX: sx - sr.width * 0.45, clientY: sy - sr.height * 0.45 }));
      stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9, clientX: sx - sr.width * 0.45, clientY: sy - sr.height * 0.45 }));
      await waitTick();
      const pannedSample = sample();

      // Clicking readout resets to Fit
      document.querySelector('.meme-zoom-reset').click();
      await waitTick();
      const labelAfterReset = document.querySelector('.meme-zoom-reset').textContent.trim();

      // Double-click zooms in to 3×; wheel zooms further in
      stage.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: sr.left + sr.width * 0.5, clientY: sr.top + sr.height * 0.5 }));
      await waitTick();
      const labelAfterDbl = document.querySelector('.meme-zoom-reset').textContent.trim();
      stage.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: sr.left + sr.width * 0.5, clientY: sr.top + sr.height * 0.5 }));
      await waitTick();
      const labelAfterWheel = document.querySelector('.meme-zoom-reset').textContent.trim();

      return {
        artboardFull,
        fitCornerAlpha,
        zoomedTopLeftAlpha,
        zoomedBotRightAlpha,
        fitSample,
        zoomedSample,
        pannedSample,
        isZoomedClass,
        labelAfterPlus,
        labelAfterReset,
        labelAfterDbl,
        labelAfterWheel,
      };
    })()`);
    assert.equal(zoomInteraction.artboardFull, true, 'Size mode stage spans the full artboard area');
    assert.equal(zoomInteraction.fitCornerAlpha, 0, 'Fit view keeps breathing mat around fitted image');
    assert.equal(zoomInteraction.zoomedTopLeftAlpha, 255, '3× zoom expands image pixels into top-left artboard corner');
    assert.equal(zoomInteraction.zoomedBotRightAlpha, 255, '3× zoom expands image pixels into bottom-right artboard corner');
    assert.equal(zoomInteraction.labelAfterPlus, '3×', 'three zoom-in clicks step Fit -> 1.5× -> 2× -> 3×');
    assert.equal(zoomInteraction.isZoomedClass, true, 'stage gains .is-zoomed cursor state');
    assert.notEqual(zoomInteraction.zoomedSample, zoomInteraction.fitSample, 'zooming in visibly magnifies detail on canvas');
    assert.notEqual(zoomInteraction.pannedSample, zoomInteraction.zoomedSample, 'dragging zoomed preview pans across the image');
    assert.equal(zoomInteraction.labelAfterReset, 'Fit', 'clicking zoom readout resets to Fit');
    assert.equal(zoomInteraction.labelAfterDbl, '3×', 'double-clicking stage jumps straight to 3× detail zoom');
    assert.notEqual(zoomInteraction.labelAfterWheel, '3×', 'mouse wheel smoothly zooms further in');

    // Compose with Text + Crop & rotate (switching away from Size resets zoom, leaves artboard mode, & hides zoom bar)
    assert.ok(await x.evaluate(clickText('.meme-mode-btn', 'Text')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-text-input')`);
    assert.equal(
      await x.evaluate(`document.querySelector('.meme-zoom-bar')?.classList.contains('hidden')`),
      true,
      'leaving Size mode hides zoom bar'
    );
    assert.equal(
      await x.evaluate(`document.querySelector('.meme-stage-outer')?.classList.contains('is-size-artboard')`),
      false,
      'leaving Size mode restores fitted stage layout'
    );
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'RESIZED MEME')));
    assert.ok(await x.evaluate(clickText('.meme-mode-btn', 'Crop & rotate')));
    await x.waitFor(`!document.querySelector('.meme-overlay-crop').classList.contains('hidden')`);
    assert.ok(await x.evaluate(click('.meme-rot-btn[title="Rotate right"]')));
    await sleep(60);

    // Apply composed edits (Text + Rotate 90° + Size 800 + WebP 70%)
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    await x.waitFor(`!!document.querySelector('#modal .compose-thumb-meme.has-meme')`);
    assert.equal(await x.evaluate('window.__uploads.length'), 0, 'Apply never uploads');

    const composed = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').get(${JSON.stringify(beforeRec.id)});
          q.onsuccess = () => res(q.result);
        };
      });
      const bmp = await createImageBitmap(rec.blob);
      const origBmp = await createImageBitmap(rec.originalBlob);
      const out = {
        mime: rec.mime,
        name: rec.name,
        bytes: rec.blob.size,
        origBytes: rec.originalBlob.size,
        w: bmp.width,
        h: bmp.height,
        origW: origBmp.width,
        origH: origBmp.height,
        meme: rec.meme,
      };
      bmp.close(); origBmp.close();
      return out;
    })()`);
    assert.equal(composed.mime, 'image/webp');
    assert.equal(composed.name, 'photo-big.webp');
    assert.equal(composed.w, 533, 'maxEdge=800 composes cleanly with 90° rotation -> 533x800');
    assert.equal(composed.h, 800);
    assert.equal(composed.origW, 1200, 'originalBlob preserved at full 1200x800');
    assert.equal(composed.origH, 800);
    assert.ok(composed.bytes < composed.origBytes, `compressed WebP (${composed.bytes} B) smaller than original PNG (${composed.origBytes} B)`);
    assert.equal(composed.meme.rotate, 90);
    assert.equal(composed.meme.output.maxEdge, 800);
    assert.equal(composed.meme.output.format, 'image/webp');
    assert.equal(composed.meme.output.quality, 0.7);

    // Re-open Memeify -> verify caption, rotation, and Size settings all restore, then Reset -> restores original PNG
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-text-input')`);
    assert.equal(await x.evaluate(`document.querySelector('.meme-text-input').value`), 'RESIZED MEME');
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="size"]')));
    await x.waitFor(`!document.querySelector('.meme-size-pane').classList.contains('hidden')`);
    const reopenedSize = await x.evaluate(`(() => ({
      w: document.querySelector('.meme-size-w')?.value,
      h: document.querySelector('.meme-size-h')?.value,
      webpPressed: document.querySelector('.meme-format-btn[data-format="image/webp"]')?.getAttribute('aria-pressed'),
      q: document.querySelector('.meme-quality-slider')?.value,
    }))()`);
    assert.deepEqual(reopenedSize, { w: '533', h: '800', webpPressed: 'true', q: '70' });

    assert.ok(await x.evaluate(click('.meme-reset-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    await x.waitFor(`!document.querySelector('#modal .compose-thumb-meme.has-meme')`);

    // 2) Size-only edit (no text, no crop): triggers backdrop dirty guard, applies 600x400 JPEG, reopens straight into Size mode
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-mode-btn[data-mode="size"]')`);
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="size"]')));
    await x.waitFor(`!document.querySelector('.meme-size-pane').classList.contains('hidden')`);
    assert.ok(await x.evaluate(setVal('.meme-size-w', '600')));
    assert.ok(await x.evaluate(click('.meme-format-btn[data-format="image/jpeg"]')));
    assert.ok(await x.evaluate(setVal('.meme-quality-slider', '65')));
    await sleep(80);

    // Accidental outside click keeps modal open because size edits are unsaved
    await x.evaluate(`(() => {
      const b = document.querySelector('.meme-overlay');
      b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`);
    await sleep(80);
    assert.equal(await x.evaluate(`!!document.querySelector('.meme-overlay')`), true, 'unsaved size edits trigger backdrop click guard');

    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    const sizeOnlyRec = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').get(${JSON.stringify(beforeRec.id)});
          q.onsuccess = () => res(q.result);
        };
      });
      const bmp = await createImageBitmap(rec.blob);
      const out = { mime: rec.mime, name: rec.name, w: bmp.width, h: bmp.height };
      bmp.close();
      return out;
    })()`);
    assert.deepEqual(sizeOnlyRec, { mime: 'image/jpeg', name: 'photo-big.jpg', w: 600, h: 400 });

    // Reopening a size-only edit lands directly in Size mode
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay')`);
    assert.equal(
      await x.evaluate(`document.querySelector('.meme-mode-btn[data-mode="size"]').getAttribute('aria-pressed')`),
      'true',
      'reopening a size-only edit starts directly in Size mode'
    );
    assert.ok(await x.evaluate(clickText('.meme-foot button', 'Cancel')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    // 3) Animated 4-frame 480x360 GIF: 240px preset is disabled (<200px short side), 360px + 64 colors + Half FPS -> 360x270, 2 frames, preserved loop duration
    assert.ok(await x.evaluate(click('#modal .compose-thumb-x')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 0`);
    const stagedGif = await x.evaluate(`(() => {
      const w = 480; const h = 360;
      const makeFrame = (r, g, b, delayMs) => {
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < rgba.length; i += 4) {
          rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
        }
        return { rgba, delayMs };
      };
      const bytes = window.SidecarMemeify.encodeGif({
        width: w,
        height: h,
        loopCount: 0,
        frames: [
          makeFrame(30, 50, 90, 60),
          makeFrame(80, 40, 60, 70),
          makeFrame(35, 85, 65, 80),
          makeFrame(95, 70, 30, 90),
        ],
      });
      const f = new File([bytes], 'clip.gif', { type: 'image/gif' });
      const dt = new DataTransfer(); dt.items.add(f);
      const el = document.querySelector('#modal input[type=file]');
      if (!el) return false;
      el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    assert.ok(stagedGif);
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    const gifRecBefore = (await x.evaluate(STORED))[0];

    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-text-input')`);
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'SMALLER GIF')));
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="size"]')));
    await x.waitFor(`!document.querySelector('.meme-size-pane').classList.contains('hidden')`);
    assert.equal(
      await x.evaluate(`document.querySelector('.meme-size-preset-btn[data-max-edge="240"]')?.disabled`),
      true,
      '240px preset is disabled on 4:3 GIF because height would drop below 200px'
    );
    assert.equal(await x.evaluate(`document.querySelector('.meme-size-double')?.classList.contains('hidden')`), true, 'no 2x for a 480px GIF: doubling passes the 640px cap');
    assert.ok(await x.evaluate(click('.meme-size-preset-btn[data-max-edge="360"]')));
    assert.ok(await x.evaluate(click('.meme-gif-color-btn[data-colors="64"]')));
    assert.ok(await x.evaluate(click('.meme-gif-fps-btn')));
    await x.waitFor(`(document.querySelector('.meme-size-summary')?.textContent || '').includes('GIF') && (document.querySelector('.meme-size-summary')?.textContent || '').includes('\u2192')`);

    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    const gifAfter = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').get(${JSON.stringify(gifRecBefore.id)});
          q.onsuccess = () => res(q.result);
        };
      });
      const bytes = new Uint8Array(await rec.blob.arrayBuffer());
      const dec = window.SidecarMemeify.decodeGif(bytes);
      return {
        mime: rec.mime,
        name: rec.name,
        width: dec.width,
        height: dec.height,
        frameCount: dec.frames.length,
        delays: dec.frames.map((f) => f.delayMs),
        totalMs: dec.frames.reduce((s, f) => s + f.delayMs, 0),
        output: rec.meme && rec.meme.output,
      };
    })()`);
    assert.equal(gifAfter.mime, 'image/gif');
    assert.equal(gifAfter.name, 'clip.gif');
    assert.equal(gifAfter.width, 360);
    assert.equal(gifAfter.height, 270);
    assert.equal(gifAfter.frameCount, 2, 'Half FPS halves 4 frames to 2');
    assert.deepEqual(gifAfter.delays, [130, 170], 'dropped frame delays merge onto kept frames');
    assert.equal(gifAfter.totalMs, 300, 'total loop duration stays 300ms');
    assert.deepEqual(gifAfter.output, { maxEdge: 360, gifColors: 64, gifHalfFps: true });

    // 4) A small 240x200 GIF offers 2x; pressing it twice toggles back, once more and Apply renders 480x400 frames
    assert.ok(await x.evaluate(click('#modal .compose-thumb-x')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 0`);
    assert.ok(await x.evaluate(`(() => {
      const w = 240; const h = 200;
      const frame = (r, delayMs) => {
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < rgba.length; i += 4) { rgba[i] = r; rgba[i + 1] = 60; rgba[i + 2] = 90; rgba[i + 3] = 255; }
        return { rgba, delayMs };
      };
      const bytes = window.SidecarMemeify.encodeGif({ width: w, height: h, loopCount: 0, frames: [frame(30, 80), frame(200, 80)] });
      const f = new File([bytes], 'tiny.gif', { type: 'image/gif' });
      const dt = new DataTransfer(); dt.items.add(f);
      const el = document.querySelector('#modal input[type=file]');
      if (!el) return false;
      el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb img').length === 1`);
    const tinyRecBefore = (await x.evaluate(STORED))[0];
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-mode-btn[data-mode="size"]')`);
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="size"]')));
    await x.waitFor(`!document.querySelector('.meme-size-pane').classList.contains('hidden')`);
    const dims = `[document.querySelector('.meme-size-w')?.value, document.querySelector('.meme-size-h')?.value, document.querySelector('.meme-size-double')?.getAttribute('aria-pressed')]`;
    assert.equal(await x.evaluate(`document.querySelector('.meme-size-double')?.classList.contains('hidden')`), false, '2x offered for a 240px GIF');
    assert.ok(await x.evaluate(click('.meme-size-double')));
    assert.deepEqual(await x.evaluate(dims), ['480', '400', 'true'], '2x doubles to 480x400');
    assert.equal(await x.evaluate(`document.querySelector('.meme-size-preset-btn[data-max-edge="480"]')?.getAttribute('aria-pressed')`), 'false', 'the equal 480 preset stays unlit while 2x is on');
    assert.ok(await x.evaluate(click('.meme-size-double')));
    assert.deepEqual(await x.evaluate(dims), ['240', '200', 'false'], 'pressing 2x again returns to the original size');
    assert.ok(await x.evaluate(click('.meme-size-double')));
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);
    const tinyAfter = await x.evaluate(`(async () => {
      const rec = await new Promise((res) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onsuccess = () => {
          const q = r.result.transaction('files').objectStore('files').get(${JSON.stringify(tinyRecBefore.id)});
          q.onsuccess = () => res(q.result);
        };
      });
      const dec = window.SidecarMemeify.decodeGif(new Uint8Array(await rec.blob.arrayBuffer()));
      return { width: dec.width, height: dec.height, frameCount: dec.frames.length, output: rec.meme && rec.meme.output };
    })()`);
    assert.deepEqual(tinyAfter, { width: 480, height: 400, frameCount: 2, output: { maxEdge: 480 } }, 'doubled GIF renders every frame at 480x400');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});



// THE CROP HANDLES STAY ON SCREEN WITH MORE SIZES OPEN. Its two rows of ratios took height
// from a dialog with a height limit, the stage gave, and it ended up shorter than the
// picture, so a frame on the whole picture (4:3 on a 4:3 one) had its top and bottom
// handles drawn outside the stage and clipped. The picture shrinks to the room instead,
// and grows back when More sizes closes.
test('full-size Memeify: with More sizes open, every crop handle is inside the stage', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 700, scale: 1 });
    await until(() => tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`));
    await tab.evaluate(STUB);
    assert.ok(await tab.evaluate(pickSizedPhoto('input[accept="image/*,video/*"]', 'taz.png', 480, 360, '#3d405b')));
    await until(() => tab.evaluate(`!!document.querySelector('#compose-thumbs .compose-thumb-meme')`));
    assert.ok(await tab.evaluate(click('#compose-thumbs .compose-thumb-meme')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-overlay .meme-mode-btn')`));
    assert.ok(await tab.evaluate(clickText('.meme-mode-btn', 'Crop & rotate')));
    await until(() => tab.evaluate(`!!document.querySelector('.meme-crop-frame') && !document.querySelector('.meme-overlay-crop').classList.contains('hidden')`));
    // How far each handle is inside the stage's box, on its worst side; negative is clipped.
    const inside = `(() => {
      const o = document.querySelector('.meme-stage-outer').getBoundingClientRect();
      return Math.min(...[...document.querySelectorAll('.meme-crop-handle')].map((h) => {
        const r = h.getBoundingClientRect();
        return Math.min(r.left - o.left, r.top - o.top, o.right - r.right, o.bottom - r.bottom);
      }));
    })()`;
    const height = `document.querySelector('.meme-stage').getBoundingClientRect().height`;
    assert.ok(await tab.evaluate(inside) >= 0, 'a handle is clipped before More sizes opens');
    const before = await tab.evaluate(height);
    assert.ok(await tab.evaluate(click('.meme-preset-more-btn')));
    await sleep(200);
    assert.ok(await tab.evaluate(click('.meme-preset-btn[data-preset="4:3"]')));
    await sleep(200);
    assert.ok(await tab.evaluate(inside) >= 0, 'with More sizes open and 4:3 chosen, a handle is clipped: ' + await tab.evaluate(inside));
    assert.ok(await tab.evaluate(click('.meme-preset-more-btn')));
    await sleep(200);
    assert.equal(await tab.evaluate(height), before, 'the picture did not grow back when More sizes closed');
    assert.ok(await tab.evaluate(inside) >= 0);
    // At this height nothing scrolls, so the row with Apply is plain, no band behind it.
    assert.equal(await tab.evaluate(`document.querySelector('.meme-modal').classList.contains('is-overflowing')`), false);

    // A window too short for even the smallest picture: the dialog scrolls, the handles are
    // still inside, and Apply stays on screen, held at the dialog's bottom edge.
    await tab.viewport({ width: 1280, height: 420, scale: 1 });
    await tab.evaluate(`window.dispatchEvent(new Event('resize'))`);
    assert.ok(await tab.evaluate(click('.meme-preset-more-btn')));
    await sleep(300);
    assert.ok(await tab.evaluate(inside) >= 0, 'a handle is clipped in a short window');
    const short = await tab.evaluate(`(() => { const m = document.querySelector('.meme-modal'); const a = document.querySelector('.meme-apply-btn').getBoundingClientRect(); return { scrolls: m.scrollHeight > m.clientHeight, marked: m.classList.contains('is-overflowing'), applyIn: a.bottom <= m.getBoundingClientRect().bottom && a.bottom <= innerHeight }; })()`);
    assert.deepEqual(short, { scrolls: true, marked: true, applyIn: true });
  } finally { x.close(); }
});

test('Adjust: drops saturation, applies sepia tone options, keeps captions vibrant, reopens in Adjust, and fits panel width', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    // Attach a vivid cool-blue photo so grayscale and warm sepia shifts are unmistakable
    assert.ok(await x.evaluate(pickSizedPhoto('#modal input[type=file]', 'sky.png', 480, 360, '#2a7de1')));
    await x.waitFor(`!!document.querySelector('#modal .compose-thumb-meme')`);
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-mode-btn[data-mode="adjust"]')`);

    // Switch to Adjust and confirm zero horizontal overflow in the narrow side panel
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="adjust"]')));
    await x.waitFor(`!document.querySelector('.meme-adjust-tools').classList.contains('hidden')`);
    const narrow = await x.evaluate(`(() => {
      const card = document.querySelector('.meme-modal');
      return { over: card.scrollWidth - card.clientWidth, pressed: document.querySelector('.meme-mode-btn[data-mode="adjust"]').getAttribute('aria-pressed') };
    })()`);
    assert.equal(narrow.pressed, 'true');
    assert.ok(narrow.over <= 1, 'Adjust pane fits side panel without horizontal overflow: ' + narrow.over);

    // Helper: read center pixel of live preview canvas
    const sampleStage = `(() => {
      const c = document.querySelector('.meme-canvas');
      const d = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    })()`;

    const origPx = await x.evaluate(sampleStage);
    assert.ok(origPx[2] > origPx[0] + 100, 'original stage pixel is vivid blue: ' + JSON.stringify(origPx));

    // Quick B&W drops saturation all the way -> neutral grayscale
    assert.ok(await x.evaluate(click('.meme-color-quick-btn[data-adjust-quick="bw"]')));
    await sleep(120);
    const bwState = await x.evaluate(`({
      val: document.querySelector('.meme-adjust-slider[data-adjust="saturation"]').closest('.meme-adjust-row').querySelector('.meme-adjust-val').textContent,
      px: ${sampleStage},
    })`);
    assert.equal(bwState.val, '-100');
    assert.ok(Math.abs(bwState.px[0] - bwState.px[1]) <= 2 && Math.abs(bwState.px[1] - bwState.px[2]) <= 2,
      'B&W renders neutral grayscale: ' + JSON.stringify(bwState.px));

    // Reset adjustments restores the original cool blue
    assert.ok(await x.evaluate(click('.meme-color-reset')));
    await sleep(120);
    const resetPx = await x.evaluate(sampleStage);
    assert.ok(resetPx[2] > resetPx[0] + 100, 'Reset adjustments restores original blue: ' + JSON.stringify(resetPx));

    // B&W, Sepia and Invert are one look at a time: Invert over an open Sepia closes its
    // tones, and Sepia or B&W after Invert turns Invert off.
    const looks = `(() => { const p = (k) => document.querySelector('[data-adjust-quick="' + k + '"]').getAttribute('aria-pressed'); return { bw: p('bw'), sepia: p('sepia'), invert: p('invert'), tray: !document.querySelector('.meme-sepia-tray').classList.contains('hidden') }; })()`;
    assert.ok(await x.evaluate(click('[data-adjust-quick="sepia"]')));
    await sleep(120);
    assert.deepEqual(await x.evaluate(looks), { bw: 'false', sepia: 'true', invert: 'false', tray: true });
    // Sepia folds the six sliders into one row, so its tones do not push the picture away;
    // the row opens them again, and Sepia off brings them back.
    const fold = `(() => { const g = document.querySelector('.meme-adjust-grid'), b = document.querySelector('.meme-adjust-toggle'); return { sliders: !!g.getClientRects().length, row: !!b.getClientRects().length, expanded: b.getAttribute('aria-expanded') }; })()`;
    assert.deepEqual(await x.evaluate(fold), { sliders: false, row: true, expanded: 'false' }, 'Sepia left all six sliders open above its tones');
    assert.ok(await x.evaluate(click('.meme-adjust-toggle')));
    await sleep(120);
    assert.deepEqual(await x.evaluate(fold), { sliders: true, row: true, expanded: 'true' });
    assert.ok(await x.evaluate(click('[data-adjust-quick="invert"]')));
    await sleep(120);
    assert.deepEqual(await x.evaluate(looks), { bw: 'false', sepia: 'false', invert: 'true', tray: false }, 'Invert left Sepia on, its tones open');
    assert.deepEqual(await x.evaluate(fold), { sliders: true, row: false, expanded: 'true' }, 'the sliders stayed folded with Sepia off');
    assert.ok(await x.evaluate(click('[data-adjust-quick="bw"]')));
    await sleep(120);
    assert.deepEqual(await x.evaluate(looks), { bw: 'true', sepia: 'false', invert: 'false', tray: false }, 'B&W left Invert on');
    assert.ok(await x.evaluate(click('[data-adjust-quick="invert"]')));
    await sleep(120);
    assert.deepEqual(await x.evaluate(looks), { bw: 'false', sepia: 'false', invert: 'true', tray: false }, 'Invert left B&W on');
    assert.ok(await x.evaluate(click('.meme-color-reset')));
    await sleep(120);

    // Sepia opens its tones on Classic, which shifts cool blue into warm sepia (R > G > B).
    // In the panel they sit two by two: no tone is left on a line of its own.
    assert.ok(await x.evaluate(click('.meme-color-quick-btn[data-adjust-quick="sepia"]')));
    await x.waitFor(`!document.querySelector('.meme-sepia-tray').classList.contains('hidden')`);
    const rows = await x.evaluate(`(() => { const tops = [...document.querySelectorAll('.meme-tone-btn')].map((b) => Math.round(b.getBoundingClientRect().top)); const by = {}; for (const y of tops) by[y] = (by[y] || 0) + 1; return Object.values(by); })()`);
    assert.ok(rows.every((n) => n >= 2), 'a sepia tone sits alone on its line: ' + JSON.stringify(rows));
    assert.equal(await x.evaluate(`document.querySelector('.meme-tone-btn[data-sepia-tone="classic"]').getAttribute('aria-pressed')`), 'true');
    await sleep(120);
    const classicPx = await x.evaluate(sampleStage);
    assert.ok(classicPx[0] > classicPx[1] && classicPx[1] > classicPx[2],
      'Classic sepia turns cool blue warm (R > G > B): ' + JSON.stringify(classicPx));

    // Selecting Amber produces even warmer spread than Classic
    assert.ok(await x.evaluate(click('.meme-tone-btn[data-sepia-tone="warm"]')));
    await sleep(120);
    const warmPx = await x.evaluate(sampleStage);
    assert.ok(warmPx[0] > warmPx[1] && warmPx[1] > warmPx[2],
      'Amber sepia produces warm R > G > B: ' + JSON.stringify(warmPx));
    assert.ok((warmPx[0] - warmPx[2]) > (classicPx[0] - classicPx[2]),
      'Amber has wider warm R-B spread than Classic');

    // Dragging Saturation to -30 while Amber is active updates readout & keeps warm sepia
    assert.ok(await x.evaluate(setVal('.meme-adjust-slider[data-adjust="saturation"]', '-30')));
    await sleep(120);
    assert.equal(await x.evaluate(`document.querySelector('.meme-adjust-slider[data-adjust="saturation"]').closest('.meme-adjust-row').querySelector('.meme-adjust-val').textContent`), '-30');

    // Apply color-only edit, verify saved state and baked blob pixels
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    const saved = await x.evaluate(`(async () => {
      const rec = await new Promise((res, rej) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const tx = r.result.transaction('files', 'readonly');
          const q = tx.objectStore('files').getAll();
          q.onsuccess = () => res(q.result[0]);
        };
      });
      const bmp = await createImageBitmap(rec.blob);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      bmp.close();
      const px = Array.from(g.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data);
      return { adjust: rec.meme && rec.meme.adjust, px };
    })()`);
    assert.deepEqual(saved.adjust, { saturation: -30, sepia: 'warm' });
    assert.ok(saved.px[0] > saved.px[1] && saved.px[1] > saved.px[2],
      'Baked image blob carries sepia grade: ' + JSON.stringify(saved.px));

    // Reopening a photo with only adjustments opens straight into Adjust with saved settings
    assert.ok(await x.evaluate(click('#modal .compose-thumb-meme')));
    await x.waitFor(`!!document.querySelector('.meme-overlay .meme-mode-btn[data-mode="adjust"]')`);
    const reopened = await x.evaluate(`({
      adjustPressed: document.querySelector('.meme-mode-btn[data-mode="adjust"]').getAttribute('aria-pressed'),
      warmPressed: document.querySelector('.meme-tone-btn[data-sepia-tone="warm"]').getAttribute('aria-pressed'),
      sat: document.querySelector('.meme-adjust-slider[data-adjust="saturation"]').closest('.meme-adjust-row').querySelector('.meme-adjust-val').textContent,
    })`);
    assert.deepEqual(reopened, { adjustPressed: 'true', warmPressed: 'true', sat: '-30' });

    // Compose with Text (yellow caption) -> caption stays vivid yellow over sepia photo
    assert.ok(await x.evaluate(click('.meme-mode-btn[data-mode="text"]')));
    await x.waitFor(`!document.querySelector('.meme-text-input').closest('.meme-tool-pane').classList.contains('hidden')`);
    assert.ok(await x.evaluate(click('.meme-ink-yellow')));
    assert.ok(await x.evaluate(setVal('.meme-text-input', 'SEPIA VIBES')));
    await sleep(120);
    assert.ok(await x.evaluate(click('.meme-apply-btn')));
    await x.waitFor(`!document.querySelector('.meme-overlay')`);

    const composed = await x.evaluate(`(async () => {
      const rec = await new Promise((res, rej) => {
        const r = indexedDB.open('sidecar-staged-media', 1);
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const tx = r.result.transaction('files', 'readonly');
          const q = tx.objectStore('files').getAll();
          q.onsuccess = () => res(q.result[0]);
        };
      });
      const bmp = await createImageBitmap(rec.blob);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      bmp.close();
      const bgPx = Array.from(g.getImageData(c.width - 20, 20, 1, 1).data);
      const botData = g.getImageData(0, Math.floor(c.height * 0.72), c.width, Math.floor(c.height * 0.28)).data;
      let brightYellowPx = 0;
      for (let i = 0; i < botData.length; i += 4) {
        if (botData[i] > 235 && botData[i + 1] > 195 && botData[i + 2] < 95) brightYellowPx++;
      }
      return { bgPx, brightYellowPx, adjust: rec.meme && rec.meme.adjust };
    })()`);
    assert.ok(composed.bgPx[0] > composed.bgPx[1] && composed.bgPx[1] > composed.bgPx[2], 'photo background stays sepia: ' + JSON.stringify(composed.bgPx));
    assert.ok(composed.brightYellowPx > 80, 'yellow caption remains vivid and un-tinted over sepia photo: ' + composed.brightYellowPx);
    assert.deepEqual(composed.adjust, { saturation: -30, sepia: 'warm' });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

