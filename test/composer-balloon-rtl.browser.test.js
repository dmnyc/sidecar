'use strict';

// THE "TRY THE COMPOSER" ARROW POINTS AT THE COMPOSER BUTTON IN EITHER DIRECTION. The balloon
// sits on the button's side through inset-inline-end, so it flips in right-to-left languages;
// its arrow was pinned with a physical right: 24px and stayed at the balloon's right edge,
// about 40px from the button. Ben Day draws a slanted tail instead, which has to mirror too.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const measure = `(() => {
  const b = document.getElementById('first-post-balloon');
  b.classList.remove('hidden');
  const f = document.getElementById('compose-fab');
  const bs = b.getBoundingClientRect(), fs = f.getBoundingClientRect(), a = getComputedStyle(b, '::after');
  const w = parseFloat(a.width) + parseFloat(a.borderLeftWidth) + parseFloat(a.borderRightWidth);
  return {
    dir: document.documentElement.dir,
    fab: fs.left + fs.width / 2,
    arrow: bs.left + parseFloat(a.left) + w / 2,
    transform: a.transform,
  };
})()`;

for (const language of ['en', 'ar']) {
  test(`${language}: the composer balloon's arrow sits over the composer button`, opts, async (t) => {
    let x;
    try { x = await startExtension({ settings: { language } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload();
      await sleep(300);
      const r = await x.evaluate(measure);
      assert.equal(r.dir, language === 'ar' ? 'rtl' : 'ltr');
      assert.ok(Math.abs(r.arrow - r.fab) <= 2, 'the arrow is off the button: ' + JSON.stringify(r));
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}

test('Ben Day mirrors its slanted tail right to left, and only then', opts, async (t) => {
  for (const language of ['en', 'ar']) {
    let x;
    try { x = await startExtension({ settings: { language, theme: 'ben-day' } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload();
      await sleep(300);
      const r = await x.evaluate(measure);
      if (language === 'ar') assert.equal(r.transform, 'matrix(-1, 0, 0, 1, 0, 0)', JSON.stringify(r));
      else assert.equal(r.transform, 'none', JSON.stringify(r));
      if (process.env.BALLOON_SHOT) {
        await x.evaluate(`document.getElementById('compose-fab').scrollIntoView({ block: 'end' })`);
        await x.screenshot(`${process.env.BALLOON_SHOT}-ben-day-${language}.png`);
      }
    } finally { x.close(); }
  }
});
