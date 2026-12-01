'use strict';

// Own Sidecar accounts (both active and secondary) must show up in the header search bar
// and composer @-mention autocomplete even on a self-search with zero follows and global
// search turned off. Run against the real unpacked extension in headless Chrome.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 90000 };

test('self-search and secondary own-account search work in header search and composer @-mentions', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    // Keep global search off so the test proves local own-account matching works on its
    // own without touching any external relay.
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { nameSearch: 'follows' } });

    // Create a second account and name both accounts locally (Scrubby active, Daniel secondary).
    const second = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', generate: true, name: 'Daniel Secondary' });
    assert.ok(second && second.result && second.result.pubkey, 'second account created');
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    await x.message({ type: 'SIDECAR_RENAME_ACCOUNT', pubkey: x.me, name: 'Scrubby 🧼🫧' });
    await x.reload();

    // 1. Header search: self-search for "scrubby" finds active account immediately with "You" mark and no follow/mute buttons.
    await x.evaluate(`document.getElementById('search-btn').click()`);
    await x.waitFor(`!document.getElementById('search-bar').classList.contains('hidden')`);
    await x.evaluate(`(() => {
      const inp = document.getElementById('search-input');
      inp.value = 'scrubby';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await x.waitFor(`document.querySelectorAll('#search-results .ac-item').length > 0`);

    const selfResult = await x.evaluate(`(() => {
      const rows = [...document.querySelectorAll('#search-results .ac-item')];
      return rows.map((r) => ({
        name: r.querySelector('.ac-item-name')?.textContent || '',
        trust: r.querySelector('.ac-item-trust')?.textContent || '',
        hasActions: !!r.querySelector('.ac-item-actions'),
      }));
    })()`);
    assert.equal(selfResult.length, 1);
    assert.equal(selfResult[0].name, 'Scrubby 🧼🫧');
    assert.equal(selfResult[0].trust, 'You');
    assert.equal(selfResult[0].hasActions, false, 'own account row should not show follow/mute buttons');

    // 2. Header search: searching for a secondary own account also finds it immediately with "Yours".
    await x.evaluate(`(() => {
      const inp = document.getElementById('search-input');
      inp.value = 'daniel';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await x.waitFor(`document.querySelector('#search-results .ac-item-name')?.textContent === 'Daniel Secondary'`);
    const secondaryResult = await x.evaluate(`(() => {
      const r = document.querySelector('#search-results .ac-item');
      return {
        name: r.querySelector('.ac-item-name')?.textContent || '',
        trust: r.querySelector('.ac-item-trust')?.textContent || '',
        hasActions: !!r.querySelector('.ac-item-actions'),
      };
    })()`);
    assert.equal(secondaryResult.name, 'Daniel Secondary');
    assert.equal(secondaryResult.trust, 'Yours');
    assert.equal(secondaryResult.hasActions, false);

    // Close header search.
    await x.evaluate(`document.getElementById('search-close').click()`);

    // 3. Composer @-mention autocomplete: typing "@scrubby" suggests Scrubby locally.
    await x.evaluate(`document.getElementById('compose-fab').click()`);
    await sleep(300);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    await x.waitFor(`!!document.querySelector('#modal [contenteditable]')`);
    await x.evaluate(`(() => {
      const ed = document.querySelector('#modal [contenteditable]');
      ed.focus();
      ed.textContent = '@scrubby';
      const range = document.createRange();
      range.setStart(ed.firstChild, ed.firstChild.length);
      range.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await x.waitFor(`document.querySelectorAll('.ac-dropdown .ac-item').length > 0`);
    const mentionNames = await x.evaluate(`[...document.querySelectorAll('.ac-dropdown .ac-item .ac-item-name')].map((n) => n.textContent)`);
    assert.ok(mentionNames.includes('@Scrubby 🧼🫧'), 'composer @-mention should suggest own account');

    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
