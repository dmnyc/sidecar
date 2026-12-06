'use strict';

// A NEW ACCOUNT'S FIRST MINUTE, against the real extension. Generating one used to bring the
// network bar up at the foot of the panel, over the setup screens, to end on "No network to
// sort by yet": an account a minute old follows nobody, so there is nothing to build and
// nothing to say. And on the setup's photo step, Continue stayed live while the photo
// uploaded, so a tap moved on and the photo never made it into the profile. Only the upload
// endpoint is stubbed, and held open until the test lets it answer.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const buttons = (x) => x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button, #modal .setup-skip')].map((b) => b.textContent + (b.disabled ? ':off' : ':on'))`);

test('a new account shows no network bar, and its photo step waits for the upload', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    // Everything the bar says from here on.
    await x.evaluate(`window.__bar = []; setInterval(() => {
      const b = document.getElementById('network-status');
      const s = b && !b.classList.contains('hidden') ? b.textContent.trim() : '';
      if (s && window.__bar[window.__bar.length - 1] !== s) window.__bar.push(s);
    }, 100)`);
    await x.evaluate(`document.getElementById('add-generate').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => /saved it/.test(b.textContent))`, 15000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /saved it/.test(b.textContent)).click()`);
    await x.waitFor(`/Step 1 of/.test((document.getElementById('modal') || {}).textContent || '')`, 10000);
    await x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button')].find((b) => b.textContent === 'Continue').click()`);
    await x.waitFor(`/Add a photo/.test(document.getElementById('modal').textContent)`, 10000);

    // An upload that answers only when told to.
    await x.evaluate(`(() => {
      const real = window.fetch;
      window.fetch = (url, init) => {
        if (!String(url).startsWith('https://nostr.build/api/v2/upload/')) return real(url, init);
        return new Promise((resolve) => { window.__release = () => resolve(new Response(JSON.stringify({ data: [{ url: 'https://img.test/me.png' }] }), { status: 200 })); });
      };
      const input = document.querySelector('#modal input[type="file"]');
      const bytes = Uint8Array.from(atob('${PNG}'), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'p.png', { type: 'image/png' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await x.waitFor(`typeof window.__release === 'function'`, 10000);
    assert.deepEqual(await buttons(x), ['Back:off', 'Continue:off', 'I’ll do this later:off'], 'the photo step can be left while its photo uploads');

    await x.evaluate(`window.__release()`);
    await x.waitFor(`!!document.querySelector('#modal .upload-preview img')`, 10000);
    assert.deepEqual(await buttons(x), ['Back:on', 'Continue:on', 'I’ll do this later:on'], 'the buttons stay off after the upload');

    // Long enough for a network build to have come and gone.
    await sleep(8000);
    assert.deepEqual(await x.evaluate('window.__bar'), [], 'the network bar came up for an account that follows nobody');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// THE RELAY CARD CAN'T BE SKIPPED PAST UNSEEN. Skipping the profile on any step used to end the
// whole setup, so the relay card, last of four, was never shown and no relay list went out:
// other apps could not find the account. Now skipping the profile goes to the relay card,
// whose relays are chosen one by one (at least two), and closing the setup leaves a card on
// the Profile tab that publishes them. The starter relays are mapped to a local relay
// (helpers/real-extension.js), so nothing here reaches a live one.

const STARTER = `self.SidecarRelayPolicy.STARTER_RELAYS`;
const relayLists = (x, pk) => [...x.relay.events, ...x.indexer.events].filter((e) => e.kind === 10002 && e.pubkey === pk);
async function newAccount(x) {
  await x.reload();
  await x.evaluate(`document.getElementById('add-generate').click()`);
  await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => /saved it/.test(b.textContent))`, 15000);
  await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /saved it/.test(b.textContent)).click()`);
  await x.waitFor(`/Step 1 of/.test((document.getElementById('modal') || {}).textContent || '')`, 10000);
  return (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
}

test('skipping the profile still shows the relay card; relays are chosen one by one, at least two', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = await newAccount(x);
    const starter = await x.evaluate(STARTER);
    assert.ok(starter.length >= 3, 'the test needs a few starter relays to choose among');
    // "I'll do this later" on the first step: the relay card, not the end of the setup.
    await x.evaluate(`document.querySelector('#modal .setup-skip').click()`);
    await x.waitFor(`/Your starter relays/.test(document.getElementById('modal').textContent)`, 5000);
    assert.match(await x.evaluate(`document.querySelector('#modal .setup-progress').textContent`), /Step 4 of 4/);
    const boxes = `[...document.querySelectorAll('#modal .setup-relay-list input[type=checkbox]')]`;
    assert.equal(await x.evaluate(`${boxes}.length`), starter.length, 'one checkbox per starter relay');
    assert.ok(await x.evaluate(`${boxes}.every((b) => b.checked)`), 'all chosen to begin with');
    // Down to one: Finish waits, and says why.
    await x.evaluate(`${boxes}.slice(1).forEach((b) => b.click())`);
    assert.deepEqual(await buttons(x), ['Back:on', 'Finish:off', 'I’ll do this later:on']);
    assert.equal(await x.evaluate(`document.querySelector('#modal .setup-relay-need').textContent`), 'Keep at least two relays.');
    // Two: it publishes those two, and only those.
    await x.evaluate(`${boxes}[2].click()`);
    assert.deepEqual(await buttons(x), ['Back:on', 'Finish:on', 'I’ll do this later:on']);
    await x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button')].find((b) => b.textContent === 'Finish').click()`);
    let list = null;
    for (let i = 0; i < 100 && !list; i++) { list = relayLists(x, pk)[0]; if (!list) await sleep(100); }
    assert.ok(list, 'no relay list was published');
    const urls = list.tags.filter((tg) => tg[0] === 'r').map((tg) => tg[1].replace(/\/$/, ''));
    for (const u of [starter[0], starter[2]]) assert.ok(urls.includes(u.replace(/\/$/, '')), u + ' was chosen and not published');
    for (const u of [starter[1], ...starter.slice(3)]) assert.ok(!urls.includes(u.replace(/\/$/, '')), u + ' was unchecked and published anyway');
    // Published, so the Profile tab has no card asking for it.
    await x.waitFor(`!!document.querySelector('.nip65-setting')`, 10000);
    await sleep(1500);
    assert.equal(await x.evaluate(`!!document.querySelector('.nip65-starter-card:not([hidden])')`), false);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('closing the setup publishes nothing and leaves a card on the Profile tab that publishes the starter relays', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = await newAccount(x);
    const starter = await x.evaluate(STARTER);
    await x.evaluate(`document.querySelector('#modal .modal-x').click()`);
    await x.waitFor(`!document.querySelector('#modal .setup-modal')`, 5000);
    // The card, once the editor knows there is no list.
    await x.waitFor(`!!document.querySelector('.nip65-starter-card:not([hidden])')`, 25000);
    assert.equal(relayLists(x, pk).length, 0, 'closing the setup published a relay list');
    assert.match(await x.evaluate(`document.querySelector('.nip65-starter-card').textContent`), /No relay list yet/);
    if (process.env.STARTER_SHOT) {
      // The backup-sheet offer comes up over it after the setup; out of the way for the picture.
      await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Not now'); if (b) b.click(); return true; })()`);
      await sleep(600);
      await x.evaluate(`document.querySelector('.nip65-starter-card').scrollIntoView({ block: 'center' })`);
      await x.screenshot(process.env.STARTER_SHOT);
    }
    await x.evaluate(`[...document.querySelectorAll('.nip65-starter-card button')].find((b) => b.textContent === 'Publish starter relays').click()`);
    let list = null;
    for (let i = 0; i < 150 && !list; i++) { list = relayLists(x, pk)[0]; if (!list) await sleep(100); }
    assert.ok(list, 'the card published nothing');
    const urls = list.tags.filter((tg) => tg[0] === 'r').map((tg) => tg[1].replace(/\/$/, ''));
    assert.deepEqual(urls.sort(), starter.map((u) => u.replace(/\/$/, '')).sort(), 'the starter relays the editor held');
    await x.waitFor(`!document.querySelector('.nip65-starter-card:not([hidden])')`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
