'use strict';

// The active account's card in the REAL panel: the row, its wallet and its Overview are one thing
// to drop another account beside, and it fits at the narrowest width with the longest figures, in
// both directions. SHOTS=<dir> also writes what it looked like.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };

test('dropping beside the active account goes beside its whole card', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  const shot = async (name) => { if (process.env.SHOTS) { await sleep(400); await x.screenshot(path.join(process.env.SHOTS, name + '.png'), { width: 360, height: 760 }); } };
  const ok = async (m) => { const r = await x.message(m); assert.ok(r && !r.error, m.type + ': ' + (r && r.error)); return r.result; };
  for (const [k, label] of [['0b', 'Beatrix'], ['0c', 'Calvin']]) await ok({ type: 'SIDECAR_ADD_ACCOUNT', secret: k.repeat(32), label });
  await ok({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
  await ok({ type: 'SIDECAR_SET_NWC', pubkey: x.me, connection: 'nostr+walletconnect://' + 'ab'.repeat(32) + '?relay=' + encodeURIComponent(x.relay.url) + '&secret=' + 'cd'.repeat(32) });
  await x.reload();
  await x.evaluate(`document.querySelector('.tab[data-tab="accounts"]').click()`);
  await x.waitFor(`!!document.querySelector('.account-stats')`, 15000);
  const more = `document.getElementById('account-list-more')`;
  if (await x.evaluate(`${more}.getAttribute('aria-expanded') === 'false' && !${more}.classList.contains('hidden')`)) await x.evaluate(`${more}.click()`);
  await x.waitFor(`document.querySelectorAll('#account-list .item[draggable="true"]').length === 3`);
  await x.waitFor(`document.querySelector('.account-wallet').offsetParent !== null`, 8000);

  // What the list is, top to bottom: A for the active row, C for the rest of its card, 1 and 2 for the others.
  await x.evaluate(`(() => { let n = 0; window.names = new Map(); for (const el of document.querySelectorAll('#account-list .item')) names.set(el.dataset.pubkey, el.classList.contains('item-active') ? 'A' : String(++n)); })()`);
  const order = () => x.evaluate(`[...document.getElementById('account-list').children].map((el) => el.classList.contains('account-stats') ? 'C' : names.get(el.dataset.pubkey)).join('')`);
  // Pick up one row and let go at a height, saying where the bar was.
  const drag = (who, at) => x.evaluate(`(() => {
    const list = document.getElementById('account-list');
    const row = [...list.querySelectorAll('.item')].find((el) => names.get(el.dataset.pubkey) === '${who}');
    const y = () => (${at})(list); // measured each time: a picture taken in between resizes the page
    const dt = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientY: y(), dataTransfer: dt }));
    fire(row, 'dragstart'); fire(list, 'dragover');
    const bar = [...list.querySelectorAll('.drag-over-top, .drag-over-bottom')].map((el) => (el.classList.contains('account-stats') ? 'C' : names.get(el.dataset.pubkey)) + (el.classList.contains('drag-over-top') ? ' top' : ' bottom')).join();
    window.dropIt = () => { fire(list, 'drop'); fire(row, 'dragend'); };
    return bar;
  })()`);
  const drop = async () => { await x.evaluate('dropIt()'); await sleep(300); };
  const near = (part) => `(list) => { const c = list.querySelector('.account-stats').getBoundingClientRect(), r = list.querySelector('.item-active').getBoundingClientRect(); return ${part}; }`;

  // The active one to the top first, so every start is known.
  await drag('A', `(list) => list.getBoundingClientRect().top - 5`); await drop();
  assert.equal(await order(), 'AC12');

  // Low on the card is after all of it, and never between the row and what is under it.
  assert.equal(await drag('2', near('c.bottom - 8')), 'C bottom');
  await shot('drag');
  await drop();
  assert.equal(await order(), 'AC21');
  // High on it, even below the row itself, is before it.
  assert.equal(await drag('1', near('r.bottom - 4')), 'A top');
  await drop();
  assert.equal(await order(), '1AC2');
  // The active one takes its card with it, down and up.
  assert.equal(await drag('A', `(list) => list.getBoundingClientRect().bottom + 5`), '2 bottom');
  await drop();
  assert.equal(await order(), '12AC');
  const saved = await ok({ type: 'SIDECAR_GET_STATE' });
  assert.equal(saved.accounts[2].pubkey, x.me, 'the order was not kept');

  // Narrow, with a figure as long as they come, in both directions.
  await x.screenshot(path.join(require('node:os').tmpdir(), 'active-card-width.png'), { width: 300, height: 760 });
  for (const dir of ['ltr', 'rtl']) {
    const over = await x.evaluate(`(() => {
      document.documentElement.dir = '${dir}';
      document.querySelector('.account-wallet-amt').textContent = 'Rp 1,234,567,890.12';
      document.querySelector('.account-wallet-unit').textContent = 'IDR';
      const line = document.querySelector('.account-wallet').getBoundingClientRect();
      const kids = [...document.querySelector('.account-wallet').children].map((e) => e.getBoundingClientRect());
      const amt = document.querySelector('.account-wallet-amt').getBoundingClientRect(), open = document.querySelector('.account-wallet-open').getBoundingClientRect();
      const minis = [...document.querySelectorAll('.account-wallet .wallet-minis > *')].map((e) => e.getBoundingClientRect());
      if (new Set(minis.map((r) => Math.round(r.top + r.height / 2))).size !== 1) return 'the buttons came apart';
      const under = kids.some((a, i) => kids.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
      if (under || innerWidth !== 300) return 'overlap ' + under + ' at ' + innerWidth;
      return Math.max(...kids.map((r) => Math.max(line.left - r.left, r.right - line.right)), open.left - amt.left, amt.right - open.right);
    })()`);
    if (process.env.SHOTS) await x.screenshot(path.join(process.env.SHOTS, dir + '.png'), { width: 300, height: 700 });
    assert.ok(over < 1, dir + ' runs over by ' + over);
  }
  assert.deepEqual(x.errors, []);
});
