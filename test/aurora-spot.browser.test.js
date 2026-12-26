'use strict';

// In the real extension: the panel looks at another part of the Aurora Borealis scene on each
// load and each lock, keeps it through an unlock, and the lock screen's light follows it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, sleep, _internals } = require('./helpers/real-extension.js');

const LOCKED = `!document.getElementById('view-lock').classList.contains('hidden')`;
const OPEN = `!document.getElementById('view-main').classList.contains('hidden')`;

test('each load and each lock looks at another part of the aurora', { timeout: 90000 }, async (t) => {
  let x;
  try { x = await startExtension({ settings: { theme: 'borealis' } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const spot = () => x.evaluate(`(() => { document.documentElement.setAttribute('data-theme', 'borealis');
      const pos = getComputedStyle(document.body).backgroundPosition.split(',').pop().trim().split(' ')[0];
      const mask = (p) => getComputedStyle(document.getElementById('view-lock'), p).maskPosition.split(' ')[0];
      return { pos, masks: ${LOCKED} ? [mask('::before'), mask('::after')] : null }; })()`);
    const away = (a, b) => { const d = Math.abs(parseInt(a, 10) - parseInt(b, 10)); return Math.min(d, 100 - d); };
    const shoot = async (n) => { if (process.env.SIDECAR_SHOT_DIR) { await sleep(400); await x.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, n)); } };

    await x.reload(); await x.waitFor(OPEN);
    const first = await spot();
    assert.match(first.pos, /^\d+%$/);
    await x.reload(); await x.waitFor(OPEN);
    let last = await spot();
    assert.equal(away(first.pos, last.pos), 37, 'a reload moves it');
    for (let i = 0; i < 3; i++) {
      await x.message({ type: 'SIDECAR_LOCK' });
      await x.waitFor(LOCKED); await sleep(300);
      const locked = await spot();
      assert.equal(away(last.pos, locked.pos), 37, 'a lock moves it, once');
      assert.deepEqual(locked.masks, [locked.pos, locked.pos], 'the moving light sits on the same part');
      await shoot('lock-' + i + '.png');
      await x.evaluate(`(() => { const p = document.getElementById('unlock-pin'); p.value = ${JSON.stringify(_internals.PIN)}; p.dispatchEvent(new Event('input', { bubbles: true })); p.form ? p.form.requestSubmit() : document.getElementById('unlock-btn').click(); })()`);
      await x.waitFor(OPEN);
      last = await spot();
      assert.equal(last.pos, locked.pos, 'an unlock keeps it');
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
