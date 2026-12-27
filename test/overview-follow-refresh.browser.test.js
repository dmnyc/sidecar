'use strict';

// A REFRESH KEEPS THE FOLLOW COUNT ON SCREEN. Reading the Overview again used to swap the
// Following number for loading dots while it asked the relays again, so a figure that was
// right a moment ago vanished on every refresh. Now the number stays until the new one
// arrives. Against the real extension: Me follows three people, then four from another
// client, and opening the Overview again moves the figure from 3 to 4 without blanking it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const follows = (n) => Array.from({ length: n }, (_, i) => ['p', String(i + 1).padStart(2, '0').repeat(32)]);
const NUM = `document.querySelector('.account-stat-grid .account-stat-block')`;

test('refreshing the Overview keeps the follow count until the new one arrives', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 600, tags: follows(3), content: '' }, 'me');
    await x.reload();
    await x.evaluate(`[...document.querySelectorAll('[data-tab]')].find((e) => e.dataset.tab === 'accounts').click()`);
    await x.waitFor(`/^\\s*3\\s*Following/i.test((${NUM} || {}).textContent || '')`, 20000);

    // Every text the figure takes from here on, and then a fourth follow from elsewhere.
    await x.evaluate(`(() => {
      const block = ${NUM};
      window.__seen = [];
      new MutationObserver(() => window.__seen.push(block.textContent.trim())).observe(block, { subtree: true, childList: true, characterData: true });
    })()`);
    x.put({ kind: 3, created_at: now - 60, tags: follows(4), content: '' }, 'me');
    await x.evaluate(`(() => { const b = document.querySelector('.account-stats-toggle'); b.click(); b.click(); })()`);
    await x.waitFor(`/^\\s*4\\s*Following/i.test((${NUM} || {}).textContent || '')`, 20000);

    const seen = await x.evaluate('window.__seen');
    assert.ok(seen.length, 'the refresh never repainted the figure');
    assert.deepEqual(seen.filter((s) => !/^[34]\s*Following$/i.test(s)), [], 'the count was hidden while the refresh ran');
    // It keeps itself up to date: there is no button for it.
    assert.deepEqual(await x.evaluate(`[...document.querySelectorAll('.account-stats-head button')].map((b) => b.className)`), ['account-stats-toggle', 'account-stats-link']);
    if (process.env.SHOTS) await x.screenshot(process.env.SHOTS + '/open.png', { width: 380, height: 640 });
    await x.evaluate(`document.querySelector('.account-stats-toggle').click()`);
    if (process.env.SHOTS) await x.screenshot(process.env.SHOTS + '/closed.png', { width: 380, height: 640 });
    // Full profile is there with the Overview folded, on one line with its title, in every language's length.
    const row = await x.evaluate(`(() => { const [a, b] = [...document.querySelectorAll('.account-stats-head button')].map((e) => e.getBoundingClientRect()); return { level: Math.abs((a.top + a.bottom) - (b.top + b.bottom)) < 2, apart: a.right <= b.left + 0.5, tall: b.height }; })()`);
    assert.ok(row.level && row.apart && row.tall >= 24, JSON.stringify(row));
    if (process.env.SHOTS) for (const [n, th, w, dir, text] of [['speakeasy', 'speakeasy', 360, 'ltr'], ['borealis', 'borealis', 360, 'ltr'], ['ben-day', 'ben-day', 360, 'ltr'], ['turnstile', 'turnstile', 360, 'ltr'], ['departures', 'departures', 360, 'ltr'], ['nixie', 'nixie', 360, 'ltr'], ['de300', 'par-avion', 300, 'ltr', 'Vollständiges Profil'], ['rtl', 'aegean', 300, 'rtl', 'الملف الشخصي الكامل']]) {
      await x.evaluate(`(() => { const d = document.documentElement; d.setAttribute('data-theme', '${th}'); d.dir = '${dir}'; const l = document.querySelector('.account-stats-link'); if ('${text || ''}') l.firstChild.textContent = '${text || ''}'; if (document.querySelector('.account-stats').classList.contains('collapsed') === ${n !== 'nixie'}) document.querySelector('.account-stats-toggle').click(); document.querySelectorAll('.fab,#first-post-balloon,#dev-badge').forEach((e) => { e.style.display = 'none'; }); })()`);
      await new Promise((r) => setTimeout(r, 700));
      await x.screenshot(process.env.SHOTS + '/' + n + '.png', { width: w, height: 480 });
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
