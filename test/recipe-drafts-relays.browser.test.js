'use strict';

// Recipe drafts kept on relays by Zap Cooking, against the REAL extension: listed in Saved
// drafts, opened in the recipe form with the recipe being written set aside, saved back to the
// copy they came from, and gone from the relays when deleted here. From the tab, and from the
// panel with and without the tab open.
//
// RECIPE_DRAFTS_SHOTS=<dir> also writes the list as it looked in the tab and the panel.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 100000 };
const SHOTS = process.env.RECIPE_DRAFTS_SHOTS || '';
const TITLES = ['Tomato Orzo Soup with Spinach', 'Flaky Buttery Biscuits', 'Kale Summer Salad', 'Cheesy Baked Shells',
  'No-Chop Chicken Soup with Rice', 'Buttery Beer Bread', 'Majestic and Moist Honey Cake', 'Curried Roasted Chickpea & Salmon Bowls'];

function selfCipher() {
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
  vm.runInContext(`
    const sk = Uint8Array.from('05'.repeat(32).match(/../g).map((h) => parseInt(h, 16)));
    const ck = NostrTools.nip44.v2.utils.getConversationKey(sk, NostrTools.getPublicKey(sk));
    this.enc = (s) => NostrTools.nip44.v2.encrypt(s, ck);
    this.dec = (s) => NostrTools.nip44.v2.decrypt(s, ck);
  `, ctx);
  return ctx;
}
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); }
  throw new Error('timed out: ' + fn);
}
const click = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`;
const row = (scope, title) => `[...document.querySelectorAll(${JSON.stringify(scope + ' .saved-draft')})].find((r) => r.querySelector('.saved-draft-snip').textContent === ${JSON.stringify(title)})`;
const titleNow = `(document.querySelector('.lf-recipe .lf-title') || {}).value`;

async function start(t) {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) { t.skip(e.message); return null; } throw e; }
  await x.reload();
  const { enc, dec } = selfCipher();
  const now = Math.floor(Date.now() / 1000);
  x.put({ kind: 10002, created_at: now - 5000, tags: [['r', x.relay.url]], content: '' }, 'me');
  x.put({ kind: 10013, created_at: now - 4000, tags: [], content: enc(JSON.stringify([['relay', x.relay.url]])) }, 'me');
  TITLES.forEach((title, i) => x.put({ kind: 31234, created_at: now - 100 - i,
    tags: [['d', 'draft_' + i], ['k', '30023'], ['draft-type', 'recipe'], ['expiration', String(now + 9000)]],
    content: enc(JSON.stringify({ kind: 30023, created_at: now, tags: [['title', title], ['t', 'zapcooking-gluten free'], ['preptime', '10 min']],
      content: "Quick.\n\n## Chef's Notes\nWarm.\n\n## Ingredients\n- 1 cup orzo\n\n## Directions\n1. Boil.\n" })) }, 'me'));
  await x.message({ type: 'SIDECAR_SECRET_SET', store: 'longform', value: { [x.me]: {
    recipe: { title: 'Creamy Parmesan Dip', ingredients: ['1 cup cream'], directions: [], categories: [], photos: [], savedAt: Date.now() - 1000 } } } });
  const stored = async () => (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'longform' })).result[x.me];
  const latest = (d) => x.relay.events.filter((e) => e.kind === 31234 && e.tags.some((tg) => tg[0] === 'd' && tg[1] === d)).sort((a, b) => b.created_at - a.created_at)[0];
  return { x, enc, dec, stored, latest };
}
async function openCompose(x, hash = '') {
  const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html${hash}`);
  await until(() => tab.evaluate(`!!document.querySelector('.compose-editor') && !!window.SidecarLongform && !document.documentElement.classList.contains('compose-booting')`), 15000);
  await sleep(500);
  return tab;
}

test('in the tab: eight recipes from Zap Cooking are listed, open, save back and delete', opts, async (t) => {
  const s = await start(t);
  if (!s) return;
  const { x, dec, stored, latest } = s;
  try {
    const tab = await openCompose(x);
    await until(() => tab.evaluate(click('.compose-drafts-btn:not(.hidden)')));
    await until(() => tab.evaluate(click('#compose-drafts-pane .relay-drafts-btn')));
    await until(() => tab.evaluate(`document.querySelectorAll('.relay-drafts .saved-draft').length === 8`));
    assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.relay-drafts .saved-draft-snip')].map((e) => e.textContent)`), TITLES);
    assert.deepEqual(await tab.evaluate(`[...new Set([...document.querySelectorAll('.relay-drafts .saved-draft-label')].map((e) => e.textContent))]`), ['Recipe']);
    assert.doesNotMatch(await tab.evaluate(`document.querySelector('.relay-drafts').innerText`), /does not draft yet|No drafts found/);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot(path.join(SHOTS, 'tab.png')); }

    await tab.evaluate(`${row('.relay-drafts', TITLES[0])}.querySelector('.saved-draft-open').click()`);
    await until(async () => (await tab.evaluate(titleNow)) === TITLES[0]);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-sheet').dataset.mode`), 'recipe');
    assert.deepEqual(await tab.evaluate(`window.SidecarLongform.stored().aside.map((d) => d.title)`), ['Creamy Parmesan Dip']);
    let mine = await stored();
    assert.deepEqual([mine.recipe.title, mine.recipe.relay.d, mine.recipe.ingredients[0], mine.recipe.directions[0]], [TITLES[0], 'draft_0', '1 cup orzo', 'Boil.']);

    // Edited here, its pointer stays, and saving it replaces the copy it came from.
    await tab.evaluate(`(() => { const e = document.querySelector('.lf-recipe .lf-title'); e.focus(); e.select(); document.execCommand('insertText', false, 'Orzo Soup, mine'); })()`);
    await until(async () => { const m = await stored(); return m.recipe.title === 'Orzo Soup, mine' && m.recipe.relay && m.aside; });
    assert.deepEqual((await stored()).recipe.categories, ['Gluten Free'], 'the category is not in Zap Cooking’s spelling');
    await tab.evaluate(click('.compose-drafts-btn'));
    await until(() => tab.evaluate(`!!${row('.lf-saved-drafts', 'Orzo Soup, mine')}`));
    assert.equal(await tab.evaluate(`${row('.lf-saved-drafts', 'Orzo Soup, mine')}.querySelector('.saved-draft-mark').classList.contains('is-stale')`), true);
    assert.equal(await tab.evaluate(`document.querySelectorAll('.lf-saved-drafts .saved-draft').length`), 2);
    if (SHOTS) await tab.screenshot(path.join(SHOTS, 'tab-local.png'));
    const before = latest('draft_0').created_at;
    await tab.evaluate(`${row('.lf-saved-drafts', 'Orzo Soup, mine')}.querySelector('.saved-draft-cloud').click()`);
    const back = await until(() => { const e = latest('draft_0'); return e.created_at > before && e; });
    const inner = JSON.parse(dec(back.content));
    assert.deepEqual(back.tags.find((tg) => tg[0] === 'draft-type'), ['draft-type', 'recipe']);
    assert.ok(inner.tags.some((tg) => tg[0] === 'title' && tg[1] === 'Orzo Soup, mine'));
    assert.match(inner.content, /## Ingredients\n- 1 cup orzo/);
    await until(() => tab.evaluate(`(() => { const r = ${row('.lf-saved-drafts', 'Orzo Soup, mine')}; const m = r && r.querySelector('.saved-draft-mark'); return !!m && !m.classList.contains('is-stale'); })()`));

    // The one set aside opens in its place, and the other keeps its copy.
    await tab.evaluate(`${row('.lf-saved-drafts', 'Creamy Parmesan Dip')}.querySelector('.saved-draft-open').click()`);
    await until(async () => (await tab.evaluate(titleNow)) === 'Creamy Parmesan Dip');
    mine = await stored();
    assert.deepEqual(mine.aside.map((d) => [d.title, d.relay.d]), [['Orzo Soup, mine', 'draft_0']]);
    assert.equal(mine.recipe.relay, undefined);

    // Deleted here, it is blanked there.
    await tab.evaluate(click('.compose-drafts-btn'));
    await until(() => tab.evaluate(`!!${row('.lf-saved-drafts', 'Orzo Soup, mine')}`));
    await sleep(600); // the list draws again as it opens, which puts the question back
    const trash = `${row('.lf-saved-drafts', 'Orzo Soup, mine')}.querySelector('.saved-draft-x:last-child').click()`;
    await tab.evaluate(trash);
    await tab.evaluate(`document.querySelector('.lf-saved-drafts .confirming .saved-draft-x:last-child').click()`);
    await until(() => latest('draft_0').content === '');
    assert.equal((await stored()).aside, undefined);
    assert.equal((await stored()).recipe.title, 'Creamy Parmesan Dip');
    await tab.close();
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('in the panel: a recipe opens in a new tab, or in the one already open', opts, async (t) => {
  const s = await start(t);
  if (!s) return;
  const { x, stored } = s;
  const openList = async () => {
    await x.waitFor(`!document.querySelector('#modal .saved-draft')`); // the last one has faded out
    await x.evaluate(click('#compose-fab'));
    await x.waitFor(`(() => { const b = document.getElementById('saved-drafts-btn'); return !!b && !b.hidden; })()`);
    await x.evaluate(click('#saved-drafts-btn'));
    await x.waitFor(`!!document.querySelector('#modal .relay-drafts')`);
    if (!(await x.evaluate(`document.querySelectorAll('#modal .relay-drafts .saved-draft').length`))) await x.evaluate(click('#modal .relay-drafts-btn'));
    await x.waitFor(`document.querySelectorAll('#modal .relay-drafts .saved-draft').length > 0`);
  };
  const composeTabs = async () => (await x.targets()).filter((g) => g.type === 'page' && /compose\.html/.test(g.url));
  try {
    await openList();
    assert.equal(await x.evaluate(`document.querySelectorAll('#modal .relay-drafts .saved-draft').length`), 8);
    for (const w of [320, 390]) {
      await x.evaluate(`(document.body.style.width = '${w}px', document.fonts.ready.then(() => true))`);
      // The kind never wraps, and no row runs past the list.
      assert.deepEqual(await x.evaluate(`[...document.querySelectorAll('#modal .saved-draft')].filter((r) => r.scrollWidth > r.clientWidth + 1 || r.querySelector('.saved-draft-label').getClientRects().length !== 1 || r.querySelector('.saved-draft-open').offsetHeight > 90).map((r) => [r.innerText, r.scrollWidth, r.clientWidth, r.querySelector('.saved-draft-label').getClientRects().length, r.querySelector('.saved-draft-open').offsetHeight])`), [], 'a row does not fit at ' + w);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await x.screenshot(path.join(SHOTS, `panel-${w}.png`)); }
    }
    await x.evaluate(`document.body.style.width = ''`);

    await x.evaluate(`${row('#modal .relay-drafts', TITLES[1])}.querySelector('.saved-draft-open').click()`);
    const target = await until(async () => (await composeTabs())[0]);
    const tab = await x.attachTarget(target.targetId || target.id);
    await tab.waitFor(`${titleNow} === ${JSON.stringify(TITLES[1])}`);
    assert.deepEqual((await stored()).aside.map((d) => d.title), ['Creamy Parmesan Dip']);

    await tab.evaluate('window.close()').catch(() => {});
    await until(async () => !(await composeTabs()).length);

    // The one set aside, picked in the panel, changes places with it.
    await openList();
    await x.evaluate(`${row('#modal .lf-saved-drafts', 'Creamy Parmesan Dip')}.querySelector('.saved-draft-open').click()`);
    const second = await x.attachTarget((await until(async () => (await composeTabs())[0])).targetId);
    await second.waitFor(`${titleNow} === 'Creamy Parmesan Dip'`);
    assert.deepEqual((await stored()).aside.map((d) => d.title), [TITLES[1]]);
    await second.evaluate('window.close()').catch(() => {});
    await until(async () => !(await composeTabs()).length);

    // The list up in the panel, then a tab opened: that tab takes the pick itself.
    await openList();
    const third = await openCompose(x);
    await x.evaluate(`${row('#modal .relay-drafts', TITLES[2])}.querySelector('.saved-draft-open').click()`);
    await until(async () => (await third.evaluate(titleNow)) === TITLES[2]);
    assert.equal((await composeTabs()).length, 1);
    await sleep(900); // past an autosave: nothing the tab held comes back over it
    const mine = await stored();
    assert.deepEqual([mine.recipe.title, mine.recipe.relay.d, mine.aside.map((d) => d.title)], [TITLES[2], 'draft_2', [TITLES[1], 'Creamy Parmesan Dip']]);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a note written back as a recipe by another app opens as a note, and saving it mends it', opts, async (t) => {
  const s = await start(t);
  if (!s) return;
  const { x, enc, stored, latest } = s;
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 31234, created_at: now - 5, tags: [['d', '7f3c9a'], ['k', '30023'], ['draft-type', 'recipe'], ['expiration', String(now + 9000)]],
      content: enc(JSON.stringify({ kind: 30023, created_at: now, tags: [], content: 'Not a recipe at all\n' })) }, 'me');
    const tab = await openCompose(x);
    await until(() => tab.evaluate(click('.compose-drafts-btn:not(.hidden)')));
    await until(() => tab.evaluate(click('#compose-drafts-pane .relay-drafts-btn')));
    await until(() => tab.evaluate(`document.querySelectorAll('.relay-drafts .saved-draft').length === 9`));
    assert.equal(await tab.evaluate(`${row('.relay-drafts', 'Not a recipe at all')}.querySelector('.saved-draft-label').textContent`), 'Your note');
    await tab.evaluate(`${row('.relay-drafts', 'Not a recipe at all')}.querySelector('.saved-draft-open').click()`);
    await until(async () => (await tab.evaluate(`document.querySelector('.compose-editor').innerText.trim()`)) === 'Not a recipe at all');
    assert.equal(await tab.evaluate(`document.querySelector('.compose-sheet').dataset.mode`), 'note');
    assert.equal((await stored()).recipe.title, 'Creamy Parmesan Dip');
    await tab.evaluate(click('.compose-drafts-btn'));
    await until(() => tab.evaluate(click('.saved-draft-current .saved-draft-cloud')));
    await until(() => latest('7f3c9a').tags.some((tg) => tg[0] === 'k' && tg[1] === '1'));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a draft that updates a published recipe says so, cannot go out as a second one, and keeps its address', opts, async (t) => {
  const s = await start(t);
  if (!s) return;
  const { x, enc, dec, stored, latest } = s;
  try {
    const now = Math.floor(Date.now() / 1000);
    const theirs = [['published_at', '1700000000'], ['d', 'plum-cake-x1'], ['zapcooking-exact', '{"otherSections":[]}', 'ab'.repeat(32)]];
    x.put({ kind: 31234, created_at: now - 50, tags: [['d', 'draft_pub'], ['k', '30023'], ['draft-type', 'recipe']],
      content: enc(JSON.stringify({ kind: 30023, pubkey: x.me, created_at: now, content: 'Quick.\n\n## Ingredients\n- plums\n\n## Directions\n1. Bake.\n',
        tags: [...theirs, ['title', 'Plum Cake'], ['image', 'https://example.com/p.jpg'], ['t', 'zapcooking-cake']] })) }, 'me');
    const tab = await openCompose(x);
    const note = `(() => { const n = document.querySelector('.lf-rec-note'); return !!n && n.offsetHeight > 0; })()`;
    const post = `document.getElementById('compose-post').disabled`;
    await until(() => tab.evaluate(click('.compose-drafts-btn:not(.hidden)')));
    await until(() => tab.evaluate(click('#compose-drafts-pane .relay-drafts-btn')));
    await until(() => tab.evaluate(`!!${row('.relay-drafts', 'Plum Cake')}`));
    await tab.evaluate(`${row('.relay-drafts', 'Plum Cake')}.querySelector('.saved-draft-open').click()`);
    await until(async () => (await tab.evaluate(titleNow)) === 'Plum Cake');
    await until(() => tab.evaluate(note));
    assert.equal(await tab.evaluate(`document.querySelector('.lf-missing') ? document.querySelector('.lf-missing').offsetHeight : 0`), 0, 'nothing else is what holds it');
    assert.equal(await tab.evaluate(post), true);
    if (SHOTS) for (const width of [320, 390, 1280]) await tab.screenshot(path.join(SHOTS, `published-${width}.png`), { width, height: 800 });

    // Written on, saved by the form, then to the relays: the details go back with it.
    await tab.evaluate(`(() => { const e = document.querySelector('.lf-recipe .lf-title'); e.focus(); e.select(); document.execCommand('insertText', false, 'Plum Cake, better'); })()`);
    await until(async () => (await stored()).recipe.title === 'Plum Cake, better');
    assert.deepEqual((await stored()).recipe.keep.tags, theirs);
    assert.deepEqual([await tab.evaluate(note), await tab.evaluate(post)], [true, true]);
    await tab.evaluate(click('.compose-drafts-btn'));
    await until(() => tab.evaluate(`!!${row('.lf-saved-drafts', 'Plum Cake, better')}`));
    const before = latest('draft_pub').created_at;
    await tab.evaluate(`${row('.lf-saved-drafts', 'Plum Cake, better')}.querySelector('.saved-draft-cloud').click()`);
    const inner = JSON.parse(dec((await until(() => { const e = latest('draft_pub'); return e.created_at > before && e; })).content));
    for (const tg of theirs) assert.ok(inner.tags.some((y) => JSON.stringify(y) === JSON.stringify(tg)), tg[0]);
    assert.equal(inner.pubkey, x.me);

    // Another recipe in the form is not held back by it.
    await tab.evaluate(`${row('.lf-saved-drafts', 'Creamy Parmesan Dip')}.querySelector('.saved-draft-open').click()`);
    await until(async () => (await tab.evaluate(titleNow)) === 'Creamy Parmesan Dip');
    assert.equal(await tab.evaluate(note), false);
    assert.equal((await stored()).recipe.keep, undefined);
    await tab.close();
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
