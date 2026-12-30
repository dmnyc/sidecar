'use strict';

// The card after an update, in the real extension: the version you came from and the link to
// what is new share a line in every language; text too long for that drops the link below, uncut.
// SHOTS=<dir> also draws it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startWithSites } = require('./helpers/sites.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the update card keeps its link beside the version you came from', { timeout: 120000 }, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.evaluate(`chrome.storage.local.set({ versionCard: { from: '1.22.0', to: '1.22.1' } })`);
    await x.reload();
    await x.front();
    await x.waitFor(`!!document.querySelector('#version-card .switch-tip-link')`, 15000);
    const look = `(() => {
      const r = (s) => { const g = document.createRange(); g.selectNodeContents(document.querySelector('#version-card ' + s)); return g.getBoundingClientRect(); };
      const c = document.getElementById('version-card').getBoundingClientRect();
      const [a, b, x] = [r('.switch-tip-body'), r('.switch-tip-link'), document.querySelector('#version-card .switch-tip-x').getBoundingClientRect()];
      return { sameLine: Math.abs(a.bottom - b.bottom) < 3, meet: a.right > b.left && b.right > a.left && a.bottom > b.top + 1 && b.bottom > a.top + 1,
        inside: b.right <= c.right - 10 && b.left >= c.left + 10, clearOfX: b.top >= x.bottom, height: Math.round(c.height) };
    })()`;
    const first = await x.evaluate(look);
    assert.ok(first.sameLine && !first.meet && first.inside && first.clearOfX, JSON.stringify(first));
    const say = (a, b, dir = 'ltr') => x.evaluate(`(() => { document.documentElement.dir = '${dir}'; document.querySelector('#version-card .switch-tip-body').textContent = '${a}'; document.querySelector('#version-card .switch-tip-link').textContent = '${b}'; })()`);
    const shot = async (n, w) => { if (process.env.SHOTS) { await wait(500); await x.screenshot(process.env.SHOTS + '/' + n + '.png', { width: w, height: 260 }); } };
    if (process.env.SHOTS) await x.evaluate(`document.querySelectorAll('.fab,#first-post-balloon,#dev-badge').forEach((e) => { e.style.display = 'none'; })`);
    for (const th of process.env.SHOTS ? ['borealis', 'ben-day', 'turnstile', 'speakeasy'] : []) {
      await x.evaluate(`document.documentElement.setAttribute('data-theme', '${th}')`);
      await shot(th, 360);
    }
    await say('Η προηγούμενη έκδοση ήταν η 1.22.0.', 'Δείτε τι νέο υπάρχει →');
    await shot('el', 300);
    const long = await x.evaluate(look);
    assert.ok(!long.meet && long.inside, JSON.stringify(long));
    await say('الإصدار السابق 1.22.0.', 'اطلع على الجديد ←', 'rtl');
    await shot('rtl', 360);
    const rtl = await x.evaluate(look);
    assert.ok(rtl.sameLine && !rtl.meet && rtl.inside && rtl.clearOfX, JSON.stringify(rtl));
    for (const width of [320, 360]) {
      await x.size({ width, height: 740 });
      for (const file of fs.readdirSync(path.join(__dirname, '../locales')).filter((f) => f !== 'en-GB.json')) {
        const words = require('../locales/' + file);
        await say(words['You were on {{version}}.'].replace('{{version}}', '1.22.10'), words['What’s new →'], /^(ar|fa|he|ur)\./.test(file) ? 'rtl' : 'ltr');
        const at = await x.evaluate(look);
        assert.ok(at.sameLine && !at.meet && at.inside && at.clearOfX, file + ' at ' + width + ' ' + JSON.stringify(at));
      }
    }
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
