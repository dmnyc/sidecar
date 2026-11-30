'use strict';

// THE MUTE LIST ON THE PROFILE TAB, AND THE REASON ASKED AFTER A MUTE. Against the REAL
// extension: a list another app published with public mutes is opened from Profile, one is
// made private and given a reason, and the other stays public as it was. A person muted from
// a search row is offered a reason, and the one picked is saved with the mute.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const newest10000 = (x) => x.relay.events.filter((e) => e.kind === 10000 && e.pubkey === x.me).sort((a, b) => b.created_at - a.created_at)[0];
async function privatePart(x, ev) {
  if (!ev.content) return [];
  const r = await x.message({ type: 'SIDECAR_OWNER_DECRYPT', nip: 44, ciphertext: ev.content, expectedPubkey: x.me });
  return JSON.parse(r && r.result != null ? r.result : r);
}
const clickIn = (x, rowText, selector) => x.evaluate(`(() => {
  const row = [...document.querySelectorAll('.mute-item')].find((r) => r.textContent.includes(${JSON.stringify(rowText)}));
  const b = row && row.querySelector(${JSON.stringify(selector)}); if (b) b.click(); return !!b;
})()`);

test('Profile: a public mute made private and given a reason, the other left public', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Calloway' }) }, 'cal');
    x.put({ kind: 10000, created_at: now - 600, tags: [['p', x.bea], ['p', x.cal], ['word', 'giveaway'], ['client', 'another app']], content: '' }, 'me');
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
    await x.waitFor(`!!document.querySelector('.mute-setting .mute-open')`, 15000);
    await x.waitFor(`/2 people/.test(document.querySelector('.mute-status').textContent)`, 15000);

    await x.evaluate(`document.querySelector('.mute-setting .mute-open').click()`);
    await x.waitFor(`document.querySelectorAll('.mute-item').length === 2`, 20000);
    // People only, the most recently added first. The word is named, and sent to Mutable.
    await x.waitFor(`[...document.querySelectorAll('.mute-item .item-label')].map((e) => e.textContent).join() === 'Calloway,Beatrix'`, 15000);
    assert.equal(await x.evaluate(`document.querySelector('.mute-others').textContent`), 'Also muted: 1 word. Manage these in Mutable.');
    assert.equal(await x.evaluate(`[...document.querySelectorAll('.mute-item')].some((r) => r.textContent.includes('giveaway'))`), false, 'a word was listed');
    // Sorted by name.
    await x.evaluate(`(() => { const s = document.querySelector('.mute-sort select'); s.value = 'name'; s.dispatchEvent(new Event('change')); })()`);
    await x.waitFor(`[...document.querySelectorAll('.mute-item .item-label')].map((e) => e.textContent).join() === 'Beatrix,Calloway'`, 15000);
    // A row opens the person's profile.
    await x.evaluate(`[...document.querySelectorAll('.mute-item')].find((r) => r.textContent.includes('Calloway')).querySelector('.mute-sub, .item-main').click()`);
    await x.waitFor(`!!document.querySelector('#modal .peek-avatar')`, 10000);
    await x.evaluate(`document.querySelector('#modal .modal-x, #modal .peek-x') && document.querySelector('#modal .modal-x, #modal .peek-x').click()`);
    await sleep(500);
    assert.equal(await x.evaluate(`document.querySelectorAll('.mute-item .mute-public').length`), 2, 'both read as public');

    // Make Beatrix private: two taps.
    assert.ok(await clickIn(x, 'Beatrix', 'button[aria-label="Make private"]'));
    await sleep(200);
    assert.ok(await clickIn(x, 'Beatrix', 'button[aria-label="Tap again to make private"]'));
    await x.waitFor(`[...document.querySelectorAll('.mute-item')].find((r) => r.textContent.includes('Beatrix')) && ![...document.querySelectorAll('.mute-item')].find((r) => r.textContent.includes('Beatrix')).querySelector('.mute-public')`, 20000);
    let ev = newest10000(x);
    assert.deepEqual(ev.tags, [['p', x.cal], ['word', 'giveaway'], ['client', 'another app']], 'the public part kept Calloway, the word and the other app’s tag, and nothing else');
    assert.deepEqual(await privatePart(x, ev), [['p', x.bea]]);

    // A reason for Beatrix.
    assert.ok(await clickIn(x, 'Beatrix', 'button[aria-label="Reason"]'));
    await x.waitFor(`!!document.querySelector('.mute-item-picker')`, 5000);
    // Your own words, in the list: the box takes the row and Save keeps its size beside it.
    // The list sits in an export block, whose full-width buttons once took the whole row.
    await x.evaluate(`document.querySelector('.mute-item-picker .mute-reason-other-btn').click()`);
    const typed = await x.evaluate(`(() => { const i = document.querySelector('.mute-item-picker .mute-reason-input'), s = i.nextElementSibling, row = i.parentElement.getBoundingClientRect(); const w = (e) => e.getBoundingClientRect(); return { box: w(i).width, save: w(s).width, row: row.width }; })()`);
    assert.ok(typed.box > typed.row / 2, `the reason box got ${Math.round(typed.box)}px of a ${Math.round(typed.row)}px row`);
    assert.ok(typed.save < typed.row / 3, `Save took ${Math.round(typed.save)}px of a ${Math.round(typed.row)}px row`);
    await x.evaluate(`(() => { const i = document.querySelector('.mute-item-picker .mute-reason-input'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()`);
    await x.evaluate(`[...document.querySelectorAll('.mute-item-picker .mute-reason-chip')].find((b) => b.textContent === 'Spam').click()`);
    await x.waitFor(`[...document.querySelectorAll('.mute-item .mute-reason')].some((e) => e.textContent === 'Spam')`, 20000);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-success')].some((e) => e.textContent.trim() === 'Reason saved')`, 20000);
    ev = newest10000(x);
    assert.deepEqual(await privatePart(x, ev), [['p', x.bea, 'spam']]);
    assert.deepEqual(ev.tags, [['p', x.cal], ['word', 'giveaway'], ['client', 'another app']], 'a reason rewrote the public part');

    // Calloway is public and offers no reason, only Make private and Unmute.
    assert.equal(await clickIn(x, 'Calloway', 'button[aria-label="Reason"]'), false);

    // Unmute, tapped where a finger lands: on its icon, which the first tap swaps for a
    // check. The row must not take that tap for its own and open the profile over the button.
    const tapIcon = (label) => x.evaluate(`(() => { const r = [...document.querySelectorAll('.mute-item')].find((r) => r.textContent.includes('Calloway')); const svg = r && r.querySelector('button[aria-label="${label}"] svg'); if (svg) svg.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return !!svg; })()`);
    assert.ok(await tapIcon('Unmute'));
    await sleep(400);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .peek-avatar')`), false, 'the first tap on Unmute opened the profile');
    assert.ok(await tapIcon('Tap again to unmute'), 'Unmute did not ask for a second tap');
    await x.waitFor(`![...document.querySelectorAll('.mute-item')].some((r) => r.textContent.includes('Calloway'))`, 20000);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .peek-avatar')`), false, 'unmuting opened the profile');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('after a mute, a reason is asked and saved, unless Settings turned the question off', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const NOTE = '1'.repeat(64);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    await x.reload();
    // Muted from a stream chat message, through the panel's own bridge.
    await x.evaluate(`window.SidecarStreamChatAccount.mute(${JSON.stringify(x.dan)}, '${NOTE}', 'Dan', 'wss://chat.example')`);
    await x.waitFor(`!!document.querySelector('.mute-reason-offer')`, 15000);
    assert.equal(await x.evaluate(`document.querySelector('.mute-reason-offer .mute-reason-title').textContent`), 'Muted Dan');
    await x.evaluate(`[...document.querySelectorAll('.mute-reason-offer .mute-reason-chip')].find((b) => b.textContent === 'Bot').click()`);
    // The relay is read until the reason lands: the publish is answered before it is stored.
    let ev;
    for (let i = 0; i < 60; i++) {
      ev = newest10000(x);
      if (ev && JSON.stringify(await privatePart(x, ev)).includes('"bot"')) break;
      await sleep(250);
    }
    assert.deepEqual(ev.tags, [], 'the mute went public');
    assert.deepEqual(await privatePart(x, ev), [['p', x.dan, 'bot', NOTE, 'wss://chat.example']], 'the reason, the note and its relay were not kept with the mute');

    // Off in Settings: the plain "Muted" line, and no question.
    await x.evaluate(`document.getElementById('settings-btn').click()`);
    await x.waitFor(`!!document.getElementById('mute-reason-toggle')`, 5000);
    assert.equal(await x.evaluate(`document.getElementById('mute-reason-toggle').checked`), true, 'the question is not on by default');
    await x.evaluate(`document.getElementById('mute-reason-toggle').click()`);
    await sleep(500);
    await x.reload();
    await x.evaluate(`window.SidecarStreamChatAccount.mute(${JSON.stringify(x.cal)}, '${NOTE}', 'Cal')`);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-success')].some((e) => e.textContent.trim() === 'Muted Cal')`, 15000);
    assert.equal(await x.evaluate(`!!document.querySelector('.mute-reason-offer')`), false, 'asked anyway');
    for (let i = 0; i < 60; i++) {
      ev = newest10000(x);
      if (JSON.stringify(await privatePart(x, ev)).includes(x.cal)) break;
      await sleep(250);
    }
    assert.deepEqual(await privatePart(x, ev), [['p', x.dan, 'bot', NOTE, 'wss://chat.example'], ['p', x.cal, '', NOTE]]);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the card says the answer is private, and “Don’t ask again” turns the question off', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    await x.reload();
    await x.evaluate(`window.SidecarStreamChatAccount.mute(${JSON.stringify(x.dan)}, '', 'Dan')`);
    await x.waitFor(`!!document.querySelector('.mute-reason-offer .mute-reason-never')`, 15000);
    assert.match(await x.evaluate(`document.querySelector('.mute-reason-offer .mute-reason-note').textContent`), /Encrypted, so only you can read it\./);
    await x.evaluate(`document.querySelector('.mute-reason-offer .mute-reason-never').click()`);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-success')].some((e) => /Turn it back on in Settings/.test(e.textContent))`, 10000);
    assert.equal(await x.evaluate(`!!document.querySelector('.mute-reason-offer.show:not(.is-closing)')`), false, 'the card stayed up');
    // Saved: Settings shows it off after a reload, and the next mute does not ask.
    await x.reload();
    await x.evaluate(`document.getElementById('settings-btn').click()`);
    await x.waitFor(`!!document.getElementById('mute-reason-toggle')`, 5000);
    assert.equal(await x.evaluate(`document.getElementById('mute-reason-toggle').checked`), false, 'the setting was not saved');
    await x.evaluate(`window.SidecarStreamChatAccount.mute(${JSON.stringify(x.cal)}, '', 'Cal')`);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-success')].some((e) => e.textContent.trim() === 'Muted Cal')`, 15000);
    assert.equal(await x.evaluate(`!!document.querySelector('.mute-reason-offer')`), false, 'asked anyway');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the card is up before the mute is written, and goes the moment a reason is picked', opts, async (t) => {
  // Every read of the mute list takes three seconds, as on a slow relay.
  const delay = (filters) => (filters.some((f) => (f.kinds || []).includes(10000)) ? 3000 : 0);
  let x;
  try { x = await startExtension({ relayDelayMs: delay }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    const NOTE = '1'.repeat(64);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    await x.reload();
    // Not awaited: the mute is still being written while the card is looked for.
    await x.evaluate(`(window.__muted = window.SidecarStreamChatAccount.mute(${JSON.stringify(x.dan)}, '${NOTE}', 'Dan'), true)`);
    const t0 = Date.now();
    await x.waitFor(`!!document.querySelector('.mute-reason-offer.show')`, 2500);
    assert.ok(Date.now() - t0 < 2500, 'the card waited for the write');
    assert.equal(x.relay.events.filter((e) => e.kind === 10000 && e.pubkey === x.me).length, 0, 'the mute was already written, so this proves nothing');

    // Picked before the mute lands: the card goes at once, and the reason is written after it.
    await x.evaluate(`[...document.querySelectorAll('.mute-reason-offer .mute-reason-chip')].find((b) => b.textContent === 'Bot').click()`);
    await x.waitFor(`!document.querySelector('.mute-reason-offer') || document.querySelector('.mute-reason-offer.is-closing')`, 500);
    let ev;
    for (let i = 0; i < 80; i++) {
      ev = x.relay.events.filter((e) => e.kind === 10000 && e.pubkey === x.me).sort((a, b) => b.created_at - a.created_at)[0];
      if (ev && JSON.stringify(await privatePart(x, ev)).includes('"bot"')) break;
      await sleep(250);
    }
    assert.deepEqual(await privatePart(x, ev), [['p', x.dan, 'bot', NOTE]], 'the reason was not written after the mute');
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-success')].some((e) => e.textContent.trim() === 'Reason saved')`, 10000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('in the list, a reason shows on the tap while the write is still going, and a failed write puts it back', opts, async (t) => {
  // Every read of the mute list takes three seconds, as on a slow relay.
  const delay = (filters) => (filters.some((f) => (f.kinds || []).includes(10000)) ? 3000 : 0);
  let x;
  try { x = await startExtension({ relayDelayMs: delay }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    x.put({ kind: 0, created_at: now - 900, tags: [], content: JSON.stringify({ name: 'Beatrix' }) }, 'bea');
    const sealed = await x.message({ type: 'SIDECAR_OWNER_ENCRYPT', nip: 44, plaintext: JSON.stringify([['p', x.bea]]), expectedPubkey: x.me });
    x.put({ kind: 10000, created_at: now - 600, tags: [], content: sealed && sealed.result != null ? sealed.result : sealed }, 'me');
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
    await x.waitFor(`!!document.querySelector('.mute-setting .mute-open')`, 20000);
    await x.evaluate(`document.querySelector('.mute-setting .mute-open').click()`);
    await x.waitFor(`[...document.querySelectorAll('.mute-item .item-label')].some((e) => e.textContent === 'Beatrix')`, 20000);
    const before = x.relay.events.filter((e) => e.kind === 10000 && e.pubkey === x.me).length;

    assert.ok(await clickIn(x, 'Beatrix', 'button[aria-label="Reason"]'));
    await x.waitFor(`!!document.querySelector('.mute-item-picker')`, 5000);
    await x.evaluate(`[...document.querySelectorAll('.mute-item-picker .mute-reason-chip')].find((b) => b.textContent === 'Bot').click()`);
    // On the tap: the picker closed and the reason in the row, before anything was written.
    await x.waitFor(`!document.querySelector('.mute-item-picker') && [...document.querySelectorAll('.mute-item .mute-reason')].some((e) => e.textContent === 'Bot')`, 1000);
    assert.equal(x.relay.events.filter((e) => e.kind === 10000 && e.pubkey === x.me).length, before, 'the write was already done, so this proves nothing');
    // And then written.
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-success')].some((e) => e.textContent.trim() === 'Reason saved')`, 20000);
    assert.deepEqual(await privatePart(x, newest10000(x)), [['p', x.bea, 'bot']]);

    // A write that fails (locked): the row goes back to the reason it had, and says why.
    assert.ok(await clickIn(x, 'Beatrix', 'button[aria-label="Reason"]'));
    await x.waitFor(`!!document.querySelector('.mute-item-picker')`, 5000);
    await x.message({ type: 'SIDECAR_LOCK' });
    await x.evaluate(`[...document.querySelectorAll('.mute-item-picker .mute-reason-chip')].find((b) => b.textContent === 'Spam').click()`);
    await x.waitFor(`[...document.querySelectorAll('.mute-item .mute-reason')].some((e) => e.textContent === 'Spam')`, 1000);
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].length > 0`, 20000);
    await x.waitFor(`[...document.querySelectorAll('.mute-item .mute-reason')].some((e) => e.textContent === 'Bot')`, 2000);
  } finally { x.close(); }
});
