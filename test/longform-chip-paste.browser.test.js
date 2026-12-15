'use strict';

// A PASTED LIST OF TOPICS IS ONE CHIP PER TOPIC, in the real extension with a real paste. A
// comma typed ends a chip, but "sidecar, nostr, design" pasted whole became one chip, and the
// article went out with one hashtag of all three joined by hyphens. The recipe's Categories
// field is the same input.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME && process.env.SIDECAR_BROWSER !== 'firefox' ? false : 'needs Chrome', timeout: 180000 };

async function paste(tab, sel, text) {
  assert.equal(await tab.evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)}).then(() => 'ok', (e) => e.message)`), 'ok');
  await tab.evaluate(`document.querySelector(${JSON.stringify(sel)}).focus()`);
  await tab.press('v', { meta: true, commands: ['paste'] });
  await sleep(300);
}
const chips = (tab, form) => tab.evaluate(`[...document.querySelectorAll('${form} .lf-chips .lf-chip > span:first-child')].map((e) => e.textContent)`);

test('a pasted list of topics or categories becomes one chip each, and one hashtag each', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!window.SidecarLongform && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(500);
    const mode = (name) => tab.evaluate(`[...document.querySelectorAll('.compose-mode')].find((b) => b.textContent.trim() === '${name}').click()`);
    await mode('Article');
    await sleep(300);

    const topics = '.lf-article .lf-chip-input';
    await paste(tab, topics, 'sidecar, nostr, design, branding, styleguide, typography, themes');
    assert.deepEqual(await chips(tab, '.lf-article'), ['sidecar', 'nostr', 'design', 'branding', 'styleguide', 'typography', 'themes']);
    assert.equal(await tab.evaluate(`document.querySelector('${topics}').value`), '');
    // Lines, and a run of #hashtags, split too; a repeat is not added twice.
    await paste(tab, topics, 'Lightning Network\nzaps');
    await paste(tab, topics, '#nostr #Long-form');
    assert.deepEqual((await chips(tab, '.lf-article')).slice(7), ['Lightning Network', 'zaps', 'Long-form']);
    // One topic pasted, with a space in it, is still one topic, left to finish typing.
    await paste(tab, topics, 'open source');
    assert.equal(await tab.evaluate(`document.querySelector('${topics}').value`), 'open source');
    await tab.evaluate(`document.querySelector('${topics}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);

    // Typed, a comma at a time: the box keeps the focus, so the next word lands in it.
    await tab.evaluate(`document.querySelector('${topics}').focus()`);
    await tab.type('coffee'); await tab.press(','); await sleep(150); await tab.type('tea'); await tab.press('Enter'); await sleep(150);
    assert.deepEqual((await chips(tab, '.lf-article')).slice(-2), ['coffee', 'tea']);
    assert.equal(await tab.evaluate(`document.activeElement === document.querySelector('${topics}')`), true, 'the box lost its focus');
    await tab.evaluate(`for (let i = 0; i < 2; i++) [...document.querySelectorAll('.lf-article .lf-chip-x')].pop().click()`);
    // Typed, with another script's comma: Arabic's ، and the full-width ， an input method commits.
    await tab.evaluate(`document.querySelector('${topics}').focus()`);
    await tab.type('قهوة،');
    await tab.type('咖啡，');
    assert.deepEqual((await chips(tab, '.lf-article')).slice(-2), ['قهوة', '咖啡']);
    await tab.evaluate(`for (let i = 0; i < 2; i++) [...document.querySelectorAll('.lf-article .lf-chip-x')].pop().click()`);
    assert.equal(await tab.evaluate(`document.querySelector('${topics}').placeholder`), 'Add topics, separated by commas');

    // The hashtags as they go out, in Preview.
    await tab.evaluate(`(() => { const f = document.querySelector('.lf-article .lf-title'); f.value = 'T'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await tab.evaluate(`[...document.querySelectorAll('.lf-article .lf-body-tabs .compose-tab')].find((b) => b.textContent.trim() === 'Preview').click()`);
    await sleep(300);
    assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.lf-article-preview .lf-review-tag')].map((e) => e.textContent)`),
      ['#sidecar', '#nostr', '#design', '#branding', '#styleguide', '#typography', '#themes', '#lightning-network', '#zaps', '#long-form', '#open-source']);

    // The recipe's Categories: the same input.
    await mode('Recipe');
    await sleep(300);
    assert.equal(await tab.evaluate(`document.querySelector('.lf-recipe .lf-chip-input').placeholder`), 'Add categories, separated by commas');
    await paste(tab, '.lf-recipe .lf-chip-input', 'Soup, Vegan');
    assert.equal((await chips(tab, '.lf-recipe')).length, 2, 'the categories did not split: ' + JSON.stringify(await chips(tab, '.lf-recipe')));
  } finally { x.close(); }
  assert.deepEqual(x.errors, []);
});
