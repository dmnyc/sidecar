'use strict';

// A NOTE MARKED SENSITIVE GOES OUT WITH ITS CONTENT WARNING, from both composers, and the mark
// does not carry over to the next note. What reaches the relay is the check: the NIP-36
// ['content-warning', ''] tag on the signed event, not a line of source.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no browser found', timeout: 180000 };

async function openComposer(x, page) {
  const tab = await x.openPage(`chrome-extension://${x.extId}/${page === 'panel' ? 'sidepanel' : 'compose'}.html`);
  if (page === 'panel') {
    await tab.viewport({ width: 380, height: 820, scale: 1 });
    for (let i = 0; i < 40 && !(await tab.evaluate(`!!document.getElementById('compose-fab')`)); i++) await sleep(250);
    await sleep(800);
  } else {
    await tab.viewport({ width: 1100, height: 820, scale: 1 });
  }
  const ED = page === 'panel' ? '#modal .compose-editor' : '.compose-editor';
  const POST = page === 'panel' ? `document.querySelector('#modal .actions .primary')` : `document.getElementById('compose-post')`;
  let opened = false;
  const open = async () => {
    // The tab shows its done view after a post; a fresh load is a fresh note.
    if (page !== 'panel' && opened) { await tab.evaluate('location.reload()', { wait: false }); await sleep(1500); }
    opened = true;
    if (page === 'panel') {
      await tab.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
      await tab.evaluate(`document.getElementById('compose-note-btn').click()`); await sleep(800);
    }
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('${ED}') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await sleep(600);
    await tab.evaluate(`(() => { const ed = document.querySelector('${ED}'); ed.innerHTML = ''; ed.focus(); ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(200);
  };
  return {
    open,
    type: async (text) => { await tab.evaluate(`document.querySelector('${ED}').focus()`); await tab.type(text); await sleep(500); },
    markSensitive: async () => {
      await tab.evaluate(`document.querySelector('.compose-more-btn:not([hidden])').click()`); await sleep(400);
      await tab.evaluate(`document.querySelector('[data-option="sensitive"] .compose-ios-switch').click()`); await sleep(150);
      await tab.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(400);
    },
    post: async () => { await tab.evaluate(`${POST}.click()`); await sleep(600); },
  };
}
const notes = (x) => x.relay.events.filter((e) => e.kind === 1 && e.pubkey === x.me);
async function nthNote(x, n) {
  for (let i = 0; i < 40 && notes(x).length < n; i++) await sleep(250);
  return notes(x)[n - 1];
}

for (const PAGE of ['panel', 'compose']) {
  const where = PAGE === 'panel' ? 'the panel' : 'the full-size composer';
  test(`in ${where}, a note marked sensitive is published with a NIP-36 content warning, and the next one is not`, opts, async (t) => {
    let x;
    try { x = await startExtension({ settings: { noteCountdown: false } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.reload();
      const c = await openComposer(x, PAGE);
      await c.open();
      await c.type('Spoilers ahead');
      await c.markSensitive();
      await c.post();
      const first = await nthNote(x, 1);
      assert.ok(first, 'nothing was published');
      assert.equal(first.content, 'Spoilers ahead');
      assert.deepEqual(first.tags.filter((tg) => tg[0] === 'content-warning'), [['content-warning', '']]);

      await sleep(800);
      await c.open();
      await c.type('Nothing to hide');
      await c.post();
      const second = await nthNote(x, 2);
      assert.ok(second, 'the second note was not published');
      assert.equal(second.content, 'Nothing to hide');
      assert.deepEqual(second.tags.filter((tg) => tg[0] === 'content-warning'), [], 'the sensitive mark carried over to the next note');
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}
