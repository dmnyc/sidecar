'use strict';

// MEMEIFY'S SIZE ROWS FILL THE PANE. In the panel the size presets kept the crop grid's
// empty fifth column and squeezed Original into a quarter of what was left, and the GIF
// colors and the still-image formats sat at their own widths. Each row's buttons now span
// the row, for an animated GIF and for a still picture, with no label cut off.
//
//     node --test test/memeify-size-rows.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const GIF = `(async () => { const M = window.SidecarMemeify; const W = 500, H = 270; const frames = [];
  for (let f = 0; f < 3; f++) { const c = new OffscreenCanvas(W, H); const g = c.getContext('2d'); g.fillStyle = '#556b2f'; g.fillRect(0, 0, W, H); g.fillStyle = '#eee'; g.fillRect(60 + f * 60, 90, 140, 90); frames.push({ rgba: g.getImageData(0, 0, W, H).data, delayMs: 100 }); }
  const out = M.encodeGif({ width: W, height: H, frames }); const blob = out instanceof Blob ? out : new Blob([out], { type: 'image/gif' });
  M.open({ blob, mime: 'image/gif', name: 'a.gif', onApply: async () => {} }); return true; })()`;
const PNG = `(async () => { const c = new OffscreenCanvas(1200, 800); const g = c.getContext('2d'); g.fillStyle = '#456'; g.fillRect(0, 0, 1200, 800);
  const blob = await c.convertToBlob({ type: 'image/png' }); window.SidecarMemeify.open({ blob, mime: 'image/png', name: 'a.png', onApply: async () => {} }); return true; })()`;
// Each row: its width, how far its first to last child reaches, and any button cut short.
const ROWS = `(() => [...document.querySelectorAll('.meme-size-presets, .meme-size-compress-row, .meme-format-group')].filter((e) => e.getClientRects().length).map((e) => {
  const r = e.getBoundingClientRect(); const kids = [...e.children].filter((k) => k.getClientRects().length).map((k) => k.getBoundingClientRect());
  const span = Math.max(...kids.map((k) => k.right)) - Math.min(...kids.map((k) => k.left));
  return { row: e.className.split(' ').pop(), short: Math.round(r.width - span), clipped: [...e.querySelectorAll('button')].filter((b) => b.scrollWidth > b.clientWidth + 1).length };
}))()`;

for (const [kind, src, rows] of [['an animated GIF', GIF, ['meme-size-presets', 'meme-size-compress-row']], ['a still picture', PNG, ['meme-size-presets', 'meme-format-group']]]) {
  test(`in the panel, Size's rows of buttons span the pane for ${kind}`, opts, async (t) => {
    let x;
    try { x = await startExtension({ settings: { language: 'en-XA' } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.message({ type: 'SIDECAR_SET_THEME_FOR', pubkey: x.me, theme: 'departures' });
      await x.reload(); await sleep(300);
      await x.evaluate(src);
      await x.waitFor(`!!document.querySelector('.meme-mode-btn[data-mode="size"]')`);
      await x.evaluate(`document.querySelector('.meme-mode-btn[data-mode="size"]').click()`);
      await sleep(800);
      const got = await x.evaluate(ROWS);
      assert.deepEqual(got.map((r) => r.row), rows);
      for (const r of got) {
        assert.ok(r.short <= 2, `${r.row} stops ${r.short}px short of the pane's edge`);
        assert.equal(r.clipped, 0, `${r.row} cuts a label short`);
      }
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}

// A SLIDER IS NOT A FIELD. The page's input rule gave Memeify's sliders a text field's
// padding, so in a theme that draws the track the knob stopped short of both ends: B&W's
// -100 and a +100 looked like 5 or 10 percent in from the edge.
test('Memeify\'s sliders run to their ends: no field padding around Quality, Adjust or Strength', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.message({ type: 'SIDECAR_SET_THEME_FOR', pubkey: x.me, theme: 'departures' });
    await x.reload(); await sleep(300);
    await x.evaluate(PNG);
    await x.waitFor(`!!document.querySelector('.meme-mode-btn[data-mode="adjust"]')`);
    const inset = `(() => [...document.querySelectorAll('.meme-modal input[type=range]')].map((e) => { const c = getComputedStyle(e); return { name: e.dataset.adjust || e.className, inset: parseFloat(c.paddingLeft) + parseFloat(c.paddingRight) + parseFloat(c.borderLeftWidth) + parseFloat(c.borderRightWidth) }; }))()`;
    const all = await x.evaluate(inset);
    assert.ok(all.length >= 8, 'missing sliders: ' + all.length);
    for (const s of all) assert.equal(s.inset, 0, `${s.name} is inset ${s.inset}px from its own ends`);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
