'use strict';

// A KEY FROM DICE OR COINS, in the real extension, end to end:
// - SeedSigner's 99 published rolls, typed on the dice page, park SeedSigner's 24 words for
//   the panel, and the page itself never shows them;
// - the panel claims them once, shows them, and adds the NIP-06 account they make;
// - the import sheet takes recovery words too, and NIP-06's own vector gives its key.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

const ROLLS = '655152231316521321611331544441236164664431121534415633526456254462245546236542364246312613322234612';
const WORDS = 'eyebrow obvious such suggest poet seven breeze blame virtual frown dynamic donor harsh pigeon express broccoli easy apology scatter force recipe shadow claim radio';
const NIP06_WORDS = 'leader monkey parrot ring guide accident before fence cannon height naive bean';
const NIP06_KEY = '7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a';

async function start(t) {
  try { return await startExtension(); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
}
async function until(page, expr, ms = 10000) {
  for (let i = 0; i < ms / 100; i++) { if (await page.evaluate(expr)) return true; await sleep(100); }
  throw new Error('timed out waiting for ' + expr);
}
// Public keys worked out here, by the vendored nostr-tools in a context of its own.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const ntCtx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder });
ntCtx.self = ntCtx; ntCtx.window = ntCtx;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ntCtx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nip06.js'), 'utf8') + ';this.N6 = SidecarNip06;', ntCtx);
vm.runInContext('this.__pk = (hex) => NostrTools.getPublicKey(Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16))));', ntCtx);
vm.runInContext('this.__wk = (w) => Array.from(N6.privateKeyFromSeedWords(w)).map((b) => b.toString(16).padStart(2, "0")).join("");', ntCtx);
const pubkeyOf = (hex) => ntCtx.__pk(hex);

test('rolls on the dice page become SeedSigner’s words, claimed once by the panel as a new account', opts, async (t) => {
  const x = await start(t);
  if (!x) return;
  try {
    const dice = await x.openPage(`chrome-extension://${x.extId}/dice.html`);
    await until(dice, `!!document.querySelector('.dice-key') && !document.documentElement.classList.contains('compose-booting')`);
    // Typed, as the keyboard entry takes them.
    await dice.evaluate(`(() => { for (const k of ${JSON.stringify(ROLLS)}) document.dispatchEvent(new KeyboardEvent('keydown', { key: k })); })()`);
    const page = await dice.evaluate(`({
      line: document.querySelector('.dice-progress-line').textContent,
      keysOff: [...document.querySelectorAll('.dice-key')].every((b) => b.disabled),
      warnings: document.querySelectorAll('.dice-warnings li').length,
      ok: !!document.querySelector('.dice-ok'),
      send: !!document.querySelector('.dice-send'),
    })`);
    assert.match(page.line, /^99 of 99 rolls/);
    assert.ok(page.keysOff, 'no more entries once the set is full');
    assert.equal(page.warnings, 0, 'SeedSigner’s rolls look fair');
    assert.ok(page.ok && page.send);

    // One more roll is refused, and Backspace takes the last one off.
    await dice.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }))`);
    assert.match(await dice.evaluate(`document.querySelector('.dice-progress-line').textContent`), /^99 of 99/);
    await dice.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))`);
    assert.match(await dice.evaluate(`document.querySelector('.dice-progress-line').textContent`), /^98 of 99/);
    await dice.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))`);

    await dice.evaluate(`document.querySelector('.dice-send').click()`);
    await until(dice, `!!document.querySelector('.dice-sent')`);
    assert.ok(!(await dice.evaluate(`document.body.textContent.includes('eyebrow')`)), 'the words are not shown on the dice page');

    // The panel, already open, sees them arrive and shows them.
    await x.front();
    await until(x, `!!document.querySelector('#modal .recovery-words')`, 15000);
    const shown = await x.evaluate(`[...document.querySelectorAll('#modal .recovery-words li')].map((li) => li.textContent).join(' ')`);
    assert.equal(shown, WORDS);
    assert.equal(await x.evaluate(`chrome.storage.session.get('sidecar_dice_words').then((r) => !!r.sidecar_dice_words)`), false, 'claimed once');

    // Print a card: one button, then its two choices. The save picker is stood in for,
    // so the PDF each choice hands it can be read here.
    await x.evaluate(`(() => {
      window.__saved = [];
      window.showSaveFilePicker = async (o) => ({ createWritable: async () => ({
        write: async (blob) => window.__saved.push({ name: o.suggestedName, text: await blob.text() }),
        close: async () => {},
      }) });
      [...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Print a card').click();
    })()`);
    const choices = await x.evaluate(`[...document.querySelectorAll('#modal .recovery-print button')].map((b) => b.textContent)`);
    assert.deepEqual(choices, ['With the words printed', 'Blank, to write them in']);
    await x.evaluate(`document.querySelectorAll('#modal .recovery-print button')[0].click()`);
    await until(x, `window.__saved.length === 1`);
    await x.evaluate(`document.querySelectorAll('#modal .recovery-print button')[1].click()`);
    await until(x, `window.__saved.length === 2`);
    const saved = await x.evaluate(`window.__saved`);
    const npub = ntCtx.NostrTools.nip19.npubEncode(pubkeyOf(ntCtx.__wk(WORDS)));
    assert.equal(saved[0].name, 'sidecar-recovery-words-' + npub.slice(0, 12) + '.pdf');
    assert.ok(WORDS.split(' ').every((w) => saved[0].text.includes('(' + w + ') Tj')), 'every word typed in');
    assert.ok(saved[0].text.includes(npub), 'the account it belongs to');
    assert.equal(saved[1].name, 'sidecar-recovery-card-blank-' + npub.slice(0, 12) + '.pdf');
    assert.ok(!WORDS.split(' ').some((w) => saved[1].text.includes('(' + w + ') Tj')), 'the blank card has no words');
    assert.ok(saved[1].text.includes(npub), 'but it does say which account it is for');
    assert.ok(await x.evaluate(`!!document.querySelector('#modal .recovery-words')`), 'the words stay up');

    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'I wrote them down').click()`);
    await until(x, `chrome.runtime.sendMessage({ type: 'SIDECAR_GET_STATE' }).then((r) => r.result.accounts.length === 2)`, 15000);
    const state = await x.message({ type: 'SIDECAR_GET_STATE' });
    const added = state.result.accounts.find((a) => a.name !== 'Tester');
    assert.equal(state.result.activePubkey, added.pubkey, 'the new account is the active one');
    assert.equal(added.pubkey, pubkeyOf(ntCtx.__wk(WORDS)), 'the key NIP-06 makes from those words');
  } finally {
    x.close();
  }
});

test('the import sheet takes recovery words, and NIP-06’s vector gives its key', opts, async (t) => {
  const x = await start(t);
  if (!x) return;
  try {
    await x.evaluate(`document.getElementById('add-import') ? document.getElementById('add-import').click() : null`);
    // With an account already there the import sits behind Add account.
    if (!(await x.evaluate(`!!document.querySelector('#modal .nsec-field')`))) {
      await x.evaluate(`document.getElementById('add-account-link').click()`);
      await until(x, `!!document.querySelector('#modal .modal-add-actions')`);
      await x.evaluate(`[...document.querySelectorAll('#modal .modal-add-actions button')].find((b) => /Import/.test(b.textContent)).click()`);
    }
    await until(x, `!!document.querySelector('#modal .import-mode-link')`);
    await x.evaluate(`document.querySelector('#modal .import-mode-link').click()`);
    await until(x, `!document.querySelector('#modal .words-field').classList.contains('hidden')`);
    assert.ok(await x.evaluate(`document.querySelector('#modal .nsec-field').classList.contains('hidden')`));

    // A wrong count says so, and a misspelled word does too.
    await x.evaluate(`(() => { const f = document.querySelector('#modal .words-field'); f.value = 'leader monkey parrot'; f.dispatchEvent(new Event('input')); })()`);
    await x.evaluate(`[...document.querySelectorAll('#modal button.primary')].pop().click()`);
    await until(x, `/sets of 12 or 24/.test(document.querySelector('#modal .error').textContent)`);
    await x.evaluate(`(() => { const f = document.querySelector('#modal .words-field'); f.value = ${JSON.stringify(NIP06_WORDS.replace('bean', 'beam'))}; })()`);
    await x.evaluate(`[...document.querySelectorAll('#modal button.primary')].pop().click()`);
    await until(x, `/not a valid set/.test(document.querySelector('#modal .error').textContent)`);

    // Numbered and on lines, as words are often written down.
    const written = NIP06_WORDS.split(' ').map((w, i) => (i + 1) + '. ' + w).join('\n');
    await x.evaluate(`(() => { const f = document.querySelector('#modal .words-field'); f.value = ${JSON.stringify(written)}; })()`);
    await x.evaluate(`[...document.querySelectorAll('#modal button.primary')].pop().click()`);
    await until(x, `chrome.runtime.sendMessage({ type: 'SIDECAR_GET_STATE' }).then((r) => r.result.accounts.length === 2)`, 15000);
    const state = await x.message({ type: 'SIDECAR_GET_STATE' });
    assert.ok(state.result.accounts.some((a) => a.pubkey === pubkeyOf(NIP06_KEY)), 'the account NIP-06 says those words make');
  } finally {
    x.close();
  }
});

test('switching between die and coin asks first once results are in, and only clears on a yes', opts, async (t) => {
  const x = await start(t);
  if (!x) return;
  try {
    const dice = await x.openPage(`chrome-extension://${x.extId}/dice.html`);
    await until(dice, `!!document.querySelector('.dice-key') && !document.documentElement.classList.contains('compose-booting')`);
    const mode = (m) => dice.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.dataset.source === '${m}').click()`);
    const line = () => dice.evaluate(`document.querySelector('.dice-progress-line').textContent`);
    const asking = () => dice.evaluate(`!document.querySelector('.dice-switch-confirm').classList.contains('hidden')`);

    // With nothing entered, a switch is immediate.
    await mode('coin');
    assert.equal(await asking(), false);
    assert.match(await line(), /^0 of 256 flips/);

    await dice.evaluate(`(() => { for (const k of 'HTH') document.dispatchEvent(new KeyboardEvent('keydown', { key: k })); })()`);
    await mode('dice');
    assert.equal(await asking(), true, 'one tap asks');
    assert.equal(await dice.evaluate(`document.querySelector('.dice-switch-msg').textContent`), 'Switch to a die? Your 3 flips so far will be cleared.');
    assert.match(await line(), /^3 of 256 flips/, 'nothing cleared yet');

    // Keep flipping closes it and keeps the set; so does Escape, and so does another flip.
    await dice.evaluate(`[...document.querySelectorAll('.dice-switch-confirm button')].find((b) => b.textContent === 'Keep flipping').click()`);
    assert.equal(await asking(), false);
    await mode('dice');
    await dice.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    assert.equal(await asking(), false);
    await mode('dice');
    await dice.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'T' }))`);
    assert.equal(await asking(), false);
    assert.match(await line(), /^4 of 256 flips/);

    // Switch and clear does both.
    await mode('dice');
    await dice.evaluate(`[...document.querySelectorAll('.dice-switch-confirm button')].find((b) => b.textContent === 'Switch and clear').click()`);
    assert.equal(await asking(), false);
    assert.match(await line(), /^0 of 99 rolls/);
    assert.equal(await dice.evaluate(`document.querySelectorAll('.dice-key').length`), 6);
  } finally {
    x.close();
  }
});
