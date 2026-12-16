'use strict';

// THE ACCOUNT MENU SPEAKS THE PANEL'S LANGUAGE. Its items and the Add account sheet's two
// buttons were plain English strings handed to h(), so in every language they read in English
// beside translated neighbors. Run in the real extension with the panel in German.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

async function withExtension(t, o, fn) {
  let x;
  try { x = await startExtension(o); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try { await fn(x); } finally { x.close(); }
}

test('the account menu and the Add account sheet are translated', opts, async (t) => {
  await withExtension(t, { settings: { language: 'de' } }, async (x) => {
    await x.reload();
    await x.evaluate(`document.querySelector('#account-list .item[data-pubkey] .item-actions .icon-btn').click()`);
    await x.waitFor(`document.querySelectorAll('#modal .menu-item').length > 0`, 8000);
    const items = await x.evaluate(`[...document.querySelectorAll('#modal .menu-item')].map((b) => b.textContent.trim())`);
    for (const de of ['npub kopieren', 'npub-QR-Code anzeigen', 'Privaten Schlüssel sichern', 'Konto-Design festlegen', 'Umbenennen', 'Konto entfernen']) {
      assert.ok(items.includes(de), 'missing "' + de + '" in ' + JSON.stringify(items));
    }
    for (const en of ['Copy npub', 'Rename', 'Remove account', 'Set account theme']) assert.ok(!items.includes(en), 'still English: ' + en);

    // The Add account sheet, from the account switcher.
    await x.evaluate(`[...document.querySelectorAll('#modal .actions button')].pop().click()`);
    await x.waitFor(`!document.documentElement.classList.contains('modal-open')`, 5000);
    await x.evaluate(`document.getElementById('acct-btn').click()`);
    await x.waitFor(`!!document.querySelector('#acct-menu .acct-row.foot')`, 5000);
    await x.evaluate(`document.querySelector('#acct-menu .acct-row.foot').click()`);
    await x.waitFor(`document.querySelectorAll('#modal button.secondary').length >= 2`, 5000);
    const buttons = await x.evaluate(`[...document.querySelectorAll('#modal button.secondary')].map((b) => b.textContent.trim())`);
    assert.ok(buttons.includes('Neu erstellen') && buttons.includes('nsec importieren') && buttons.includes('Würfel oder Münzen verwenden'), JSON.stringify(buttons));
    for (const en of ['Generate new', 'Import nsec', 'Use dice or coins']) assert.ok(!buttons.includes(en), 'still English: ' + en);
    assert.deepEqual(x.errors, []);
  });
});
