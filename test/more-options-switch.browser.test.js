'use strict';

// THE MORE OPTIONS SWITCHES ARE THE SETTINGS SWITCHES. On is the color Settings uses for on,
// in every theme, so a theme that recolors one recolors both: in Departures a lavender-less
// accent once left a cream knob on a cream track, on and off the same at a glance. The dot
// on the ⋯ button is that on color too. And the sheet answers the keyboard: Escape closes it
// and gives focus back to its button.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

async function openMenu(x) {
  await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
  await x.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(900);
  await x.evaluate(`document.querySelector('#modal .compose-more-btn').click()`); await sleep(300);
}

for (const theme of ['speakeasy', 'departures', 'ben-day']) {
  test(`in ${theme}, More options' switches are on in the Settings switch's colors`, opts, async (t) => {
    let x;
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.message({ type: 'SIDECAR_SET_THEME_FOR', pubkey: x.me, theme });
      await x.reload(); await sleep(300);
      await openMenu(x);
      await x.evaluate(`document.querySelector('[data-option="sensitive"] .compose-ios-switch').click()`);
      await x.evaluate(`(() => { const l = document.createElement('label'); l.className = 'switch'; l.id = 'probe'; l.innerHTML = '<input type="checkbox" checked><span class="switch-track"></span>'; document.getElementById('modal').append(l); })()`);
      await sleep(600);
      const r = await x.evaluate(`(() => { const sw = document.querySelector('[data-option="sensitive"] .compose-ios-switch'); const tr = document.querySelector('#probe .switch-track'); const dot = document.querySelector('#modal .compose-more-dot'); return { on: sw.classList.contains('is-on'), dotShown: !dot.classList.contains('hidden'), dot: getComputedStyle(dot).backgroundColor, menu: getComputedStyle(sw).backgroundColor, knob: getComputedStyle(sw.querySelector('.compose-ios-knob')).backgroundColor, settings: getComputedStyle(tr).backgroundColor, settingsKnob: getComputedStyle(tr, '::after').backgroundColor }; })()`);
      assert.equal(r.on, true);
      assert.equal(r.menu, r.settings, `the menu's on track is ${r.menu}, Settings' is ${r.settings}`);
      assert.equal(r.knob, r.settingsKnob, `the menu's knob is ${r.knob}, Settings' is ${r.settingsKnob}`);
      assert.notEqual(r.menu, r.knob, 'the knob disappears into its track');
      // The chosen pill wears the Settings pills' colors, which each theme picked to be read:
      // on its own pair it was near-black on a dark fill in every light theme.
      await x.evaluate(`document.querySelector('[data-option="pow"] .compose-ios-switch').click()`); await sleep(300);
      const pill = await x.evaluate(`(() => { const b = document.createElement('button'); b.className = 'preset-chip active'; b.style.transition = 'none'; document.getElementById('modal').append(b); const look = (el) => { const c = getComputedStyle(el); return [c.color, c.backgroundColor, c.backgroundImage]; }; return { menu: look(document.querySelector('.compose-more-pill.is-active')), settings: look(b) }; })()`);
      assert.deepEqual(pill.menu, pill.settings, "the chosen pill is not in the Settings pill's colors");
      // The dot on ⋯ says an option is on, in the color of the switch that turned it on
      // (in Departures a cream dot read as a fourth dot of the ellipsis).
      assert.equal(r.dotShown, true, 'no dot on More options with an option on');
      assert.equal(r.dot, r.menu, `the dot is ${r.dot}, the switch's on is ${r.menu}`);
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}

test('Escape closes More options and gives focus back to its button', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await openMenu(x);
    const open = `!!document.querySelector('.compose-more-surface') && getComputedStyle(document.querySelector('.compose-more-surface')).display !== 'none' && !document.querySelector('.compose-more-surface').closest('[hidden]')`;
    assert.equal(await x.evaluate(open), true, 'the menu did not open');
    await x.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    // It leaves with a short transition, so wait for it to be gone rather than a fixed time.
    await x.waitFor(`!(${open})`, 1500).catch(() => {});
    assert.equal(await x.evaluate(open), false, 'Escape left the menu open');
    assert.equal(await x.evaluate(`document.activeElement === document.querySelector('#modal .compose-more-btn')`), true, 'focus did not go back to More options');
    // And the composer is still there: Escape closed the menu, not the note.
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .compose-editor')`), true, 'Escape closed the composer too');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
