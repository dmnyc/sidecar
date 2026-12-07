'use strict';

// THE ACCENT BUTTONS WEAR THE THEME'S PRIMARY COLORS. Reload client window and a site's Allow
// button read --btn-accent-*; a theme that set only --btn-primary-* left them on the default
// gold, beside an orange (Sleepy Hollow) or a paler brass (Metropolis) primary button. The
// colors are compared, not the stops: the base stylesheet sets the middle one at 55% on the
// primary and 60% on the accent buttons, in every theme.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

for (const theme of ['sleepy-hollow', 'metropolis']) {
  test(`${theme}: the reload and Allow buttons match the primary button`, opts, async (t) => {
    let x;
    try { x = await startExtension({ settings: { theme } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload();
      const r = await x.evaluate(`(() => {
        const look = (cls) => { const b = document.createElement('button'); b.className = cls; document.body.append(b); const s = getComputedStyle(b); const v = [(s.backgroundImage.match(/rgba?\\([^)]*\\)/g) || []).join(' '), s.color]; b.remove(); return v; };
        return { theme: document.documentElement.dataset.theme, primary: look('primary'), reload: look('reload-banner-btn'), allow: look('host-perm-grant-btn') };
      })()`);
      assert.equal(r.theme, theme);
      assert.deepEqual(r.reload, r.primary, 'Reload client window is not the primary button\'s colors');
      assert.deepEqual(r.allow, r.primary, 'Allow is not the primary button\'s colors');
    } finally { x.close(); }
  });
}
