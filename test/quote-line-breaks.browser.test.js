'use strict';

// A NOTE SHOWN IN THE COMPOSER KEEPS ITS LINE BREAKS, in the real extension: the quoted note
// and the note being answered, in the panel's composer and the full-size one. Every paragraph
// ran into the next. Measured where the words are drawn, not read from the text, which had
// the line breaks all along.
//
//     node --test test/quote-line-breaks.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const SHOTS = process.env.SIDECAR_SHOTS || '';
const shot = (name) => path.join(SHOTS || os.tmpdir(), 'quote-line-breaks-' + name + '.png');

// "Its own line." is set off by U+2028, the line separator some apps write in place of a
// newline: Chrome draws nothing for it. Over 240 characters, so the quote is cut and offers Show more; the last lines are only in
// the whole note.
const NOTE = 'First paragraph.\n\nSecond paragraph.\u2028Its own line.\n\n' +
  'A longer paragraph that takes the note past what the block shows at once. '.repeat(4).trim() +
  '\n\nLast paragraph.\nLast line.';

async function until(tab, expr) {
  for (let i = 0; i < 60; i++) { if (await tab.evaluate(expr)) return; await sleep(250); }
  throw new Error('timed out: ' + expr);
}

// Where each phrase is drawn, in line heights below the first one, and whether anything
// sticks out sideways.
const lines = (root, phrases) => `(() => {
  const body = document.querySelector(${JSON.stringify(root + ' .reply-target-body')});
  const at = (phrase) => {
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const i = n.data.indexOf(phrase);
      if (i < 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + phrase.length);
      return r.getClientRects()[0].top;
    }
    return null;
  };
  const tops = ${JSON.stringify(phrases)}.map(at);
  const lh = parseFloat(getComputedStyle(body).lineHeight);
  return { rows: tops.map((y) => y === null ? null : Math.round((y - tops[0]) / lh)), wide: body.scrollWidth > body.clientWidth + 1, height: body.getBoundingClientRect().height };
})()`;
const START = ['First paragraph.', 'Second paragraph.', 'Its own line.', 'A longer paragraph'];
const START_ROWS = [0, 2, 3, 5];

// The whole note, opened: the last two lines sit on rows of their own.
async function checkOpen(tab, root, label) {
  const got = await tab.evaluate(lines(root, [...START, 'Last paragraph.', 'Last line.']));
  assert.deepEqual(got.rows.slice(0, 4), START_ROWS, label + ': the opened note lost its line breaks');
  assert.equal(got.rows[5] - got.rows[4], 1, label + ': the last line runs into the one before it');
  assert.equal(got.wide, false, label + ': the note is wider than its block');
  assert.ok(got.height <= 321, label + ': the opened note is not bounded: ' + got.height);
}

test('a quoted note keeps its line breaks in the panel and the full-size composer', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const note = x.put({ kind: 1, created_at: Math.floor(Date.now() / 1000) - 600, tags: [], content: NOTE }, 'bea');
    const nevent = await x.evaluate(`'nostr:' + NostrTools.nip19.neventEncode({ id: ${JSON.stringify(note.id)}, relays: [${JSON.stringify(x.relay.url)}] })`);
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text: 'See this', media: [{ quote: nevent }], savedAt: Date.now() } } });

    const check = async (tab, root, label) => {
      await until(tab, `(document.querySelector('${root} .reply-target-body') || {}).textContent?.includes('First paragraph.')`);
      await tab.screenshot(shot(label)); // draws a frame, which Show more waits for
      const got = await tab.evaluate(lines(root, START));
      assert.deepEqual(got.rows, START_ROWS, label + ': the quoted note lost its line breaks');
      assert.equal(got.wide, false, label + ': the quoted note is wider than its block');
      assert.ok(got.height <= 109, label + ': the closed quote grew: ' + got.height);
      await until(tab, `!!document.querySelector('${root} .show-toggle')`);
      await tab.evaluate(`document.querySelector('${root} .show-toggle').click()`);
      await checkOpen(tab, root, label);
      await tab.screenshot(shot(label + '-open'));
    };

    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    await check(tab, '.quote-block', 'full-size');
    await tab.close();

    await x.front();
    await x.evaluate(`document.getElementById('compose-fab').click()`); await sleep(400);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    const resume = `[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Resume draft')`;
    await until(x, `!!${resume} || !!document.querySelector('#modal .quote-block')`);
    await x.evaluate(`(() => { const b = ${resume}; if (b) b.click(); })()`);
    await check(x, '#modal .quote-block', 'panel');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the note being answered keeps its line breaks in the panel and the full-size composer', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea]], content: '' }, 'me');
    const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
    const answered = x.put({ kind: 1, created_at: now - 600, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: NOTE }, 'bea');
    await x.reload();

    // The bell, then the reply button on Bea's row.
    const replyBtn = `document.querySelector('#modal .notif-act[data-reply-note]')`;
    let opened = false;
    for (let i = 0; i < 15 && !opened; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1500);
      opened = await x.evaluate(`!!${replyBtn}`);
      if (!opened) { await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`); await sleep(800); }
    }
    assert.ok(opened, 'the bell showed no reply button');
    await x.evaluate(`${replyBtn}.click()`);
    await until(x, `!!document.querySelector('#modal .reply-target .reply-target-body')`);
    await x.screenshot(shot('reply-panel'));
    const got = await x.evaluate(lines('#modal .reply-target', START));
    assert.deepEqual(got.rows, START_ROWS, 'the note being answered lost its line breaks in the panel');
    assert.ok(got.height <= 109, 'the closed reply block grew: ' + got.height);
    await until(x, `!!document.querySelector('#modal .reply-target .show-toggle')`);
    await x.evaluate(`document.querySelector('#modal .reply-target .show-toggle').click()`);
    await checkOpen(x, '#modal .reply-target', 'reply in the panel');

    // The full-size tab shows the whole note at once.
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {
      [pk + '|r:' + answered.id]: { text: '', media: [], savedAt: Date.now(), replyTo: { id: answered.id, pubkey: answered.pubkey, kind: 1, tags: answered.tags, content: NOTE } },
    } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html?reply=${answered.id}`);
    await until(tab, `(document.querySelector('#compose-reply-target .reply-target-body') || {}).textContent?.includes('First paragraph.')`);
    await checkOpen(tab, '#compose-reply-target', 'reply in the full-size composer');
    await tab.screenshot(shot('reply-full-size'));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
