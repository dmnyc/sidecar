'use strict';

// TYPING A DESCRIPTION LEAVES THE PAGE WHERE IT IS. Half a second after the last key the
// description saves itself, and that save drew every attachment again: for a moment the page was
// shorter, and where all of it then fit the window the browser went to the top and stayed there,
// with the field being typed in out of sight.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 120000 };
const media = (q) => [...[1, 2, 3].map((n) => ({ url: `https://image.example/${n}.jpg`, isVideo: false })), { quote: q }];

// Opens the third picture's description, types, waits out the autosave, and types again.
async function typeIn(page, root, scroller) {
  const look = () => page.evaluate(`(() => { const f = document.querySelector('${root} .compose-alt-text'); const r = f.getBoundingClientRect();
    return { top: Math.round(r.top), y: Math.round(${scroller}.scrollTop), focused: document.activeElement === f, value: f.value, chip: document.querySelectorAll('${root} .compose-thumb-alt')[2].textContent }; })()`);
  await page.evaluate(`document.querySelectorAll('${root} .compose-thumb-alt')[2].click()`);
  for (let i = 0; i < 24 && !(await page.evaluate(`document.activeElement?.className === 'compose-alt-text'`)); i++) await sleep(250);
  await page.evaluate(`document.querySelector('${root} .compose-alt-row').scrollIntoView({ block: 'end' })`);
  await sleep(500);
  const before = await look();
  assert.ok(before.y > 40, 'the page has to be scrolled for this to mean anything: ' + JSON.stringify(before));
  await page.type('A reed');
  await sleep(1600);
  const after = await look();
  assert.deepEqual([after.y, after.top], [before.y, before.top], 'the page moved under the field');
  assert.ok(after.focused);
  assert.equal(after.chip, '✓ ALT');
  await page.type(' boat');
  await sleep(1200);
  assert.equal((await look()).value, 'A reed boat');
  return before;
}

async function start() {
  const x = await startExtension();
  const note = x.put({ kind: 1, created_at: Math.floor(Date.now() / 1000) - 300, tags: [], content: 'Line one\n\nLine two\n\nLine three\n\nLine four\n\nLine five\n\nLine six' }, 'cal');
  await x.reload();
  const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
  const quote = 'nostr:' + await x.evaluate(`NostrTools.nip19.neventEncode({ id: ${JSON.stringify(note.id)}, author: ${JSON.stringify(note.pubkey)} })`);
  await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'Words', media: media(quote), savedAt: Date.now() } } });
  return { x, pk };
}

test('full-size composer: a description autosaves without moving the page', opts, async (t) => {
  let x, pk;
  try { ({ x, pk } = await start()); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    // Tall enough that the page without its attachments fits the window.
    await tab.viewport({ width: 1000, height: 900, scale: 1 });
    for (let i = 0; i < 60 && !(await tab.evaluate(`document.querySelectorAll('.compose-thumb-alt').length === 3 && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(1200);
    await typeIn(tab, 'body', 'document.scrollingElement');
    const saved = (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result[pk];
    assert.equal(saved.media[2].alt, 'A reed boat');
    // Nor does changing the order, which does draw the strip again.
    await tab.evaluate(`document.querySelectorAll('.compose-thumb-alt')[2].click(); scrollTo(0, 1e6)`);
    await sleep(300);
    const y = await tab.evaluate('scrollY');
    assert.ok(y > 40, 'nothing to scroll: ' + y);
    await tab.evaluate(`document.querySelector('.compose-thumb-move.right').click()`);
    await sleep(400);
    assert.equal(await tab.evaluate('scrollY'), y, 'moving a picture moved the page');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('panel composer: a description autosaves without moving the sheet', opts, async (t) => {
  let x;
  try { ({ x } = await start()); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const panel = await x.openPage(`chrome-extension://${x.extId}/sidepanel.html`);
    await panel.viewport({ width: 360, height: 640, scale: 1 });
    for (let i = 0; i < 60 && !(await panel.evaluate(`!!document.getElementById('compose-fab') && !document.getElementById('view-main').classList.contains('hidden')`)); i++) await sleep(250);
    await sleep(1200);
    await panel.evaluate(`document.getElementById('compose-fab').click()`); await sleep(600);
    await panel.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(1200);
    await panel.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /Resume/.test(b.textContent))?.click()`);
    for (let i = 0; i < 40 && !(await panel.evaluate(`document.querySelectorAll('#modal .compose-thumb-alt').length === 3`)); i++) await sleep(250);
    await sleep(800);
    await typeIn(panel, '#modal', `[document.getElementById('modal'), ...document.querySelectorAll('#modal *')].find((e) => e.scrollHeight > e.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.contains(document.querySelector('#modal .compose-alt-row')))`);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
