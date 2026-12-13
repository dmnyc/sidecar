'use strict';

// POST AND THE ATTACHMENTS STAY IN SIGHT ON A LONG NOTE. The full-size composer's page
// scrolls, so on a note taller than the window its footer was below the fold, and an
// image attached from a pasted URL arrived with nothing on screen to say so. While the
// footer's spot is below the window, the footer floats at its bottom with the attachments
// drawn small above it; when its spot scrolls into view it is back in place. Its slot
// keeps its height while it floats, so the page does not change length.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const IMG = 'https://image.example/long-note.jpg';
const ED = '.compose-editor';

// A hidden document scrolls but sends no scroll event; a visible window sends its own.
const scrollTo = (y) => `(() => { window.scrollTo(0, ${y}); window.dispatchEvent(new Event('scroll')); })()`;

const state = `(() => {
  const dock = document.getElementById('compose-dock');
  const r = dock.getBoundingClientRect();
  const post = document.getElementById('compose-post').getBoundingClientRect();
  const tiles = [...document.querySelectorAll('#compose-dock-strip .compose-dock-tile')];
  const sel = getSelection();
  const caret = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
  return {
    docked: dock.classList.contains('is-docked'),
    bottom: Math.round(r.bottom), top: Math.round(r.top), h: innerHeight,
    postInView: post.top >= 0 && post.bottom <= innerHeight && post.height > 0,
    tiles: tiles.length,
    tileInView: tiles.length ? tiles[0].getBoundingClientRect().bottom <= innerHeight && tiles[0].getBoundingClientRect().top >= 0 : false,
    tileNew: tiles.length ? tiles[0].classList.contains('is-new') : false,
    scrollH: document.scrollingElement.scrollHeight,
    caretBottom: caret && caret.height ? Math.round(caret.bottom) : null,
  };
})()`;

test('full-size composer: the footer docks at the bottom of a long note, with the attachments drawn small', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 800, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(600);

    // A short note: everything fits, nothing floats.
    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    await tab.type('A short note.');
    await sleep(200);
    assert.equal((await tab.evaluate(state)).docked, false);

    for (let i = 0; i < 30; i++) { await tab.press('Enter'); await tab.type('Line ' + i + ' of a long note that keeps going.'); }
    await sleep(300);
    await tab.evaluate(`window.dispatchEvent(new Event('scroll'))`);
    // (A visible window docks as the note grows; a hidden one is told to look.) Writing on:
    await tab.press('Enter'); await tab.type('And one more line.');
    await sleep(300);
    const typing = await tab.evaluate(state);
    assert.equal(typing.docked, true, 'not docked: ' + JSON.stringify(typing));
    assert.equal(typing.bottom, typing.h, 'the dock is not at the bottom of the window');
    assert.ok(typing.postInView, 'Post is out of sight');
    // The line being written is not under the dock.
    if (typing.caretBottom != null) assert.ok(typing.caretBottom <= typing.top, 'the caret is under the dock: ' + JSON.stringify(typing));

    // An image URL pasted at the end, attached: it shows in the dock, on screen.
    await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(IMG)}], { type: 'text/plain' }) })]); })()`);
    await tab.press('v', { meta: true, commands: ['paste'] });
    await sleep(300);
    await tab.evaluate(`document.querySelector('.attach-row .attach-accept').click()`);
    await sleep(400);
    const attached = await tab.evaluate(state);
    assert.deepEqual({ docked: attached.docked, tiles: attached.tiles, tileInView: attached.tileInView, tileNew: attached.tileNew }, { docked: true, tiles: 1, tileInView: true, tileNew: true });

    // At the end of the page the footer is back in its place, the full-size strip above it,
    // and the page is the same length it was.
    await tab.evaluate(scrollTo('document.scrollingElement.scrollHeight'));
    await sleep(150);
    const end = await tab.evaluate(state);
    assert.equal(end.docked, false, 'still docked at the end: ' + JSON.stringify(end));
    assert.equal(end.scrollH, attached.scrollH, 'the page changed length');
    assert.ok(end.postInView);
    assert.equal(await tab.evaluate(`document.querySelectorAll('#compose-thumbs .compose-thumb').length`), 1);

    // Up again, docked again; a tap on the small picture brings the full-size one into view.
    await tab.evaluate(scrollTo(0));
    await sleep(150);
    assert.equal((await tab.evaluate(state)).docked, true);
    // A smooth scroll needs frames, which a hidden page does not draw: asked as someone who
    // prefers less motion, the jump is immediate.
    await tab.evaluate(`(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /reduced-motion/.test(q) ? { matches: true } : mm(q); })()`);
    await tab.evaluate(`document.querySelector('#compose-dock-strip .compose-dock-tile').click()`);
    await sleep(200);
    await tab.evaluate(`window.dispatchEvent(new Event('scroll'))`);
    const shown = await tab.evaluate(`(() => { const r = document.getElementById('compose-thumbs').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })()`);
    assert.equal(shown, true, 'the full-size strip did not come into view');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
