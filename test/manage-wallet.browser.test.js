'use strict';

// Manage wallet: the row under the transactions, and the sheet behind it. The REAL extension, a
// local relay that keeps the backups, and a wallet that answers over it.
//
// SHOTS=<dir> also writes what the panel looked like.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };
const conn = (relay, k) => 'nostr+walletconnect://' + k.repeat(32) + '?relay=' + encodeURIComponent(relay) + '&secret=' + 'cd'.repeat(32);

test('one row says whether the wallet is backed up, and the sheet behind it does the rest', opts, async (t) => {
  let x;
  // As relays do, a newer record replaces the older one with the same name.
  const onEvent = (ev, { events }) => {
    if (ev.kind !== 30078) return;
    const d = (e) => (e.tags.find((g) => g[0] === 'd') || [])[1];
    for (let i = events.length - 1; i >= 0; i--) if (events[i].id !== ev.id && events[i].kind === ev.kind && events[i].pubkey === ev.pubkey && d(events[i]) === d(ev) && events[i].created_at <= ev.created_at) events.splice(i, 1);
  };
  try { x = await startExtension({ relayOptions: { onEvent } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  const shot = async (name) => { if (process.env.SHOTS) { await sleep(500); await x.screenshot(path.join(process.env.SHOTS, name + '.png'), { width: 360, height: 760 }); } };
  const connect = (k) => x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, connection: conn(x.relay.url, k) });
  const wallet = async () => {
    await x.evaluate(`document.querySelector('.tab[data-tab="accounts"]').click()`);
    await x.evaluate(`document.querySelector('.tab[data-tab="wallet"]').click()`);
    await x.waitFor(`!!document.querySelector('.wallet-manage-row')`, 15000);
  };
  const row = (words) => x.waitFor(`document.querySelector('.wallet-manage .backup-status').textContent === ${JSON.stringify(words)}`, 15000);
  const open = () => x.evaluate(`document.querySelector('.wallet-manage-row').click()`);
  const says = (words) => x.waitFor(`((document.querySelector('#modal .wallet-manage-state') || {}).innerText || '').trim() === ${JSON.stringify(words)}`, 15000);
  const buttons = () => x.evaluate(`[...document.querySelectorAll('#modal .wallet-manage-actions button')].map((b) => b.textContent)`);
  const press = (words) => x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((e) => e.textContent.trim() === ${JSON.stringify(words)}); if (!b || b.disabled) throw new Error('no button ' + ${JSON.stringify(words)}); b.click(); })()`);
  const title = (words) => x.waitFor(`document.querySelector('#modal h3').textContent === ${JSON.stringify(words)}`);
  const copies = () => x.relay.events.filter((e) => e.kind === 30078 && e.tags.some((g) => g[0] === 'd' && g[1] === 'sidecar:nwc-backup'));

  let first; // the first wallet's backup
  await connect('ab');
  await x.reload();
  await wallet();

  await t.test('not backed up, then backed up', async () => {
    await row('Not backed up');
    assert.equal(await x.evaluate(`document.querySelectorAll('.wallet-manage-row, .wallet-export-link, .wallet-disconnect').length`), 1, 'one row on the tab, nothing loose beside it');
    if (process.env.SHOTS) await x.evaluate(`document.querySelector('.wallet-manage').scrollIntoView({ block: 'center' })`);
    await shot('row');
    await open();
    await says('This wallet is not backed up.');
    assert.deepEqual(await buttons(), ['Back up']);
    await shot('none');
    await press('Back up');
    await says('This wallet is backed up.');
    assert.ok(copies().some((e) => e.content), 'no backup reached the relay');
    assert.deepEqual(await buttons(), ['Back up', 'Delete backup']);
    await shot('current');
    await press('Close');
    await row('Backed up ✓');
    assert.equal(await x.evaluate(`document.querySelector('.wallet-backup-nudge').classList.contains('hidden')`), true, 'the nudge outlived the backup');
  });

  await t.test('a different wallet on the relays is asked about, and Cancel comes back', async () => {
    await connect('ac');
    await x.reload();
    await wallet();
    await row('Not backed up');
    await open();
    await says('This wallet is not backed up. Your relays hold a different one.');
    assert.deepEqual(await buttons(), ['Back up', 'Restore', 'Delete backup']);
    await shot('stale');
    first = copies().find((e) => e.content);
    const before = copies().length;
    for (const [button, question] of [['Back up', 'Replace saved backup?'], ['Restore', 'Replace connected wallet?'], ['Delete backup', 'Delete wallet backup?'], ['Export wallet connection', 'Export wallet connection'], ['Disconnect wallet', 'Disconnect wallet?']]) {
      await press(button);
      await title(question);
      await press('Cancel');
      await title('Manage wallet');
    }
    assert.equal(copies().length, before, 'a question that was canceled sent something');
    await press('Back up');
    await press('Replace backup');
    await says('This wallet is backed up.');
    assert.equal((await x.message({ type: 'SIDECAR_NWC_META' })).result.has, true);
  });

  await t.test('a backup saved elsewhere since is noticed before it is replaced', async () => {
    // The first wallet's record again, newer, as another device would leave it.
    x.relay.events.splice(0, x.relay.events.length, ...x.relay.events.filter((e) => e.kind !== 30078));
    await sleep(1100); // newer than the last one, and not newer than the deletion below
    x.put({ kind: 30078, created_at: Math.floor(Date.now() / 1000), tags: [['d', 'sidecar:nwc-backup'], ['encryption', 'nip44']], content: first.content }, 'me');
    await press('Back up');
    const at = await x.waitFor(`/different one|couldn.t|Couldn.t/.test((document.querySelector('#modal .wallet-manage-state') || {}).innerText || '')`, 15000);
    assert.ok(at);
    assert.equal(copies().length, 1, 'it was replaced without asking');
  });

  await t.test('deleting the backup keeps the wallet', async () => {
    await sleep(1100);
    await press('Delete backup');
    await title('Delete wallet backup?');
    await press('Delete backup');
    await says('This wallet is not backed up.');
    await press('Close');
    await row('Not backed up');
    assert.equal((await x.message({ type: 'SIDECAR_NWC_META' })).result.has, true);
  });

  await t.test('it fits a narrow panel in long languages', async () => {
    const words = await x.evaluate(`(async () => { const out = []; for (const l of ['de', 'el', 'hu', 'ru', 'pt-PT', 'fr']) { const w = await (await fetch('locales/' + l + '.json')).json(); out.push([l, w['Manage wallet'], w['Not backed up'], w['Export wallet connection'], w['Disconnect wallet']]); } return out; })()`);
    await x.screenshot(path.join(require('node:os').tmpdir(), 'manage-wallet-width.png'), { width: 320, height: 700 }); // at this width from here
    await open();
    await says('This wallet is not backed up.');
    for (const [l, manage, status, exported, disconnect] of words) {
      const over = await x.evaluate(`(() => { const set = (e, w) => { e.textContent = w; };
        const [a] = document.querySelectorAll('.wallet-manage .wallet-manage-row'); set(a.children[0], ${JSON.stringify(manage)}); set(a.children[1], ${JSON.stringify(status)});
        const links = document.querySelectorAll('#modal .wallet-manage-row .wallet-manage-label'); set(links[0], ${JSON.stringify(exported)}); set(links[1], ${JSON.stringify(disconnect)});
        return [a, ...document.querySelectorAll('#modal .wallet-manage-row')].map((e) => e.scrollWidth - e.clientWidth).concat(a.children[1].scrollWidth - a.children[1].clientWidth); })()`);
      assert.ok(over.every((n) => n <= 0), l + ' runs over: ' + over);
    }
  });
  assert.deepEqual(x.errors, []);
});
