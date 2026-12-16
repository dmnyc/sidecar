'use strict';

// EVERY DEVELOPER SWITCH IN THE BUG MENU. Settings → Developer used to hold half of them and
// the bug menu the other half, so neither was the place to look. Now the bug menu holds
// them all, in groups, and Settings → Developer keeps only the badge switch (hiding the
// badge hides the menu, so it cannot live inside it). Run in the real extension, which
// loads unpacked and so is a dev build.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const MENU = `(() => {
  const m = document.getElementById('modal');
  return {
    groups: [...m.querySelectorAll('.dev-controls-section > h3, .dev-log-section > h3')].map((e) => e.textContent),
    switches: [...m.querySelectorAll('.dev-controls-section .toggle-row span')].map((e) => e.textContent),
    date: !!m.querySelector('.dev-controls-section input[type="date"]'),
    card: [...m.querySelectorAll('button')].some((b) => b.textContent === 'Preview the update card'),
  };
})()`;

test('the bug menu holds every dev switch, and Settings keeps only the badge switch', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.waitFor(`!document.getElementById('dev-badge').classList.contains('hidden')`, 15000);
    await x.evaluate(`document.getElementById('dev-badge').click()`);
    await x.waitFor(`!!document.querySelector('#modal .dev-controls-section')`, 10000);
    // The whole panel, edge to edge.
    await sleep(400);
    const fill = await x.evaluate(`(() => {
      // Offsets, not the bounding box: the open animation scales the card, and a box
      // measured mid-scale is the animation, not the layout.
      const m = document.getElementById('modal');
      return { l: m.offsetLeft, t: m.offsetTop, w: m.offsetWidth, h: m.offsetHeight, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight };
    })()`);
    assert.deepEqual([fill.l, fill.t, fill.w, fill.h], [0, 0, fill.vw, fill.vh], 'the sheet does not fill the panel: ' + JSON.stringify(fill));
    const menu = await x.evaluate(MENU);
    assert.deepEqual(menu.groups, ['Composer', 'Language', 'Time', 'Previews', 'Debug log']);
    assert.deepEqual(menu.switches, [
      'Demo event kind selector', 'Silent p tags', 'Reply to any event',
      'Pseudo-locale (en-XA)', 'Test locale file (en-XB)',
      'Auto-lock after 1 minute',
    ]);
    assert.ok(menu.date, 'the pretend date moved with its label');
    assert.ok(menu.card);
    await x.screenshot(require('node:path').join(require('node:os').tmpdir(), 'sidecar-dev-tools-menu.png'));

    // The groups are taller than the panel: the body under the title scrolls, all the way to
    // the log's Copy button, which is on screen once it is scrolled to the end.
    const scroll = await x.evaluate(`(async () => {
      const b = document.querySelector('#modal .dev-tools-scroll');
      const before = { sh: b.scrollHeight, ch: b.clientHeight, ov: getComputedStyle(b).overflowY };
      b.scrollTop = b.scrollHeight;
      await new Promise((r) => setTimeout(r, 100));
      const copy = [...document.querySelectorAll('#modal button')].find((e) => e.textContent === 'Copy').getBoundingClientRect();
      const box = b.getBoundingClientRect();
      // The bug badge floats over the bottom-left corner: Clear, at the left, must end above it.
      const clear = [...document.querySelectorAll('#modal button')].find((e) => e.textContent === 'Clear').getBoundingClientRect();
      const badge = document.getElementById('dev-badge').getBoundingClientRect();
      return { ...before, top: b.scrollTop, copyIn: copy.top >= box.top && copy.bottom <= box.bottom + 1, clearClear: clear.bottom <= badge.top };
    })()`);
    assert.equal(scroll.ov, 'auto');
    assert.ok(scroll.sh > scroll.ch, 'the content fits, so this proves nothing: ' + JSON.stringify(scroll));
    assert.ok(scroll.top > 0, 'it did not scroll');
    assert.ok(scroll.copyIn, 'the log actions are out of reach: ' + JSON.stringify(scroll));
    assert.ok(scroll.clearClear, 'the bug badge covers Clear: ' + JSON.stringify(scroll));

    // A switch saves the setting the composer reads, off by default.
    let s = (await x.message({ type: 'SIDECAR_GET_SETTINGS' })).result;
    assert.notEqual(s.devSilentTags, true, 'off until turned on');
    await x.evaluate(`[...document.querySelectorAll('#modal .toggle-row')].find((r) => r.textContent === 'Silent p tags').querySelector('input').click()`);
    await sleep(400);
    s = (await x.message({ type: 'SIDECAR_GET_SETTINGS' })).result;
    assert.equal(s.devSilentTags, true);

    // Settings → Developer: the badge switch, nothing else.
    await x.evaluate(`document.querySelector('#modal .modal-x').click()`);
    await sleep(400);
    const dev = await x.evaluate(`(() => {
      const sec = document.getElementById('dev-settings-section');
      return {
        rows: [...sec.querySelectorAll('.toggle-row span, .dev-date-row span')].map((e) => e.textContent),
        inputs: sec.querySelectorAll('input').length,
        buttons: sec.querySelectorAll('button').length,
      };
    })()`);
    assert.deepEqual(dev.rows, ['Show dev build indicator']);

    assert.equal(dev.inputs, 1);
    assert.equal(dev.buttons, 0);
    assert.deepEqual(x.errors, []);
  } finally {
    await x.close();
  }
});
