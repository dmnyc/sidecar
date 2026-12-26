'use strict';

// A WIDER FULL-SIZE COMPOSER. Two arrows in the card's corner widen it and bring it back; the
// tab opens at the width it was left at, before it paints. Not in a window without the room,
// and the corner's buttons never overlap, whichever of them are showing.
// The real extension in Chrome.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const opts = { skip: !CHROME ? 'no browser found' : FIREFOX ? 'Chrome only: sizes the window through DevTools' : false, timeout: 120000 };
const booted = `!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`;
const card = `document.querySelector('.compose-sheet').getBoundingClientRect().width`;
const label = `document.getElementById('compose-widen').getAttribute('aria-label')`;
const shown = `getComputedStyle(document.getElementById('compose-widen')).display !== 'none'`;
// Every corner button that is showing, and the account bar, as [left, right].
const corner = `JSON.stringify([...document.querySelectorAll('.compose-sheet > .modal-x, .compose-head .compose-account')]
  .map((b) => b.getBoundingClientRect()).filter((r) => r.width).map((r) => [r.left, r.right]).sort((a, b) => a[0] - b[0]))`;

function clear(list, what) {
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1][1] <= list[i][0] + 0.5, `${what}: nothing in the corner overlaps ${JSON.stringify(list)}`);
}

test('the card widens, comes back, and opens as it was left', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const url = `chrome-extension://${x.extId}/compose.html`;
    const size = (p, width, height = 900) => p.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const shot = async (p, name) => {
      if (!process.env.SHOTS) return;
      const { data } = await p.cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
    };
    const open = async () => {
      const p = await x.openPage(url);
      p.waitFor = async (expr, ms = 10000) => {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await p.evaluate(expr)) return;
        throw new Error('timed out waiting for: ' + expr);
      };
      return p;
    };
    const tab = await open();
    await size(tab, 1400);
    await tab.waitFor(booted, 15000);
    await tab.waitFor(shown, 5000);
    await tab.evaluate(`document.getElementById('compose-drafts-btn').classList.remove('hidden')`);
    assert.equal(await tab.evaluate(card), 720);
    assert.equal(await tab.evaluate(label), 'Make wider');
    clear(JSON.parse(await tab.evaluate(corner)), 'a note');
    await shot(tab, 'narrow');
    await tab.evaluate(`document.getElementById('compose-widen').click()`);
    assert.equal(await tab.evaluate(card), 960);
    assert.equal(await tab.evaluate(label), 'Make narrower');
    clear(JSON.parse(await tab.evaluate(corner)), 'a wide note');
    await shot(tab, 'wide');

    // A long note: the floating Post bar is as wide as the card, before and after.
    await tab.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('insertText', false, Array(60).fill('A line of the note').join('\\n')); scrollTo(0, 0); })()`);
    const bar = `(() => { const d = document.getElementById('compose-dock'); return d.classList.contains('is-docked') ? d.getBoundingClientRect().width : 0; })()`;
    await tab.waitFor(`${bar} === 960`, 5000);
    await shot(tab, 'wide-long');
    await tab.evaluate(`document.getElementById('compose-widen').click()`);
    await tab.waitFor(`${bar} === 720`, 5000);
    await tab.evaluate(`document.getElementById('compose-widen').click()`);

    for (const mode of ['article', 'recipe']) {
      await tab.evaluate(`window.SidecarLongform.setMode(${JSON.stringify(mode)})`); await sleep(400);
      assert.equal(await tab.evaluate(card), 960, mode);
      clear(JSON.parse(await tab.evaluate(corner)), mode);
      await shot(tab, `wide-${mode}`);
    }
    await tab.evaluate(`window.SidecarLongform.setMode('note')`); await sleep(300);

    // No room: the button goes, and the card fits the window.
    await size(tab, 800); await sleep(200);
    assert.equal(await tab.evaluate(shown), false, 'no button in a narrow window');
    assert.ok(await tab.evaluate(card) <= 760, 'the card fits the window');
    clear(JSON.parse(await tab.evaluate(corner)), 'a narrow window');
    await size(tab, 840); await sleep(200);
    assert.equal(await tab.evaluate(shown), true);
    clear(JSON.parse(await tab.evaluate(corner)), 'the narrowest window with the button');

    // Remembered, and set before the first paint.
    const next = await open();
    await size(next, 1400);
    await next.waitFor(booted, 15000);
    assert.equal(await next.evaluate(card), 960, 'the next tab opens wide');
    assert.equal(await next.evaluate(label), 'Make narrower');
    await next.evaluate(`document.getElementById('compose-widen').click()`);
    assert.equal(await next.evaluate(`localStorage.getItem('sidecar_compose_wide')`), '0');

    if (process.env.SHOTS) {
      await next.evaluate(`document.getElementById('compose-widen').click()`);
      for (const th of (process.env.THEMES || '').split(',').filter(Boolean)) {
        await next.evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(th)})`); await sleep(500);
        await shot(next, `theme-${th}`);
      }
      await next.evaluate(`document.documentElement.setAttribute('dir', 'rtl')`); await sleep(200);
      await shot(next, 'rtl');
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
