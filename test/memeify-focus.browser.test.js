'use strict';

// MEMEIFY KEEPS FOCUS, AND GOES WHEN IT IS TOLD TO. The real extension in Chrome, with real
// key presses: Tab and Shift+Tab stay inside the dialog however many times they are
// pressed, focus put on the page behind it comes back, SidecarMemeify.close() closes it
// even mid-render without applying anything, and Sidecar locking takes it away rather than
// leaving it, picture and all, over the lock screen.
//
//     node --test test/memeify-focus.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const OPEN = `(async () => {
  const c = new OffscreenCanvas(400, 300); const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 400, 300);
  const blob = await c.convertToBlob({ type: 'image/png' });
  window.__applied = 0; window.__result = null;
  window.SidecarMemeify.open({ blob, mime: 'image/png', name: 'a.png', onApply: async () => { window.__applied++; } }).then((r) => { window.__result = r && r.action; });
  return true;
})()`;
const INSIDE = `(() => { const card = document.querySelector('.meme-modal'); return !!card && card.contains(document.activeElement); })()`;

test('Memeify keeps focus inside, closes on SidecarMemeify.close() mid-render, and goes when Sidecar locks', { ...opts, skip: opts.skip || (process.env.SIDECAR_BROWSER === 'firefox' && 'Chrome only') }, async (t) => {
  let x;
  try { x = await startExtension({}); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const page = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await sleep(1500);
    await page.evaluate(OPEN);
    await sleep(600);
    assert.equal(await page.evaluate(INSIDE), true, 'focus did not start inside Memeify');

    // Real Tab presses, forward then back, past both ends.
    const key = (shift) => page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0 })
      .then(() => page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0 }));
    const count = await page.evaluate(`document.querySelectorAll('.meme-modal button, .meme-modal input, .meme-modal select').length`);
    for (const shift of [false, true]) {
      for (let i = 0; i < count + 6; i++) {
        await key(shift);
        assert.equal(await page.evaluate(INSIDE), true, `${shift ? 'Shift+Tab' : 'Tab'} took focus out of Memeify after ${i + 1} presses`);
      }
    }

    // Focus put on the page behind comes back.
    await page.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((el) => !el.closest('.meme-overlay') && el.getClientRects().length); b.focus(); return true; })()`);
    assert.equal(await page.evaluate(INSIDE), true, 'focus put behind the dialog stayed there');

    // close() mid-render: Apply pressed with a caption, closed before the render comes back.
    await page.evaluate(`(() => { const i = document.querySelector('.meme-modal input[type="text"], .meme-modal textarea'); i.focus(); document.execCommand('insertText', false, 'HELLO'); return true; })()`);
    await sleep(200);
    const closed = await page.evaluate(`new Promise((done) => {
      const apply = [...document.querySelectorAll('.meme-modal button')].find((b) => b.textContent.trim() === 'Apply');
      apply.click(); window.SidecarMemeify.close();
      setTimeout(() => done(JSON.stringify({ overlay: !!document.querySelector('.meme-overlay'), applied: window.__applied, result: window.__result })), 1500); })`).then(JSON.parse);
    assert.deepEqual(closed, { overlay: false, applied: 0, result: 'cancel' }, 'close() did not close it, or the render applied after it closed');

    // Locked, it goes.
    await x.reload();
    await x.evaluate(OPEN);
    await x.waitFor(`!!document.querySelector('.meme-overlay')`, 5000);
    await x.message({ type: 'SIDECAR_LOCK' });
    await x.waitFor(`!document.getElementById('view-lock').classList.contains('hidden')`, 10000);
    await sleep(300);
    assert.equal(await x.evaluate(`!!document.querySelector('.meme-overlay')`), false, 'Memeify stayed up over the lock screen');
    assert.equal(await x.evaluate(`window.__result`), 'cancel');
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
