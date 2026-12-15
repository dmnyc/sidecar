'use strict';

// THE FULL-SIZE COMPOSER'S TOASTS SIT LOW, in the real extension. The panel's toasts stand
// 92px off the floor to clear its compose button, and the full-size composer inherited that
// with no button to clear, so a toast floated well above the bottom of the window. Here it
// sits 24px up, in one place, whether or not the composer's dock is pinned to the floor.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

// Measured once the toast has finished sliding in: on a busy machine a reading taken
// mid-animation came out a pixel short.
const measure = `(async () => {
  const t = [...document.querySelectorAll('#toasts .toast')].pop();
  await Promise.all(t.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})));
  const d = document.querySelector('.compose-dock');
  const tr = t.getBoundingClientRect(), dr = d.getBoundingClientRect();
  return { text: t.textContent.trim(), fromFloor: Math.round(innerHeight - tr.bottom), docked: d.classList.contains('is-docked'),
    overlapsDock: tr.bottom > dr.top && tr.top < dr.bottom && tr.right > dr.left && tr.left < dr.right, gapAboveDock: Math.round(dr.top - tr.bottom) };
})()`;

test('a toast in the full-size composer sits 24px off the floor', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'A note in progress', savedAt: Date.now() } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1280, height: 800, scale: 1 });
    await tab.evaluate(`new Promise((r) => { const go = () => document.querySelector('.compose-editor') ? r() : setTimeout(go, 100); go(); })`);
    await sleep(800);

    // A short note: the dock is on the card, well clear of the floor.
    await x.evaluate(`chrome.runtime.sendMessage({ type: 'SIDECAR_COMPOSE_NEW', text: 'Short' })`);
    let m = null;
    for (let i = 0; i < 40 && !m; i++) { await sleep(150); m = await tab.evaluate(`document.querySelector('#toasts .toast') ? ${measure} : null`); }
    assert.ok(m, 'no toast appeared');
    assert.equal(m.text, 'Your draft is in Saved drafts.');
    assert.equal(m.docked, false);
    assert.equal(m.fromFloor, 24, 'the toast is not 24px off the floor');
    assert.equal(m.overlapsDock, false);
    await tab.evaluate(`document.querySelectorAll('#toasts .toast').forEach((e) => e.remove())`);

    // A long note in a short window: the dock is pinned to the floor, and the toast stays put.
    await tab.viewport({ width: 1280, height: 600, scale: 1 });
    await x.evaluate(`chrome.runtime.sendMessage({ type: 'SIDECAR_COMPOSE_NEW', text: ${JSON.stringify(Array.from({ length: 40 }, (_, i) => 'Line ' + (i + 1)).join('\n'))} })`);
    m = null;
    for (let i = 0; i < 40 && !(m && m.docked); i++) { await sleep(150); m = await tab.evaluate(`document.querySelector('#toasts .toast') ? ${measure} : null`); }
    assert.ok(m, 'no toast appeared');
    assert.equal(m.docked, true, 'the dock did not pin to the floor');
    assert.equal(m.fromFloor, 24, 'the toast moved off its 24px');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
