'use strict';

// The lock screen's Unlock button sits inside the field's row, joined to it like the
// stream chat's Send: an open lock at the inline end, the same height as the field, no
// gap between them, mirrored in a right-to-left language. It is named "Unlock" for a
// screen reader, and both a click on it and Enter in the field unlock.
// Against the real extension, with real mouse and keyboard input.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

async function until(page, expression, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await page.evaluate(expression)) return; } catch (_) { /* reloading */ }
    await sleep(100);
  }
  throw new Error('timed out waiting for: ' + expression);
}

const locked = `!document.getElementById('view-lock').classList.contains('hidden')`;
const unlocked = `!document.getElementById('view-main').classList.contains('hidden')`;

// The field, the button and the box they share, measured. The row's end is the form's
// content edge, so the measure means the same thing whatever wraps the two.
const measure = `(() => {
  const r = (e) => e.getBoundingClientRect();
  const form = document.getElementById('unlock-form');
  const cs = getComputedStyle(form);
  const f = r(form);
  const i = r(document.getElementById('unlock-pin'));
  const b = r(form.querySelector('button[type=submit]'));
  return {
    input: { left: i.left, right: i.right, top: i.top, bottom: i.bottom },
    button: { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width },
    start: f.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth),
    end: f.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth),
  };
})()`;

function assertJoined(m, dir) {
  const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1, `${dir}: ${what} (${a} vs ${b})`);
  near(m.button.top, m.input.top, 'the button and the field start at the same height');
  near(m.button.bottom, m.input.bottom, 'the button and the field end at the same height');
  assert.ok(m.button.width >= 44, `${dir}: the button is narrower than a finger (${m.button.width}px)`);
  if (dir === 'ltr') {
    near(m.button.left, m.input.right, 'the button meets the field with no gap');
    near(m.button.right, m.end, 'the button ends the row');
    near(m.input.left, m.start, 'the field starts the row');
  } else {
    near(m.button.right, m.input.left, 'the button meets the field with no gap');
    near(m.button.left, m.start, 'the button ends the row, on the left');
    near(m.input.right, m.end, 'the field starts the row, on the right');
  }
}

test('the Unlock button is a named lock joined to the field, and a click or Enter unlocks', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await p.viewport({ width: 360, height: 780, scale: 1 });
    await x.message({ type: 'SIDECAR_LOCK' });
    await until(p, locked);

    // Named, though it shows no words: the name the browser's accessibility tree gives it.
    const { root } = await p.cdp('DOM.getDocument', { depth: 0 });
    const { nodeId } = await p.cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#unlock-form button[type=submit]' });
    const ax = (await p.cdp('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })).nodes[0];
    assert.equal(ax.role && ax.role.value, 'button');
    assert.equal(ax.name && ax.name.value, 'Unlock', 'the accessible name');
    const name = await p.evaluate(`(() => {
      const b = document.querySelector('#unlock-form button[type=submit]');
      return { text: b.textContent.trim(), svg: !!b.querySelector('svg') };
    })()`);
    assert.equal(name.text, '', 'the button still shows words');
    assert.equal(name.svg, true, 'the button has no icon');

    // One row, joined, in both directions.
    assertJoined(await p.evaluate(measure), 'ltr');
    await p.evaluate(`document.documentElement.dir = 'rtl'`);
    assertJoined(await p.evaluate(measure), 'rtl');
    await p.evaluate(`document.documentElement.dir = 'ltr'`);

    // A click on the lock unlocks.
    await p.evaluate(`document.getElementById('unlock-pin').focus()`);
    await p.type(_internals.PIN);
    const at = await p.evaluate(`(() => { const b = document.querySelector('#unlock-form button[type=submit]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await p.clickAt(at.x, at.y);
    await until(p, unlocked);

    // So does Enter in the field.
    await x.message({ type: 'SIDECAR_LOCK' });
    await until(p, locked);
    await p.evaluate(`document.getElementById('unlock-pin').focus()`);
    await p.type(_internals.PIN);
    await p.press('Enter');
    await until(p, unlocked);
    await p.close();
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
