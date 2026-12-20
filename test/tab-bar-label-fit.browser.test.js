'use strict';

// The panel's tab bar in a language whose labels differ a lot in length: the gaps between
// the labels are even, and the traveling mark under the active tab spans that tab's label,
// neither shorter nor longer. Japanese is the case that showed both faults: アカウント and
// プロフィール beside 活動, in equal-width boxes, left uneven gaps and a mark shorter than
// the word. Against the real extension, at the panel's usual width.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

async function until(page, expression, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await page.evaluate(expression)) return; } catch (_) { /* reloading */ }
    await sleep(100);
  }
  throw new Error('timed out waiting for: ' + expression);
}

const measure = `(() => {
  const label = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect(); };
  const tabs = [...document.querySelectorAll('.tabs .tab')].map(label).sort((a, b) => a.left - b.left);
  const s = document.querySelector('.tabs .tab-slider').getBoundingClientRect();
  const a = label(document.querySelector('.tabs .tab.active'));
  return {
    gaps: tabs.slice(1).map((l, i) => l.left - tabs[i].right),
    mark: [s.left, s.right], label: [a.left, a.right],
  };
})()`;

for (const lang of ['ja', 'en']) {
  test(`${lang}: the tab labels are evenly spaced and the mark spans the active label`, opts, async (t) => {
    let x;
    try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { language: lang } });
      const p = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
      await p.viewport({ width: 360, height: 700, scale: 1 });
      await until(p, `!document.getElementById('view-main').classList.contains('hidden') && document.documentElement.lang === '${lang}'`);
      for (const tab of ['accounts', 'activity', 'profile', 'wallet']) {
        await p.evaluate(`document.getElementById('tabbtn-${tab}').click()`);
        await sleep(450); // the mark's slide
        const m = await p.evaluate(measure);
        const spread = Math.max(...m.gaps) - Math.min(...m.gaps);
        assert.ok(spread <= 1.5, `${tab}: uneven gaps between labels (${m.gaps.map(Math.round).join(', ')})`);
        assert.ok(Math.abs(m.mark[0] - m.label[0]) <= 1.5 && Math.abs(m.mark[1] - m.label[1]) <= 1.5,
          `${tab}: the mark (${m.mark.map(Math.round)}) does not span the label (${m.label.map(Math.round)})`);
      }
      await p.close();
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}
