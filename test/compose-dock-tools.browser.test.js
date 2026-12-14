'use strict';

// THE FLOATING BAR STARTS WITH A TOOLS BUTTON. Docked over a long note with nothing
// attached, the bar's start was empty, and the toolbar row (Media, GIF, Emoji, Poll, proof
// of work) was above the fold. The button at the bar's start scrolls the page down to that
// row: the bar settles back into the card, and every tool is in sight where it always was.
// It opens nothing itself. In place (not floating) it is not shown.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const IMG = 'https://image.example/long-note.jpg';
const ED = '.compose-editor';

const state = `(() => {
  const dock = document.getElementById('compose-dock');
  const b = dock.querySelector('.compose-dock-tools');
  const r = b && b.getBoundingClientRect();
  const tile = document.querySelector('#compose-dock-strip .compose-dock-tile');
  const row = document.getElementById('compose-actions').getBoundingClientRect();
  const post = document.getElementById('compose-post').getBoundingClientRect();
  return {
    docked: dock.classList.contains('is-docked'),
    shown: !!(r && r.width && r.height),
    w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0,
    label: b && b.getAttribute('aria-label'),
    leftOfTile: tile && r.width ? r.right <= tile.getBoundingClientRect().left : null,
    rowInView: row.top >= 0 && row.bottom <= innerHeight,
    postInView: post.top >= 0 && post.bottom <= innerHeight,
  };
})()`;

test('full-size composer: the floating bar starts with a Tools button that scrolls to the toolbar', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 800, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(600);
    // A smooth scroll needs frames, which a hidden page does not draw: asked as someone who
    // prefers less motion, the jump is immediate.
    await tab.evaluate(`(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /reduced-motion/.test(q) ? { matches: true } : mm(q); })()`);
    // Nothing it does may open the file picker.
    await tab.evaluate(`(() => { window.__picked = 0; const c = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { window.__picked++; return; } return c.call(this); }; })()`);

    // In place, the toolbar is in sight: the button is not shown.
    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    await tab.type('A short note.');
    await sleep(200);
    const short = await tab.evaluate(state);
    assert.deepEqual([short.docked, short.shown], [false, false]);

    for (let i = 0; i < 30; i++) { await tab.press('Enter'); await tab.type('Line ' + i + ' of a long note that keeps going.'); }
    await sleep(300);
    await tab.evaluate(`window.dispatchEvent(new Event('scroll'))`);
    await sleep(200);
    const empty = await tab.evaluate(state);
    assert.equal(empty.docked, true, 'not docked: ' + JSON.stringify(empty));
    assert.equal(empty.shown, true, 'no Tools button on the empty bar');
    assert.equal(empty.label, 'Tools');
    assert.deepEqual([empty.w, empty.h], [44, 44]);
    assert.equal(empty.rowInView, false, 'the toolbar was already in sight');

    // A picture attached: the button stays first, left of it.
    await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(IMG)}], { type: 'text/plain' }) })]); })()`);
    await tab.press('v', { meta: true, commands: ['paste'] });
    await sleep(300);
    await tab.evaluate(`document.querySelector('.attach-row .attach-accept').click()`);
    await sleep(400);
    await tab.evaluate(`window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll'))`);
    await sleep(200);
    const withPic = await tab.evaluate(state);
    assert.equal(withPic.docked, true);
    assert.equal(withPic.leftOfTile, true, 'the button is not left of the picture: ' + JSON.stringify(withPic));

    // The tap: the page goes down to the toolbar row, Post in its place below it, and the
    // bar is back in the card.
    await tab.evaluate(`document.querySelector('.compose-dock-tools').click()`);
    await sleep(200);
    await tab.evaluate(`window.dispatchEvent(new Event('scroll'))`);
    await sleep(200);
    const after = await tab.evaluate(state);
    assert.deepEqual({ docked: after.docked, rowInView: after.rowInView, postInView: after.postInView, shown: after.shown },
      { docked: false, rowInView: true, postInView: true, shown: false }, JSON.stringify(after));
    assert.equal(await tab.evaluate(`window.__picked`), 0, 'it opened the file picker');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
