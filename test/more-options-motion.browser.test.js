'use strict';

// MORE OPTIONS ARRIVES AND LEAVES. It used to blink in and out. The popover (the full-size
// composer) fades and grows out of ⋯, the sheet (the panel) slides up from the bottom edge,
// and both go back the same way, staying in the page only as an inert, unlabeled layer until
// they are gone. With Reduce motion on, neither moves: open is open, closed is gone.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

// Clicks ⋯ and reads the menu in the same task, before a frame has run: the state a
// transition starts from.
const OPEN_AND_READ = (scope) => `(() => {
  document.querySelector('${scope} .compose-more-btn').click();
  const layer = document.querySelector('.compose-more-layer');
  const s = getComputedStyle(layer.querySelector('.compose-more-surface'));
  return { sheet: layer.classList.contains('is-sheet'), opacity: Number(s.opacity), transform: s.transform };
})()`;
const SETTLED = `(() => {
  const layers = document.querySelectorAll('.compose-more-layer');
  const surface = document.querySelector('.compose-more-surface');
  const s = surface && getComputedStyle(surface);
  return { layers: layers.length, opacity: s ? Number(s.opacity) : null, transform: s ? s.transform : null };
})()`;
const ESCAPE_AND_READ = `(() => {
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const layer = document.querySelector('.compose-more-layer');
  if (!layer) return { present: false };
  const surface = layer.querySelector('.compose-more-surface');
  return {
    present: true,
    closing: layer.classList.contains('is-closing'),
    inert: layer.inert,
    dialog: surface.getAttribute('role'),
    clicksThrough: getComputedStyle(layer).pointerEvents === 'none',
  };
})()`;

async function checkMotion(page, scope, { sheet }) {
  const start = await page.evaluate(OPEN_AND_READ(scope));
  assert.equal(start.sheet, sheet);
  if (sheet) {
    assert.notEqual(start.transform, 'none', 'the sheet did not start below its place');
  } else {
    assert.ok(start.opacity < 0.5, `the popover started at opacity ${start.opacity}`);
    assert.notEqual(start.transform, 'none', 'the popover did not start small');
  }
  await sleep(450);
  assert.deepEqual(await page.evaluate(SETTLED), { layers: 1, opacity: 1, transform: 'none' });

  const leaving = await page.evaluate(ESCAPE_AND_READ);
  assert.deepEqual(leaving, { present: true, closing: true, inert: true, dialog: null, clicksThrough: true });
  await sleep(450);
  assert.equal((await page.evaluate(SETTLED)).layers, 0, 'the closed menu stayed in the page');

  // Reduce motion: in place at once, and gone at once.
  await page.evaluate(`document.documentElement.classList.add('reduce-balance-motion')`);
  const still = await page.evaluate(OPEN_AND_READ(scope));
  assert.equal(still.opacity, 1);
  assert.equal(still.transform, 'none');
  assert.deepEqual(await page.evaluate(ESCAPE_AND_READ), { present: false });
  await page.evaluate(`document.documentElement.classList.remove('reduce-balance-motion')`);
}

test('the panel\'s More options sheet slides in and out, and holds still with Reduce motion', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    // At the panel's own width: the harness window is wide enough for the popover.
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await panel.viewport({ width: 360, height: 720, scale: 1 });
    await sleep(1200);
    await panel.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await panel.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(900);
    await checkMotion(panel, '#modal', { sheet: true });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the full-size composer\'s More options popover grows out of ⋯ and back', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1100, height: 820, scale: 1 });
    await sleep(1500);
    await checkMotion(tab, '#compose-actions', { sheet: false });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
