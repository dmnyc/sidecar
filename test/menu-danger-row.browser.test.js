'use strict';

// REMOVE ACCOUNT IS A ROW, NOT A BUTTON. The account menu marks it `.menu-item.danger`, and
// themes that dress every `.danger` as a filled button (Ben Day, Jazz Age, Departures,
// Turnstile) turned the row into a bar, in Ben Day red on red with no label to read. And in
// every theme the shared .danger rule left its drop shadow on the row. The row
// stays a menu row in every theme, its label in the theme's red on no fill, while the real danger buttons
// keep their fill. Against the REAL extension, every theme in one panel.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };

test('the Remove account row is a menu row in every theme, its label in the theme’s red', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.waitFor(`!!document.querySelector('.item-actions [title="Account options"]')`, 15000);
    await x.evaluate(`document.querySelector('.item-actions [title="Account options"]').click()`);
    await x.waitFor(`!!document.querySelector('#modal .menu-item.danger')`, 10000);
    const themes = await x.evaluate(`[...new Set([...document.querySelectorAll('link[href*="themes/"]')].map((l) => (l.getAttribute('href').match(/themes\\/([\\w-]+)\\.css/) || [])[1]).filter(Boolean))]`);
    assert.ok(themes.length >= 20, 'found the themes: ' + themes);
    const bad = [];
    for (const theme of themes) {
      const r = await x.evaluate(`(() => {
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
        const row = document.querySelector('#modal .menu-item.danger');
        const plain = document.querySelector('#modal .menu-item:not(.danger)');
        const s = getComputedStyle(row), p = getComputedStyle(plain);
        return { bgRow: s.backgroundColor + s.backgroundImage, bgPlain: p.backgroundColor + p.backgroundImage,
          font: s.fontFamily === p.fontFamily && s.letterSpacing === p.letterSpacing,
          shadow: s.boxShadow === p.boxShadow ? '' : s.boxShadow, height: Math.abs(row.offsetHeight - plain.offsetHeight) < 1,
          red: s.color === getComputedStyle(row.querySelector('svg')).color
            && s.color === (() => { const probe = document.createElement('i'); probe.style.color = 'var(--red)'; row.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; })() };
      })()`);
      if (r.bgRow !== r.bgPlain) bad.push(`${theme}: filled like a button (${r.bgRow})`);
      if (r.shadow) bad.push(`${theme}: a shadow the other rows lack (${r.shadow})`);
      if (!r.font) bad.push(`${theme}: lettered like a button`);
      if (!r.height) bad.push(`${theme}: a different height from the other rows`);
      if (!r.red) bad.push(`${theme}: label not in the theme's red`);
    }
    assert.deepEqual(bad, []);
  } finally { x.close(); }
});

test('the danger buttons keep their fill in the themes that give them one', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    for (const theme of ['ben-day', 'jazz-age', 'departures', 'turnstile']) {
      const fill = await x.evaluate(`(() => {
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
        const s = getComputedStyle(document.getElementById('reset-all-btn'));
        return s.backgroundColor + ' ' + s.backgroundImage;
      })()`);
      assert.ok(!/^rgba\(0, 0, 0, 0\) none$/.test(fill), `${theme}: Reset Sidecar lost its fill`);
    }
  } finally { x.close(); }
});
