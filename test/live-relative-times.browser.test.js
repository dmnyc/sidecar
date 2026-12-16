'use strict';

// A NOTIFICATION'S TIME MOVES ON WHILE THE PANEL SITS OPEN. Rows are drawn once, so a reply
// that arrived "just now" said so until the panel was reloaded. Against the real extension:
// a reply from Bea shows "just now" in the bell, the panel's clock is moved ten minutes on,
// and the row says so when the panel comes back into view, without being drawn again.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const beaTime = `(() => {
  const row = [...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes('A reply from Bea'));
  const el = row && row.querySelector('.notif-time');
  return el ? el.textContent : null;
})()`;

test('a notification left on screen does not say "just now" forever', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
    x.put({ kind: 1, created_at: now - 5, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'A reply from Bea' }, 'bea');
    await x.reload();

    let first = null;
    for (let i = 0; i < 20 && !first; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1500);
      first = await x.evaluate(beaTime);
      if (!first) {
        await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`);
        await sleep(800);
      }
    }
    assert.equal(first, 'just now');

    // Ten minutes on, then the panel comes back into view. The row is the same node.
    await x.evaluate(`(() => {
      window.__row = [...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes('A reply from Bea'));
      const real = Date.now.bind(Date);
      Date.now = () => real() + 10 * 60 * 1000;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    const later = await x.evaluate(beaTime);
    assert.match(later, /^10m ago$|^10 min\. ago$/, 'the time did not move on: ' + later);
    assert.equal(await x.evaluate(`window.__row.isConnected`), true, 'the row was drawn again rather than re-stamped');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
