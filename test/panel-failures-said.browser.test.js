'use strict';

// A LOCK OR A SETTING THAT DID NOT HAPPEN IS NOT QUIET. The panel's async handlers ended in an
// unhandled rejection when the worker refused or did not answer: the lock button left the
// panel unlocked with nothing said, and a Settings switch stayed flipped over a value that
// was never stored. Here the worker refuses, and the panel has to say so and show the truth.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

// The worker answers these message types with a refusal, as call() sees a failure.
const REFUSE = (types) => `(() => {
  const real = chrome.runtime.sendMessage.bind(chrome.runtime);
  const refuse = new Set(${JSON.stringify(types)});
  chrome.runtime.sendMessage = (msg, cb) => {
    if (msg && refuse.has(msg.type)) { setTimeout(() => cb && cb({ ok: false, error: 'Refused in a test' }), 0); return; }
    return real(msg, cb);
  };
  return true;
})()`;
const TOASTS = `[...document.querySelectorAll('#toasts .toast')].map((el) => ({ error: el.classList.contains('toast-error'), text: el.textContent.trim() }))`;

test('the lock button says so when Sidecar did not lock', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await panel.viewport({ width: 360, height: 720, scale: 1 });
    for (let i = 0; i < 40 && !(await panel.evaluate(`!!document.getElementById('lock-btn') && !document.getElementById('lock-btn').closest('.hidden')`)); i++) await sleep(250);
    await sleep(600);
    await panel.evaluate(REFUSE(['SIDECAR_LOCK']));
    await panel.evaluate(`document.getElementById('lock-btn').click()`);
    await sleep(800);
    const toasts = await panel.evaluate(TOASTS);
    assert.ok(toasts.some((tt) => tt.error && /still unlocked/.test(tt.text)), 'no error said the lock failed: ' + JSON.stringify(toasts));
    assert.ok(!toasts.some((tt) => tt.text === 'Locked'), 'a failed lock said Locked');
    const state = await x.message({ type: 'SIDECAR_GET_STATE' });
    assert.equal(state.result.locked, false, 'the test expected the refusal to leave Sidecar unlocked');
  } finally { x.close(); }
});

test('a Settings switch that did not save says so, and shows what is stored', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await panel.viewport({ width: 360, height: 720, scale: 1 });
    for (let i = 0; i < 40 && !(await panel.evaluate(`!!document.getElementById('settings-btn')`)); i++) await sleep(250);
    await sleep(600);
    await panel.evaluate(`document.getElementById('settings-btn').click()`);
    await sleep(1200);
    const before = await panel.evaluate(`document.getElementById('reuse-tab-toggle').checked`);
    await panel.evaluate(REFUSE(['SIDECAR_SET_SETTINGS']));
    await panel.evaluate(`(() => { const el = document.getElementById('reuse-tab-toggle'); el.checked = !el.checked; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(1200);
    const toasts = await panel.evaluate(TOASTS);
    assert.ok(toasts.some((tt) => tt.error && /wasn.t saved/.test(tt.text)), 'no error said the setting was not saved: ' + JSON.stringify(toasts));
    assert.equal(await panel.evaluate(`document.getElementById('reuse-tab-toggle').checked`), before, 'the switch kept a value that was never stored');
  } finally { x.close(); }
});
