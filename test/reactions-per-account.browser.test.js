'use strict';

// YOUR REACTIONS ARE YOURS, ACROSS A SWITCH. The bell remembers which notes you have reacted
// to, for the chip under a note and its lit heart, and remembered them by note alone: a note
// in two of your accounts' bells, reacted to by one, showed the reaction in the other's too.
// Against the real extension: Bea's reply tags both Me and Other, and only Me reacted to it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals: { SK } } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
SK.other = '5e'.repeat(32);

const row = (x) => x.evaluate(`(() => {
  const r = [...document.querySelectorAll('#modal .notif-item')].find((n) => n.textContent.includes('Reply from Bea'));
  if (!r) return null;
  const c = r.querySelector('.notif-reacted');
  return { chip: c && !c.classList.contains('hidden') ? c.textContent : '', heart: !!r.querySelector('.notif-act.reacted') };
})()`);

async function openBell(x) {
  for (let i = 0; i < 20; i++) {
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await sleep(1500);
    if (await row(x)) return;
    await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`);
    await sleep(800);
  }
}

test('a reaction one account made does not show in another account’s bell', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const other = x.nt.pubkey('other');
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea]], content: '' }, 'me');
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea]], content: '' }, 'other');
    const reply = x.put({ kind: 1, created_at: now - 600, tags: [['p', x.me], ['p', other]], content: 'Reply from Bea' }, 'bea');
    x.put({ kind: 7, created_at: now - 300, tags: [['e', reply.id], ['p', x.bea]], content: '🔥' }, 'me');
    await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.other, name: 'Other' });
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    await x.reload();

    await openBell(x);
    await x.waitFor(`!!document.querySelector('#modal .notif-act.reacted')`, 12000).catch(() => {});
    assert.deepEqual(await row(x), { chip: '🔥', heart: true }, 'Me’s own reaction is not shown in Me’s bell');
    await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`);

    // The same panel, switched to Other: what it learned about Me stays Me's.
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: other });
    await x.waitFor(`(document.getElementById('acct-btn') || {}).title.includes('Other')`, 10000);
    await sleep(500);
    await openBell(x);
    await sleep(3000);
    assert.deepEqual(await row(x), { chip: '', heart: false }, 'Me’s reaction shows in Other’s bell');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
