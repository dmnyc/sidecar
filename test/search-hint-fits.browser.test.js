'use strict';

// The hint inside the search bar has to fit the bar, in every language, at the panel's
// narrow width. It was cut mid-word, and longer still in translation.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startExtension, sleep } = require('./helpers/real-extension.js');

const LOCALES = fs.readdirSync(path.join(__dirname, '..', 'locales')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));

test('the search hint fits its bar in every language', { timeout: 180000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.screenshot(path.join(require('node:os').tmpdir(), 'search-hint-size.png'), { width: 360 });   // sets the width
    const wide = [];
    for (const lang of ['en', ...LOCALES]) {
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { language: lang } });
      await x.reload();
      await x.evaluate(`document.getElementById('search-btn').click()`);
      await sleep(400);
      const m = await x.evaluate(`(() => {
        const i = document.getElementById('search-input'); const cs = getComputedStyle(i);
        const c = document.createElement('canvas').getContext('2d'); c.font = cs.font;
        return { lang: document.documentElement.lang, panel: innerWidth, hint: i.placeholder, text: Math.ceil(c.measureText(i.placeholder).width),
          room: Math.floor(i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) };
      })()`);
      if (process.env.SHOW) console.log(JSON.stringify(m));
      assert.equal(m.panel, 360);
      assert.ok(m.room > 100, JSON.stringify(m));
      if (lang !== 'en') assert.equal(m.lang, lang);
      if (m.text > m.room) wide.push(`${lang}: ${m.text}px in ${m.room}px, “${m.hint}”`);
    }
    assert.deepEqual(wide, []);
  } finally { x.close(); }
});
