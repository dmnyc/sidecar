'use strict';

// The Overview while its relays are slow, in the real extension: every value has a pulsing bar
// in its place, and the card is the same height before and after they arrive.
// SHOTS=<dir> also draws it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startWithSites } = require('./helpers/sites.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the Overview pulses while it loads, and does not move when it lands', { timeout: 120000 }, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.front();
    await x.evaluate(`document.querySelector('.tab[data-tab="accounts"]').click()`);
    await x.waitFor(`!!document.querySelector('.account-stats') && !document.querySelector('.account-stats').classList.contains('collapsed')`, 15000);
    await x.waitFor(`![...document.querySelectorAll('.wait-bar')].some((b) => b.offsetParent)`, 25000); // the hidden wallet line keeps its own
    // The same card with the bars back in, beside itself as it landed.
    const sizes = await x.evaluate(`(() => {
      const box = document.querySelector('.account-stats'), rows = [...box.querySelectorAll('.account-stat-num, .account-stat-id-val')];
      const bar = () => Object.assign(document.createElement('span'), { className: 'wait-bar', textContent: '…' });
      const landed = box.getBoundingClientRect().height;
      rows.forEach((r) => r.replaceChildren(bar()));
      return { cells: rows.length, landed, waiting: box.getBoundingClientRect().height, anim: getComputedStyle(document.querySelector('.wait-bar'), '::before').animationName };
    })()`);
    assert.equal(sizes.cells, 6);
    assert.equal(sizes.anim, 'balance-pulse');
    assert.ok(Math.abs(sizes.landed - sizes.waiting) <= 1, JSON.stringify(sizes));
    if (process.env.SHOTS) {
      await x.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.fab,#first-post-balloon,#dev-badge,[class*=coaster],[id*=coaster]{display:none!important}.wait-bar::before{animation:none!important;opacity:.8!important}</style>')`);
      for (const [th, dir] of [['borealis', 'ltr'], ['ben-day', 'ltr'], ['turnstile', 'ltr'], ['cast-iron', 'ltr'], ['nixie', 'ltr'], ['aegean', 'rtl']]) {
        await x.evaluate(`document.documentElement.setAttribute('data-theme', '${th}'); document.documentElement.dir = '${dir}'`);
        await wait(700);
        await x.evaluate(`document.querySelector('.item-active').scrollIntoView({ block: 'start' })`);
        await x.screenshot(process.env.SHOTS + '/' + th + '.png', { width: 360, height: 460 });
      }
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
