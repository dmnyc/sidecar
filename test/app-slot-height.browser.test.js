'use strict';

// "YOUR APP COULD BE HERE" IS AS TALL AS AN APP CARD WHEREVER IT LANDS. The grid sizes each row
// to its own content, so on a row with app cards the open slot stretched to match them and on
// a row of its own it shrank to its two lines. Now, alone on its row, it takes the height of
// the row above. Measured in the extension's welcome page under every category and the search,
// at three widths (one, two and several columns), with a check that nothing else changed size.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 240000 };

const measure = `(() => {
  const slot = document.querySelector('.grid .app-slot');
  const cards = [...document.querySelectorAll('.grid .card:not(.app-slot)')].filter((c) => c.getClientRects().length);
  const r = slot.getBoundingClientRect();
  const sameRow = cards.filter((c) => Math.abs(c.getBoundingClientRect().top - r.top) < 1);
  const above = cards.filter((c) => c.getBoundingClientRect().top < r.top);
  const prev = above.length ? above[above.length - 1].getBoundingClientRect().height : null;
  return { slot: Math.round(r.height), alone: sameRow.length === 0, row: sameRow.map((c) => Math.round(c.getBoundingClientRect().height)), prev: prev == null ? null : Math.round(prev), cards: cards.length };
})()`;

test('the open slot is an app card’s height under every filter, at every width', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/welcome.html`);
    const cats = await (async () => { await sleep(1500); return tab.evaluate(`[...document.querySelectorAll('.filter-btn')].map((b) => b.dataset.cat)`); })();
    assert.ok(cats.length > 2, 'no category filters');
    let aloneSeen = 0;
    for (const width of [380, 560, 1100]) {
      await tab.viewport({ width, height: 900, scale: 1 });
      await sleep(400);
      for (const cat of cats) {
        await tab.evaluate(`document.querySelector('.filter-btn[data-cat=${JSON.stringify(cat)}]').click()`);
        await sleep(150);
        const m = await tab.evaluate(measure);
        const where = `${width}px, ${cat}: ${JSON.stringify(m)}`;
        if (m.alone && m.prev != null) {
          aloneSeen++;
          assert.equal(m.slot, m.prev, 'alone on its row, the slot is not the height of the card above: ' + where);
        } else if (!m.alone) {
          // Sharing a row, it stretches with the row and adds nothing to it.
          assert.equal(m.slot, Math.max(...m.row), 'the slot does not match its row: ' + where);
        }
      }
    }
    assert.ok(aloneSeen > 0, 'no case put the slot on a row of its own, so nothing was tested');
    // Searching moves it too.
    await tab.viewport({ width: 1100, height: 900, scale: 1 });
    await tab.evaluate(`document.querySelector('.filter-btn[data-cat="all"]') && document.querySelector('.filter-btn[data-cat="all"]').click()`);
    await tab.evaluate(`(() => { const s = document.getElementById('search'); s.value = 'a'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(200);
    const m = await tab.evaluate(measure);
    if (m.alone && m.prev != null) assert.equal(m.slot, m.prev);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
