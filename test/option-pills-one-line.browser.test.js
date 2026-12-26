'use strict';

// THE SENSITIVE AND PROOF-OF-WORK PILLS KEEP TO ONE LINE, in the panel and the full-size
// composer. Where they don't fit they fold to an icon and its ×, then to the icon, instead of
// wrapping and pushing the page down. The words stay as each pill's name, and they come back
// when there is room again.
//
//     node --test test/option-pills-one-line.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 200000 };
const SHOTS = process.env.SIDECAR_SHOTS || '';

const STATE = `(() => {
  const chips = document.querySelector('.compose-opt-chips'), box = (el) => el.getBoundingClientRect();
  const list = [...chips.children].map(box), more = box(document.querySelector('.compose-more-btn'));
  return { width: innerWidth, fold: chips.dataset.fold || '', n: list.length,
    line: list.every((r) => Math.abs(r.top - list[0].top) < 2),
    beside: chips.parentNode.classList.contains('compose-actions') ? list[0].top < more.bottom : null,
    names: [...chips.querySelectorAll('.compose-opt-chip-main')].map((b) => b.getAttribute('aria-label')),
    size: list.map((r) => Math.round(r.width) + 'x' + Math.round(r.height)),
    words: [...chips.querySelectorAll('.compose-opt-chip-label')].some((l) => box(l).width > 0),
    x: [...chips.querySelectorAll('.compose-opt-chip-x')].some((l) => box(l).width > 0),
    inside: list.every((r) => r.left >= 0 && r.right <= innerWidth) };
})()`;
const NAMES = ['Sensitive (NSFW)', 'PoW 20b'];

test('full-size composer: the pills fold beside the tools as the window narrows, and unfold', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Hello', media: [], sensitive: true, pow: { on: true, bits: 20 }, savedAt: Date.now() } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60 && !(await tab.evaluate(`document.querySelectorAll('.compose-opt-chip').length === 2`)); i++) await sleep(250);
    const seen = [];
    for (const width of [1280, 480, 390, 350, 1280]) {
      await tab.viewport({ width, height: 800, scale: 1 });
      await tab.screenshot(path.join(SHOTS || require('node:os').tmpdir(), `pills-${width}.png`), { width, height: 800 }); // draws the frame the refit waits for
      const s = await tab.evaluate(STATE);
      if (process.env.SHOW) console.log(JSON.stringify(s));
      const at = width + ': ' + JSON.stringify(s);
      assert.equal(s.width, width);
      assert.deepEqual([s.n, s.line, s.beside, s.inside], [2, true, true, true], at);
      assert.deepEqual(s.names, NAMES, at);
      assert.deepEqual([s.words, s.x], [s.fold === '', s.fold !== '2'], at);
      if (s.fold === '2') assert.deepEqual(s.size, ['28x28', '28x28'], at);
      seen.push(s.fold);
    }
    assert.equal(seen[0], '', 'folded with room to spare');
    assert.notEqual(seen[3], '', 'never folded');
    assert.equal(seen[4], '', 'stayed folded in a wide window');
    // Folded, the icon still opens the setting.
    await tab.viewport({ width: 360, height: 800, scale: 1 }); await sleep(300);
    await tab.evaluate(`document.querySelector('.compose-opt-chip-main').click()`); await sleep(300);
    assert.ok(await tab.evaluate(`!!document.querySelector('.compose-more-surface [data-option="sensitive"]')`));
    await tab.close();
  } finally { await x.close(); }
});

test('panel: the pills fold on their row when their words are too long for it', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(900);
    await x.evaluate(`document.querySelector('#modal .compose-more-btn').click()`); await sleep(300);
    for (const o of ['sensitive', 'pow']) { await x.evaluate(`document.querySelector('[data-option="${o}"] .compose-ios-switch').click()`); await sleep(150); }
    await x.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await sleep(500);
    for (const width of [360, 320]) {
      await x.screenshot(path.join(SHOTS || require('node:os').tmpdir(), `pills-panel-${width}.png`), { width, height: 640 });
      const s = await x.evaluate(STATE);
      if (process.env.SHOW) console.log('panel', JSON.stringify(s));
      assert.deepEqual([s.n, s.line, s.inside, s.names], [2, true, true, NAMES.map((n) => n.replace(/20b/, s.names[1].slice(4)))], 'panel ' + JSON.stringify(s));
    }
    // Words too long for the row, as a translation may be.
    await x.evaluate(`document.querySelectorAll('.compose-opt-chip-label').forEach((l) => { l.textContent += ' and a good deal longer than that'; })`);
    await x.screenshot(path.join(SHOTS || require('node:os').tmpdir(), 'pills-panel-long.png'), { width: 359, height: 640 });
    const long = await x.evaluate(STATE);
    if (process.env.SHOW) console.log('panel long', JSON.stringify(long));
    assert.deepEqual([long.line, long.inside, long.fold], [true, true, '1'], JSON.stringify(long));
    assert.deepEqual(x.errors, []);
  } finally { await x.close(); }
});
