'use strict';

// PUBLIC MUTES ARE OFFERED A WAY TO PRIVATE, NEVER MOVED BEHIND YOUR BACK. A list another app
// published with public mutes is kept as it is, and the Profile's Mute list says how many are
// public before the list is even opened. Confirming moves every public mute, of every kind,
// into the private part in one write, keeping tags that are not mutes; "Not now" holds for the
// account until the number grows. Against the REAL extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const newest = (x) => x.relay.events.filter((e) => e.kind === 10000 && e.pubkey === x.me).sort((a, b) => b.created_at - a.created_at)[0];
async function privatePart(x, ev) {
  if (!ev.content) return [];
  const r = await x.message({ type: 'SIDECAR_OWNER_DECRYPT', nip: 44, ciphertext: ev.content, expectedPubkey: x.me });
  return JSON.parse(r && r.result != null ? r.result : r);
}
const offerText = `((document.querySelector('.mute-offer:not([hidden]) .mute-offer-line') || {}).textContent || '')`;
async function toProfile(x) {
  await x.reload();
  await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
  await x.waitFor(`!!document.querySelector('.mute-setting')`, 15000);
}

test('the offer counts every public mute, confirms with the cost, and moves them all in one write', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const NOTE = '2'.repeat(64);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 10000, created_at: now - 600, tags: [['p', x.bea], ['p', x.cal], ['word', 'giveaway'], ['t', 'airdrop'], ['e', NOTE], ['client', 'another app']], content: '' }, 'me');
    await toProfile(x);
    await x.waitFor(`${offerText}.length > 0`, 15000);
    assert.equal(await x.evaluate(offerText), '5 of your mutes are public, so anyone can see them.');

    await x.evaluate(`[...document.querySelectorAll('.mute-offer button')].find((b) => b.textContent === 'Make them private').click()`);
    await x.waitFor(`!!document.querySelector('.mute-confirm:not([hidden])')`, 5000);
    const confirm = await x.evaluate(`document.querySelector('.mute-confirm').textContent`);
    assert.match(confirm, /Make 5 mutes private\?/);
    assert.match(confirm, /2 people, 1 word, 1 hashtag, 1 thread/);
    assert.match(confirm, /Other people won’t be able to see them\. A few apps can’t read private mutes and won’t apply them\./);
    assert.equal(newest(x).content, '', 'something was written before the confirm');

    await x.evaluate(`[...document.querySelectorAll('.mute-confirm button')].find((b) => b.textContent === 'Make private').click()`);
    let ev;
    for (let i = 0; i < 60; i++) { ev = newest(x); if (ev.content) break; await sleep(250); }
    assert.deepEqual(ev.tags, [['client', 'another app']], 'the public part kept something besides the other app’s tag');
    assert.deepEqual(await privatePart(x, ev), [['p', x.bea], ['p', x.cal], ['word', 'giveaway'], ['t', 'airdrop'], ['e', NOTE]]);
    await x.waitFor(`!document.querySelector('.mute-offer:not([hidden])')`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('“Not now” holds for the account until another public mute arrives', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 10000, created_at: now - 600, tags: [['p', x.bea], ['p', x.cal]], content: '' }, 'me');
    await toProfile(x);
    await x.waitFor(`${offerText}.length > 0`, 15000);
    await x.evaluate(`[...document.querySelectorAll('.mute-offer button')].find((b) => b.textContent === 'Not now').click()`);
    await sleep(300);
    await toProfile(x);
    await sleep(3000);
    assert.equal(await x.evaluate(offerText), '', 'the offer came back with nothing new');
    // Another app adds a public mute: three now, more than when it was put off.
    x.put({ kind: 10000, created_at: now - 300, tags: [['p', x.bea], ['p', x.cal], ['p', x.dan]], content: '' }, 'me');
    await toProfile(x);
    await x.waitFor(`${offerText}.length > 0`, 15000);
    assert.equal(await x.evaluate(offerText), '3 of your mutes are public, so anyone can see them.');
    assert.equal(newest(x).content, '', 'the list was changed without a confirm');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
