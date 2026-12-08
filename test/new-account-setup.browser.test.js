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

// THE RELAY CARD CAN'T BE SKIPPED PAST UNSEEN, AND IT IS WHERE THE SETUP PUBLISHES. Skipping
// the profile on any step used to end the whole setup, so the relay card was never shown and no
// relay list went out: other apps could not find the account. Now skipping goes to the last
// card, which shows the profile and the relays it goes to and publishes both with one button.
// The whole starter pool is listed in a scrolling box, this account's three ticked, two to four
// allowed; publishing also stops the account posting to the bootstrap relays. Closing the setup
// leaves a card on the Profile tab that publishes the same three. The starter relays are mapped
// to a local relay (helpers/real-extension.js), so nothing here reaches a live one.

const POOL = `self.SidecarRelayPolicy.STARTER_RELAYS`;
const pickFor = (pk) => `self.SidecarRelayPolicy.starterRelaysFor(${JSON.stringify(pk)})`;
const relayLists = (x, pk) => [...x.relay.events, ...x.indexer.events].filter((e) => e.kind === 10002 && e.pubkey === pk);
const norm = (u) => u.replace(/\/$/, '');
const tagged = (ev) => ev.tags.filter((tg) => tg[0] === 'r').map((tg) => norm(tg[1]));
async function newAccount(x) {
  await x.reload();
  await x.evaluate(`document.getElementById('add-generate').click()`);
  await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => /saved it/.test(b.textContent))`, 15000);
  await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /saved it/.test(b.textContent)).click()`);
  await x.waitFor(`/Step 1 of/.test((document.getElementById('modal') || {}).textContent || '')`, 10000);
  return (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
}
async function firstList(x, pk) {
  let list = null;
  for (let i = 0; i < 150 && !list; i++) { list = relayLists(x, pk)[0]; if (!list) await sleep(100); }
  return list;
}
const boxes = `[...document.querySelectorAll('#modal .setup-relay-list input[type=checkbox]')]`;
const urlOf = `(b) => b.closest('label').querySelector('.setup-relay-url').title`;
const listed = `${boxes}.map(${urlOf})`;
const ticked = `${boxes}.filter((b) => b.checked).map(${urlOf})`;
const disabled = `${boxes}.filter((b) => b.disabled).map(${urlOf})`;
const box = (u) => `${boxes}.find((b) => (${urlOf})(b) === ${JSON.stringify(u)})`;
const need = `document.querySelector('#modal .setup-relay-need')`;

test('skipping the profile goes to the publish card: the whole pool listed, this account\'s three ticked, two to four', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = await newAccount(x);
    const pool = await x.evaluate(POOL);
    const pick = await x.evaluate(pickFor(pk));
    assert.equal(pick.length, 3);
    // "I'll do this later" on the first step: the publish card, not the end of the setup.
    await x.evaluate(`document.querySelector('#modal .setup-skip').click()`);
    await x.waitFor(`/Publish your relay list/.test(document.getElementById('modal').textContent)`, 5000);
    // Straight from step 1, so no "Step 4 of 4": three steps did not go by.
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .setup-progress')`), false, 'a step count on a card reached by skipping');
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .setup-preview')`), false, 'a preview of a profile nobody filled in');
    assert.match(await x.evaluate(`document.getElementById('modal').textContent`), /Sidecar posts here instead of its default relays/);
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .setup-relay-head')`), false, '"Your relays" under "Publish your relay list"');
    assert.equal(await x.evaluate(`${need}.textContent`), 'Choose up to four relays.', 'the limit is said from the start');
    assert.deepEqual(await x.evaluate(listed), [...pick, ...pool.filter((u) => !pick.includes(u))], 'the whole pool, this account\'s three on top');
    assert.deepEqual(await x.evaluate(ticked), pick, 'this account\'s three ticked');
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .setup-relay-toggle')`), false);
    // The box scrolls; the card does not grow to fit nine rows.
    const rows = `document.querySelector('#modal .setup-relay-rows')`;
    assert.ok(await x.evaluate(`${rows}.scrollHeight > ${rows}.clientHeight + 20`), 'the list does not scroll');
    // Every ticked relay is above the cut.
    assert.ok(await x.evaluate(`${boxes}.filter((b) => b.checked).every((b) => b.closest('label').offsetTop + b.closest('label').offsetHeight <= ${rows}.clientHeight + ${rows}.offsetTop + 2)`), 'a ticked relay is hidden below the scroll');
    // A fourth: allowed, and the rest of the pool is then disabled, with the reason.
    const extra = pool.find((u) => !pick.includes(u));
    await x.evaluate(`${box(extra)}.click()`);
    assert.deepEqual((await x.evaluate(disabled)).sort(), pool.filter((u) => !pick.includes(u) && u !== extra).sort());
    assert.equal(await x.evaluate(`${need}.textContent`), 'Choose up to four relays.');
    assert.deepEqual(await buttons(x), ['Back:on', 'Publish:on', 'I’ll do this later:on']);
    // Down to one: Publish waits, says why, and the pool opens again.
    await x.evaluate(`${box(pick[1])}.click(); ${box(pick[2])}.click(); ${box(extra)}.click()`);
    assert.deepEqual(await buttons(x), ['Back:on', 'Publish:off', 'I’ll do this later:on']);
    assert.equal(await x.evaluate(`${need}.textContent`), 'Keep at least two relays.');
    assert.deepEqual(await x.evaluate(disabled), []);
    // Two, one of them from further down: it publishes those two, and only those.
    await x.evaluate(`${box(extra)}.click()`);
    assert.equal(await x.evaluate(`${need}.textContent`), 'Choose up to four relays.');
    await x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button')].find((b) => b.textContent === 'Publish').click()`);
    const list = await firstList(x, pk);
    assert.ok(list, 'no relay list was published');
    assert.deepEqual(tagged(list).filter((u) => pool.map(norm).includes(u)).sort(), [pick[0], extra].map(norm).sort());
    // The account now posts to its own relays, not the bootstrap set.
    // Saved just after the list reaches the relay, so waited for rather than read at once.
    let onlyOwn;
    for (let i = 0; i < 50 && onlyOwn !== true; i++) {
      const s = (await x.message({ type: 'SIDECAR_GET_SETTINGS' })).result || {};
      onlyOwn = (s.nip65OnlyBy || {})[pk];
      if (onlyOwn !== true) await sleep(100);
    }
    assert.equal(onlyOwn, true, 'publishing left the bootstrap relays on');
    // Published, so the Profile tab has no card asking for it.
    await x.waitFor(`!!document.querySelector('.nip65-setting')`, 10000);
    await sleep(1500);
    assert.equal(await x.evaluate(`!!document.querySelector('.nip65-starter-card:not([hidden])')`), false);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a filled-in profile is shown on the publish card, and one tap publishes it and the relays', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = await newAccount(x);
    const pick = await x.evaluate(pickFor(pk));
    const next = `[...document.querySelectorAll('#modal .setup-actions button')].find((b) => b.textContent === 'Continue').click()`;
    await x.evaluate(`(() => { const i = document.querySelector('#modal input[type=text]'); i.value = 'Gatsby'; i.dispatchEvent(new Event('input')); })()`);
    await x.evaluate(next);
    await x.waitFor(`/Add a photo/.test(document.getElementById('modal').textContent)`, 5000);
    await x.evaluate(next);
    await x.waitFor(`!!document.querySelector('#modal textarea')`, 5000);
    await x.evaluate(`(() => { const a = document.querySelector('#modal textarea'); a.value = 'Throws parties.'; a.dispatchEvent(new Event('input')); })()`);
    await x.evaluate(next);
    await x.waitFor(`/Publish your profile/.test(document.getElementById('modal').textContent)`, 5000);
    assert.match(await x.evaluate(`document.querySelector('#modal .setup-progress').textContent`), /Step 4 of 4/, 'walked through, the count stays');
    assert.equal(await x.evaluate(`document.querySelector('#modal .setup-preview-name').textContent`), 'Gatsby');
    assert.equal(await x.evaluate(`document.querySelector('#modal .setup-preview-about').textContent`), 'Throws parties.');
    // THE PREVIEW AND THE RELAYS ARE PANELS IN EVERY THEME. They once asked for a color no
    // theme defines, and were outlines over the sheet. They are the relay list's own panel
    // now: each is painted as a list of that kind beside them is, and the preview stays a row.
    const themes = await x.evaluate(`[...new Set([...document.styleSheets].map((s) => (s.href || '').match(/themes\\/([a-z-]+)\\.css$/)).filter(Boolean).map((m) => m[1]).filter((n) => n !== 'patterns'))]`);
    assert.ok(themes.length >= 20, 'the theme style sheets were not found');
    await x.evaluate(`(() => { const r = document.createElement('div'); r.className = 'list flat setup-ref'; r.append(document.createElement('div')); document.querySelector('#modal .setup-relay-list').after(r); return 1; })()`);
    const look = (sel) => `(() => { const c = getComputedStyle(document.querySelector('#modal ${sel}')); return [c.backgroundColor, c.backgroundImage, c.borderTopWidth, c.borderTopStyle, c.borderTopColor].join(' | '); })()`;
    const theme0 = await x.evaluate(`document.documentElement.getAttribute('data-theme')`);
    for (const name of themes) {
      await x.evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(name)})`);
      const ref = await x.evaluate(look('.setup-ref'));
      assert.ok(!/^rgba\(0, 0, 0, 0\) \| none/.test(ref), `${name}: the reference panel has no fill`);
      assert.equal(await x.evaluate(look('.setup-preview')), ref, `${name}: the profile preview is not a panel`);
      assert.equal(await x.evaluate(look('.setup-relay-list')), ref, `${name}: the relay list is not a panel`);
      if (process.env.PUBLISH_SHOT_DIR) await x.screenshot(require('path').join(process.env.PUBLISH_SHOT_DIR, name + '.png'), { width: 360, height: 720 });
    }
    await x.evaluate(`(() => { document.querySelector('#modal .setup-ref').remove(); document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme0)}); return 1; })()`);
    assert.equal(await x.evaluate(`getComputedStyle(document.querySelector('#modal .setup-preview')).flexDirection`), 'row', 'the picture and the name stacked');
    if (process.env.PUBLISH_SHOT) await x.screenshot(process.env.PUBLISH_SHOT, { width: 360, height: 720 });
    await x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button')].find((b) => b.textContent === 'Publish').click()`);
    const list = await firstList(x, pk);
    assert.ok(list, 'no relay list was published');
    assert.deepEqual(tagged(list).filter((u) => pick.map(norm).includes(u)).sort(), pick.map(norm).sort());
    let profile = null;
    for (let i = 0; i < 100 && !profile; i++) { profile = [...x.relay.events, ...x.indexer.events].find((e) => e.kind === 0 && e.pubkey === pk); if (!profile) await sleep(100); }
    assert.ok(profile, 'no profile was published');
    assert.equal(JSON.parse(profile.content).display_name, 'Gatsby');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('closing the setup publishes nothing and leaves a card on the Profile tab that publishes the same three relays', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const pk = await newAccount(x);
    const pick = await x.evaluate(pickFor(pk));
    await x.evaluate(`document.querySelector('#modal .modal-x').click()`);
    await x.waitFor(`!document.querySelector('#modal .setup-modal')`, 5000);
    // The card, once the editor knows there is no list.
    await x.waitFor(`!!document.querySelector('.nip65-starter-card:not([hidden])')`, 25000);
    assert.equal(relayLists(x, pk).length, 0, 'closing the setup published a relay list');
    const s = (await x.message({ type: 'SIDECAR_GET_SETTINGS' })).result || {};
    assert.ok(!(s.nip65OnlyBy || {})[pk], 'skipping turned the bootstrap relays off: the account would have nowhere to post');
    assert.match(await x.evaluate(`document.querySelector('.nip65-starter-card').textContent`), /No relay list yet/);
    assert.equal(await x.evaluate(`document.querySelectorAll('.nip65-row').length`), 0, 'rows shown for a list that does not exist');
    assert.equal(await x.evaluate(`[...document.querySelectorAll('.nip65-publish, .nip65-check-row')].map((e) => getComputedStyle(e).display).join()`), 'none,none', 'Publish offered for an empty list');
    if (process.env.STARTER_SHOT) {
      // The backup-sheet offer comes up over it after the setup; out of the way for the picture.
      await x.evaluate(`(() => { const b = [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Not now'); if (b) b.click(); return true; })()`);
      await sleep(600);
      await x.evaluate(`document.querySelector('.nip65-starter-card').scrollIntoView({ block: 'center' })`);
      await x.screenshot(process.env.STARTER_SHOT);
    }
    // The card fills in the pick without publishing it; Publish relay list sends it.
    await x.evaluate(`[...document.querySelectorAll('.nip65-starter-card button')].find((b) => b.textContent === 'Add suggested relays').click()`);
    assert.equal(await x.evaluate(`document.querySelectorAll('.nip65-row').length`), pick.length);
    assert.equal(await x.evaluate(`document.querySelector('.nip65-status').textContent`), 'Not published yet Publish');
    await sleep(500);
    assert.equal(relayLists(x, pk).length, 0, 'adding the suggestions published them');
    if (process.env.ADDED_SHOT) {
      await x.evaluate(`document.querySelector('.nip65-title-row').scrollIntoView({ block: 'start' })`);
      await sleep(400);
      await x.screenshot(process.env.ADDED_SHOT, { width: 360, height: 760 });
    }
    await x.evaluate(`[...document.querySelectorAll('.nip65-publish button')].find((b) => b.textContent === 'Publish relay list').click()`);
    const list = await firstList(x, pk);
    assert.ok(list, 'the card published nothing');
    assert.deepEqual(tagged(list).sort(), pick.map(norm).sort(), 'the same three the setup card ticked');
    await x.waitFor(`!document.querySelector('.nip65-starter-card:not([hidden])')`, 5000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
