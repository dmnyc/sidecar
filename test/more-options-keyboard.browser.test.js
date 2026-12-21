'use strict';

// MORE OPTIONS FROM THE KEYBOARD. Every switch, pill and chip rebuilt the menu or the pills
// row, so the control just used left the page with focus on it and focus fell to the body,
// outside the dialog. And Tab walked out of the aria-modal dialog into the panel behind it.
// Now the rebuilt control takes focus back (a removed chip hands it to ⋯), and Tab and
// Shift+Tab wrap at the dialog's ends. Real key presses, in the panel's sheet and the tab's
// popover.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const KEYS = {
  Tab: ['Tab', 9], Enter: ['Enter', 13, '\r'], ' ': ['Space', 32, ' '],
};
async function press(page, k, shift = false) {
  const [code, vk, text] = KEYS[k];
  const mods = shift ? 8 : 0;
  await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) });
  await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods });
  await sleep(150);
}
const INSIDE = `document.querySelector('.compose-more-surface').contains(document.activeElement)`;
const IS = (sel) => `document.activeElement === document.querySelector(${JSON.stringify(sel)})`;
const ITEMS = `[...document.querySelectorAll('.compose-more-surface button:not(:disabled)')]`;

async function checkKeyboard(page, scope) {
  await page.evaluate(`document.querySelector('${scope} .compose-more-btn').focus()`);
  await press(page, 'Enter');
  await sleep(400);
  assert.equal(await page.evaluate(INSIDE), true, 'opening from the keyboard did not put focus in the menu');

  // Space on a switch: it flips, and keeps focus.
  const sw = '[data-option="sensitive"] .compose-ios-switch';
  await page.evaluate(`document.querySelector('${sw}').focus()`);
  await press(page, ' ');
  assert.equal(await page.evaluate(`document.querySelector('${sw}').getAttribute('aria-checked')`), 'true');
  assert.equal(await page.evaluate(IS(sw)), true, 'the sensitive switch lost focus when it turned on');

  // Proof of work on, then a level picked from the keyboard: the pill keeps focus.
  const powSw = '[data-option="pow"] .compose-ios-switch';
  await page.evaluate(`document.querySelector('${powSw}').focus()`);
  await press(page, ' ');
  assert.equal(await page.evaluate(IS(powSw)), true, 'the proof-of-work switch lost focus');
  const pill = '[data-pow-bits="20"]';
  await page.evaluate(`document.querySelector('${pill}').focus()`);
  await press(page, 'Enter');
  assert.equal(await page.evaluate(`document.querySelector('${pill}').getAttribute('aria-pressed')`), 'true');
  assert.equal(await page.evaluate(IS(pill)), true, 'the 20-bit pill lost focus when picked');

  // Tab wraps at both ends instead of leaving the dialog.
  await page.evaluate(`${ITEMS}.pop().focus()`);
  await press(page, 'Tab');
  assert.equal(await page.evaluate(`document.activeElement === ${ITEMS}[0]`), true, 'Tab from the last control left the menu');
  await press(page, 'Tab', true);
  assert.equal(await page.evaluate(`document.activeElement === ${ITEMS}.pop()`), true, 'Shift+Tab from the first control left the menu');

  // Closed, then a chip's × from the keyboard: the chip goes, and focus goes to ⋯.
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  for (let i = 0; i < 15 && await page.evaluate(`!!document.querySelector('.compose-more-layer')`); i++) await sleep(100);
  const x = '.compose-opt-chip.is-nsfw .compose-opt-chip-x';
  await page.evaluate(`document.querySelector('${x}').focus()`);
  await press(page, 'Enter');
  assert.equal(await page.evaluate(`!!document.querySelector('${x}')`), false, 'the sensitive chip is still there');
  assert.equal(await page.evaluate(IS(`${scope} .compose-more-btn`)), true, 'removing a chip dropped focus outside the composer');
}

test('the panel\'s More options keeps keyboard focus through its own changes, and Tab stays inside it', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await panel.viewport({ width: 360, height: 780, scale: 1 });
    await sleep(1500);
    await panel.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await panel.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(900);
    await checkKeyboard(panel, '#modal');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the full-size composer\'s More options does the same', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await tab.viewport({ width: 1100, height: 820, scale: 1 });
    await sleep(1500);
    await checkKeyboard(tab, '#compose-actions');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
