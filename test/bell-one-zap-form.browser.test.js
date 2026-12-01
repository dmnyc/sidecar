'use strict';

// ONE ZAP FORM AT A TIME IN THE BELL. Each row has its own zap form, and with one open on a
// reply, opening another on someone else's left both up: it was no longer clear who the
// next Send would pay. Opening a form now puts away any other. Against the REAL extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };

// The zap button in the row that carries this text, clicked.
const zapIn = (text) => `(() => { const row = [...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes(${JSON.stringify(text)}) && r.querySelector('[data-zap-note]')); const b = row && row.querySelector('[data-zap-note]'); if (b) b.click(); return !!b; })()`;
const openForms = `[...document.querySelectorAll('#modal .notif-zap:not(.hidden)')].map((f) => f.closest('#modal .notif-item').textContent.includes('Reply from Bea') ? 'Bea' : 'Cal')`;
const litButtons = `document.querySelectorAll('#modal [data-zap-note].open').length`;

test('opening a zap form on one reply puts away the one open on another', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea], ['p', x.cal]], content: '' }, 'me');
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Cal' }) }, 'cal');
    const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
    x.put({ kind: 1, created_at: now - 600, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'Reply from Bea' }, 'bea');
    x.put({ kind: 1, created_at: now - 500, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'Reply from Cal' }, 'cal');
    await x.reload();
    await sleep(1500);
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await x.waitFor(`document.querySelectorAll('#modal [data-zap-note]').length >= 2`, 20000);

    assert.ok(await x.evaluate(zapIn('Reply from Bea')));
    await sleep(200);
    assert.deepEqual(await x.evaluate(openForms), ['Bea']);

    assert.ok(await x.evaluate(zapIn('Reply from Cal')));
    await sleep(200);
    assert.deepEqual(await x.evaluate(openForms), ['Cal'], 'two zap forms were open at once');
    assert.equal(await x.evaluate(litButtons), 1, 'the first zap button stayed lit');

    // Its own button still closes it.
    assert.ok(await x.evaluate(zapIn('Reply from Cal')));
    await sleep(200);
    assert.deepEqual(await x.evaluate(openForms), []);
    assert.equal(await x.evaluate(litButtons), 0);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
