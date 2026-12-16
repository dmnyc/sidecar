'use strict';

// EDIT AN ARTICLE FROM READS, in the real extension against a relay on localhost. The row's
// menu offers Edit article (not on a recipe); the full-size composer opens it in the Article
// tab, filled from the event, says Publish replaces it, and publishes back to the same
// address with the date it first went out, without asking about the address. An article
// draft of another piece is never replaced unasked.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const NOW = () => Math.floor(Date.now() / 1000);
const COVER = 'https://img.example.com/coupe.png';

const PANE = '#modal .bm-scroll:not(.hidden)';
const rowOf = (title) => `[...document.querySelectorAll('${PANE} .bm-item')].find((r) => r.querySelector('.rd-title').textContent === ${JSON.stringify(title)})`;
async function openReads(x) {
  await x.evaluate(`document.getElementById('bookmarks-btn').click()`);
  await x.waitFor(`!!document.querySelector('#modal .modal-tab[aria-label="Reads"]')`, 10000);
  await x.evaluate(`document.querySelector('#modal .modal-tab[aria-label="Reads"]').click()`);
  await x.waitFor(`document.querySelectorAll('${PANE} .rd-title').length === 2`, 15000);
}
const menuItems = (x, title) => x.evaluate(`(() => { ${rowOf(title)}.querySelector('.notif-more-btn').click();
  return [...${rowOf(title)}.querySelectorAll('.notif-more-item')].map((b) => b.textContent); })()`);
const pressEdit = (x, title) => x.evaluate(`[...${rowOf(title)}.querySelectorAll('.notif-more-item')].find((b) => b.textContent === 'Edit article').click()`);

function seed(x) {
  const now = NOW();
  x.put({ kind: 10002, created_at: now - 9000, tags: [['r', x.relay.url]], content: '' }, 'me');
  x.put({ kind: 30023, created_at: now - 600, content: '## The coupe\n\nDrawn by the numbers.', tags: [
    ['d', 'the-house-style'], ['title', 'The House Style'], ['published_at', String(now - 5000)], ['summary', 'Why it looks the way it does.'],
    ['image', COVER], ['t', 'sidecar'], ['t', 'design'], ['client', 'Sidecar'],
    ['imeta', 'url ' + COVER, 'm image/png', 'alt The coupe, measured'],
  ] }, 'me');
  x.put({ kind: 30023, created_at: now - 700, content: 'Soup', tags: [['d', 'pea-soup'], ['title', 'Pea soup'], ['t', 'zapcooking']] }, 'me');
  return now - 5000;
}

async function waitComposer(tab) {
  for (let i = 0; i < 60 && !(await tab.evaluate(`!!window.SidecarLongform && !!window.SidecarComposePublish && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
  await sleep(600);
}
const STUB = `(() => {
  window.__published = []; window.__asked = 0;
  const api = window.SidecarComposePublish;
  api.findOwn = async (d) => { window.__asked++; return [{ created_at: 1, tags: [['d', d], ['title', 'Taken']] }]; };
  api.send = async (template) => {
    window.__published.push(template);
    return { signed: { ...template, id: 'f'.repeat(64), pubkey: api.pubkey() }, report: { accepted: ['wss://relay.example/'], failed: [], total: 1 } };
  };
})()`;
const form = `(() => { const a = document.querySelector('.lf-article');
  return { mode: document.querySelector('.compose-mode.active').textContent.trim(), title: a.querySelector('.lf-title').value,
    summary: a.querySelector('.lf-summary').value, body: a.querySelector('.lf-body').value,
    topics: [...a.querySelectorAll('.lf-chip > span:first-child')].map((e) => e.textContent),
    cover: !!a.querySelector('img[src="${COVER}"]'), note: a.querySelector('.lf-edit-note').offsetParent ? a.querySelector('.lf-edit-text').textContent : '' }; })()`;

test('Edit article opens the piece in the full-size composer and publishes it back to its address', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const firstOut = seed(x);
    await x.reload();
    await openReads(x);
    assert.equal((await menuItems(x, 'The House Style'))[0], 'Edit article');
    assert.ok(!(await menuItems(x, 'Pea soup')).includes('Edit article'), 'a recipe offers Edit article');
    // No composer tab is open: the panel opens one at #edit (held here, opened below).
    await x.evaluate(`chrome.tabs.create = async (o) => { window.__created = o.url; return {}; }`);
    await pressEdit(x, 'The House Style');
    await x.waitFor(`!!window.__created`, 5000);
    const url = await x.evaluate('window.__created');
    assert.equal(url, `chrome-extension://${x.extId}/compose.html#edit`);
    assert.equal(await x.evaluate(`document.getElementById('modal').classList.contains('is-open')`), false, 'the sheet stayed open');

    const tab = await x.openPage(url);
    await waitComposer(tab);
    assert.deepEqual(await tab.evaluate(form), {
      mode: 'Article', title: 'The House Style', summary: 'Why it looks the way it does.', body: '## The coupe\n\nDrawn by the numbers.',
      topics: ['sidecar', 'design'], cover: true,
      note: `Editing your article published ${new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' }).format(firstOut * 1000)}. Publishing replaces it.`,
    });
    // Its address, from the note's copy button.
    await tab.evaluate(`window.__copied = null; navigator.clipboard.writeText = async (s) => { window.__copied = s; };`);
    await tab.evaluate(`document.querySelector('.lf-edit-copy').click()`);
    for (let i = 0; i < 20 && !(await tab.evaluate('window.__copied')); i++) await sleep(100);
    const addr = x.nt.decode(await tab.evaluate('window.__copied')).data;
    assert.deepEqual([addr.kind, addr.pubkey, addr.identifier], [30023, x.me, 'the-house-style']);
    // Said on the button: a check for a moment, read out to a screen reader.
    assert.equal(await tab.evaluate(`document.querySelector('.lf-edit-copy').innerHTML.includes('points="20 6 9 17 4 12"')`), true, 'the copy icon did not turn into a check');
    for (let i = 0; i < 30 && (await tab.evaluate(`(document.getElementById('sc-announce') || {}).textContent || ''`)) !== 'Copied'; i++) await sleep(100);
    assert.equal(await tab.evaluate(`(document.getElementById('sc-announce') || {}).textContent`), 'Copied');
    // Taken once: a reload does not fill it again over what was typed.
    assert.equal(await tab.evaluate(`chrome.storage.session.get('sidecar_edit_article').then((g) => !!g.sidecar_edit_article)`), false);

    await tab.evaluate(STUB);
    await tab.evaluate(`(() => { const f = document.querySelector('.lf-article .lf-title'); f.focus(); f.select(); document.execCommand('insertText', false, 'The House Style, revised'); })()`);
    await tab.evaluate(`document.getElementById('compose-post').click()`);
    for (let i = 0; i < 40 && (await tab.evaluate(`document.getElementById('compose-countdown').classList.contains('hidden')`)); i++) await sleep(100);
    await tab.evaluate(`[...document.querySelectorAll('#compose-countdown button')].find((b) => b.textContent === 'Publish').click()`);
    for (let i = 0; i < 20 && !(await tab.evaluate(`window.__published.length`)); i++) await sleep(250);
    const ev = (await tab.evaluate(`window.__published`))[0];
    const tag = (k) => ev.tags.filter((x2) => x2[0] === k).map((x2) => x2[1]);
    // Same address, first date kept, no question about the address, the cover's description kept.
    assert.deepEqual(tag('d'), ['the-house-style']);
    assert.deepEqual(tag('title'), ['The House Style, revised']);
    assert.deepEqual(tag('published_at'), [String(firstOut)]);
    assert.deepEqual(tag('t'), ['sidecar', 'design']);
    assert.ok(ev.tags.some((x2) => x2[0] === 'imeta' && x2.includes('alt The coupe, measured')), 'the cover lost its description');
    assert.equal(await tab.evaluate('window.__asked'), 0, 'asked about the address of an edit');
    await sleep(400);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-done-title').textContent`), 'Your article is updated.');

    // Edit again while that tab is on its receipt: it starts over on the article.
    await openReads(x);
    await menuItems(x, 'The House Style');
    await pressEdit(x, 'The House Style');
    await sleep(1500);
    await waitComposer(tab);
    const again = await tab.evaluate(form);
    assert.equal(again.mode, 'Article');
    assert.equal(again.title, 'The House Style');
    assert.equal(await tab.evaluate(`!!document.querySelector('.compose-done-title') && !!document.querySelector('.compose-done-title').offsetParent`), false, 'still on the receipt');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('an article draft of another piece is replaced only when you say so, in a composer already open', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    seed(x);
    await x.reload();
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'longform', value: { [pk]: { article: { title: 'Half written', summary: '', cover: [], topics: [], body: 'Mine', savedAt: Date.now() } } } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await waitComposer(tab);
    const ask = async () => {
      await openReads(x);
      await menuItems(x, 'The House Style');
      await pressEdit(x, 'The House Style');
      for (let i = 0; i < 40 && !(await tab.evaluate(`!!document.querySelector('.lf-confirm:not(.hidden)')`)); i++) await sleep(150);
      return tab.evaluate(`document.querySelector('.lf-confirm:not(.hidden) .confirm-msg').textContent`);
    };
    assert.equal(await ask(), 'Editing it replaces your unpublished article “Half written”.');
    await tab.evaluate(`[...document.querySelectorAll('.lf-confirm button')].find((b) => b.textContent === 'Cancel').click()`);
    await sleep(300);
    assert.equal(await tab.evaluate(`document.querySelector('.lf-article .lf-title').value`), 'Half written');
    assert.equal(await tab.evaluate(`document.querySelector('.lf-edit-note').offsetParent`), null);

    await ask();
    await tab.evaluate(`[...document.querySelectorAll('.lf-confirm button')].find((b) => b.textContent === 'Replace it').click()`);
    await sleep(400);
    assert.equal(await tab.evaluate(`document.querySelector('.lf-article .lf-title').value`), 'The House Style');
    // And saved as the account's article draft, still marked as the edit.
    await sleep(900);
    const saved = (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'longform' })).result[pk].article;
    assert.equal(saved.title, 'The House Style');
    assert.equal(saved.editOf, 'the-house-style');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
