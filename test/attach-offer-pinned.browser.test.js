'use strict';

// THE ATTACH OFFER STAYS IN SIGHT ON A LONG NOTE. In the full-size composer the editor
// grows with the note and the page scrolls, so the offer above the editor had scrolled
// out of the window by the time an image URL was pasted at the end of a long note. It now
// pins to the top of the window while the editor is in view, keeps its place in the
// layout so the note does not jump, and goes back to its spot when that is on screen.
// The panel's editor scrolls inside itself, under an offer that never leaves the screen,
// so the panel's offer is never pinned.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };
const IMG = 'https://image.example/long-note.jpg';

async function pasteUrl(tab, ED) {
  await tab.evaluate(`document.querySelector('${ED}').focus()`);
  await tab.evaluate(`(async () => { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([${JSON.stringify(IMG)}], { type: 'text/plain' }) })]); })()`);
  await tab.press('v', { meta: true, commands: ['paste'] });
  await sleep(300);
}

// The test page is a hidden document, where Chrome scrolls but sends no scroll event (it
// sends them while drawing frames). A visible window sends its own; here it is sent by hand.
const scrollTo = (y) => `(() => { window.scrollTo(0, ${y}); window.dispatchEvent(new Event('scroll')); })()`;

const state = (ED) => `(() => {
  const row = document.querySelector('.attach-row');
  const r = row.getBoundingClientRect();
  const ed = document.querySelector('${ED}').getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + 20, r.top + r.height / 2);
  return {
    shown: !row.classList.contains('hidden'),
    pinned: row.classList.contains('is-pinned'),
    inView: r.top >= 0 && r.bottom <= innerHeight && r.height > 0,
    onTop: !!hit && row.contains(hit),
    edTop: Math.round(ed.top + scrollY),
    scrolled: Math.round(document.scrollingElement.scrollTop),
  };
})()`;

test('full-size composer: the attach offer pins in view over a long note, then returns to its place', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    // The offer itself: with this on, a link pasted at the end is attached at once
    // (attach-on-paste.browser.test.js).
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { autoAttachLinks: false } });
    const ED = '.compose-editor';
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 800, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(600);
    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    for (let i = 0; i < 30; i++) { await tab.type('Line ' + i + ' of a long note that keeps going.'); await tab.press('Enter'); }
    await pasteUrl(tab, ED);

    const pinned = await tab.evaluate(state(ED));
    assert.ok(pinned.scrolled > 100, 'the page scrolled with the note: ' + JSON.stringify(pinned));
    assert.deepEqual({ shown: pinned.shown, pinned: pinned.pinned, inView: pinned.inView, onTop: pinned.onTop }, { shown: true, pinned: true, inView: true, onTop: true });

    // Back at the top, the offer sits in its own place again.
    await tab.evaluate(scrollTo(0));
    await sleep(150);
    const home = await tab.evaluate(state(ED));
    assert.deepEqual({ shown: home.shown, pinned: home.pinned, inView: home.inView }, { shown: true, pinned: false, inView: true });
    // Lifting the row out of the flow leaves its height behind: the note does not move.
    assert.equal(pinned.edTop, home.edTop, 'the editor moved when the offer pinned');

    // Pinned again at the end, and it still attaches: the URL leaves the note.
    await tab.evaluate(scrollTo('document.scrollingElement.scrollHeight'));
    await sleep(150);
    assert.equal((await tab.evaluate(state(ED))).pinned, true);
    await tab.evaluate(`document.querySelector('.attach-row .attach-accept').click()`);
    await sleep(300);
    const after = await tab.evaluate(`({ text: SidecarCore.serializeEditor(document.querySelector('${ED}')), row: document.querySelector('.attach-row').className })`);
    assert.ok(!after.text.includes(IMG), 'the URL is still in the note');
    assert.match(after.row, /\bhidden\b/);
    assert.doesNotMatch(after.row, /is-pinned/);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('panel composer: the attach offer is never pinned; it stays above the editor in view', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    // The offer itself: with this on, a link pasted at the end is attached at once
    // (attach-on-paste.browser.test.js).
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { autoAttachLinks: false } });
    const ED = '#modal .compose-editor';
    const tab = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await tab.viewport({ width: 380, height: 820, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
    await sleep(1500);
    await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(600);
    await tab.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1200);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}')`)); i++) await sleep(250);
    await tab.evaluate(`document.querySelector('${ED}').focus()`);
    for (let i = 0; i < 30; i++) { await tab.type('Line ' + i); await tab.press('Enter'); }
    await pasteUrl(tab, ED);
    const s = await tab.evaluate(state(ED).replace(/document\.querySelector\('\.attach-row'\)/, `document.querySelector('#modal .attach-row')`));
    assert.deepEqual({ shown: s.shown, pinned: s.pinned, inView: s.inView }, { shown: true, pinned: false, inView: true });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
