'use strict';

// A REFRESH KEEPS THE FOLLOW COUNT ON SCREEN. The Overview's refresh used to swap the
// Following number for loading dots while it asked the relays again, so a figure that was
// right a moment ago vanished on every refresh. Now the number stays until the new one
// arrives. Against the real extension: Me follows three people, then four from another
// client, and Refresh moves the figure from 3 to 4 without blanking it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const follows = (n) => Array.from({ length: n }, (_, i) => ['p', String(i + 1).padStart(2, '0').repeat(32)]);
const NUM = `document.querySelector('.account-stat-grid .account-stat-block')`;

test('refreshing the Overview keeps the follow count until the new one arrives', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 600, tags: follows(3), content: '' }, 'me');
    await x.reload();
    await x.evaluate(`[...document.querySelectorAll('[data-tab]')].find((e) => e.dataset.tab === 'accounts').click()`);
    await x.waitFor(`/^\\s*3\\s*Following/i.test((${NUM} || {}).textContent || '')`, 20000);

    // Every text the figure takes from here on, and then a fourth follow from elsewhere.
    await x.evaluate(`(() => {
      const block = ${NUM};
      window.__seen = [];
      new MutationObserver(() => window.__seen.push(block.textContent.trim())).observe(block, { subtree: true, childList: true, characterData: true });
    })()`);
    x.put({ kind: 3, created_at: now - 60, tags: follows(4), content: '' }, 'me');
    await x.evaluate(`document.querySelector('.account-stats-refresh').click()`);
    await x.waitFor(`/^\\s*4\\s*Following/i.test((${NUM} || {}).textContent || '')`, 20000);

    const seen = await x.evaluate('window.__seen');
    assert.ok(seen.length, 'the refresh never repainted the figure');
    assert.deepEqual(seen.filter((s) => !/^[34]\s*Following$/i.test(s)), [], 'the count was hidden while the refresh ran');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
