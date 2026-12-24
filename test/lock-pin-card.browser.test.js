'use strict';

// THE LOCK SCREEN'S PIN ROW STANDS ON ITS OWN, IN EVERY THEME. The field and the Unlock button
// are one joined row with its own border, and its label is for screen readers only. Four themes
// (Ben Day, Departures, Jazz Age, Turnstile) once set the form on a card of its own, made to keep
// a visible label off a busy background; with the label gone, that card only framed the row a
// second time. The real extension in Chrome, every theme, measured on the form itself.
//
//     node --test test/lock-pin-card.browser.test.js

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 240000 };
const root = process.env.EXTENSION_ROOT || path.join(__dirname, '..');
// Every theme's stylesheet, and Speakeasy, which is the base stylesheet. patterns.css holds
// shared art rather than a theme.
const THEMES = ['speakeasy', ...fs.readdirSync(path.join(root, 'themes'))
  .filter((f) => f.endsWith('.css') && f !== 'patterns.css' && f !== 'speakeasy.css')
  .map((f) => f.slice(0, -4))];

test('no theme frames the lock screen\'s PIN row in a card of its own', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await p.viewport({ width: 360, height: 640, scale: 1 });
    const framed = [];
    for (const theme of THEMES) {
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { theme, themeBy: {} } });
      await x.message({ type: 'SIDECAR_SET_THEME_FOR', pubkey: x.me, theme });
      await x.message({ type: 'SIDECAR_LOCK' });
      await p.evaluate('location.reload()');
      let r = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((res) => setTimeout(res, 150));
        r = await p.evaluate(`JSON.stringify((() => {
          const view = document.getElementById('view-lock');
          const form = document.getElementById('unlock-form');
          const row = form && form.querySelector('.unlock-row');
          if (!view || view.classList.contains('hidden') || !row || document.documentElement.dataset.theme !== ${JSON.stringify(theme)}) return null;
          const cs = getComputedStyle(form);
          const f = form.getBoundingClientRect(), w = row.getBoundingClientRect();
          return {
            border: ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none'),
            fill: !/^rgba\\(0, 0, 0, 0\\)$|^transparent$/.test(cs.backgroundColor),
            shadow: cs.boxShadow !== 'none',
            inset: Math.round(w.left - f.left),
          };
        })())`).then(JSON.parse);
        if (r) break;
      }
      assert.ok(r, theme + ': the lock screen did not show');
      const why = [r.border && 'a border', r.fill && 'a fill', r.shadow && 'a shadow', r.inset > 0 && `the row inset ${r.inset}px`].filter(Boolean);
      if (why.length) framed.push(`${theme} (${why.join(', ')})`);
    }
    assert.deepEqual(framed, [], 'the PIN row sits in a second frame in: ' + framed.join('; '));
    assert.deepEqual(x.errors, []);
  } finally {
    if (x) x.close();
  }
});
