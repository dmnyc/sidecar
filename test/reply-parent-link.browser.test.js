'use strict';

// A reply shows a way to the thread it belongs to. Started from the bell, the composer shows
// the one note being answered; the conversation around it is the client's to show, so the
// "Replying to" block carries "Open in <client>", which opens that note in the client the
// posting account chose. In the panel it is a row under the quote, beside Show more when the
// note was cut, and opens through openInClient; in the full-size tab it is a link to a new
// tab. Run in the real extension, from a real bell row.
//
// SIDECAR_SHOTS=<dir> also saves screenshots of both.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const SHOTS = process.env.SIDECAR_SHOTS || '';
const NT = _internals.nostrTools();

async function until(tab, expr) {
  for (let i = 0; i < 60; i++) { if (await tab.evaluate(expr)) return; await sleep(250); }
  throw new Error('timed out: ' + expr);
}

async function bellReply(x) {
  const now = Math.floor(Date.now() / 1000);
  x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'Bea' }) }, 'bea');
  x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea]], content: '' }, 'me');
  const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
  // Long enough to be cut, so Show more and the link share the footer.
  const long = 'Might just be something? '.repeat(20).trim();
  const fromBea = x.put({ kind: 1, created_at: now - 600, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: long }, 'bea');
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
  await x.waitFor(`!!document.querySelector('#modal .reply-target .reply-target-open')`, 15000);
  // Show more goes in after layout, on an animation frame, and the harness's panel page is
  // hidden, so frames wait for something to draw one. A screenshot does.
  await x.screenshot(path.join(os.tmpdir(), 'reply-parent-link-panel.png'), { width: 360, height: 800 });
  await x.waitFor(`!!document.querySelector('#modal .reply-target-foot .show-toggle')`, 5000).catch(() => {});
  return fromBea;
}

// Where the footer's two controls sit, against the block and each other.
const footLayout = `(() => {
  const block = document.querySelector('#modal .reply-target').getBoundingClientRect();
  const foot = document.querySelector('#modal .reply-target-foot');
  const open = foot.querySelector('.reply-target-open');
  const more = foot.querySelector('.show-toggle');
  const o = open.getBoundingClientRect(), m = more.getBoundingClientRect();
  return { text: open.title, dir: getComputedStyle(foot).direction,
    inside: o.left >= block.left - 1 && o.right <= block.right + 1 && m.left >= block.left - 1 && m.right <= block.right + 1,
    apart: o.left >= m.right || m.left >= o.right, sameRow: Math.abs(o.top - m.top) < 8,
    moreFirst: getComputedStyle(foot).direction === 'rtl' ? m.left > o.left : m.left < o.left,
    short: /is-(short|icon)/.test(open.className), label: open.getAttribute('aria-label'),
    moreWhole: more.scrollWidth <= more.clientWidth + 1,
    title: open.title };
})()`;

test('a reply from the bell links to the note it answers, in the chosen client', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: { defaultClient: 'primal' } });
    const fromBea = await bellReply(x);

    const panel = await x.evaluate(`(() => {
      const foot = document.querySelector('#modal .reply-target-foot');
      const open = foot.querySelector('.reply-target-open');
      const more = foot.querySelector('.show-toggle');
      const body = document.querySelector('#modal .reply-target-body').getBoundingClientRect();
      const o = open.getBoundingClientRect();
      const block = document.querySelector('#modal .reply-target').getBoundingClientRect();
      return { text: [...open.querySelectorAll('.open-in-words, .open-in-name')].map((e) => e.textContent).join(''), title: open.title, label: open.getAttribute('aria-label'), more: more ? more.textContent : null,
        sameRow: more ? Math.abs(more.getBoundingClientRect().top - o.top) < 4 : null,
        below: o.top >= body.bottom - 1, insideRight: o.right <= block.right + 1,
        // The cut is faded on the text, so the controls under it stay at full strength.
        fadeOnText: /gradient/.test(getComputedStyle(document.querySelector('#modal .reply-target-body')).webkitMaskImage)
          && getComputedStyle(document.querySelector('#modal .reply-target'), '::after').content === 'none'
          && getComputedStyle(foot).webkitMaskImage === 'none' };
    })()`);
    assert.equal(panel.text, 'Open in Primal', 'the link does not name the chosen client');
    assert.equal(panel.title, panel.text, 'the full label is not the tooltip');
    assert.equal(panel.more, 'More', 'a long note lost its Show more');
    assert.ok(panel.sameRow, 'Show more and the link are not on one row');
    assert.ok(panel.below, 'the link is not under the quote');
    assert.ok(panel.insideRight, 'the link runs past the block');
    assert.ok(panel.fadeOnText, 'the fade is not on the cut text, so it dims the controls under it');
    if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel.png'));

    // Pressed: the note opens in the client, through openInClient. The tab calls are
    // recorded and not made: a real client loading would ask the signer for a key, and the
    // approval that brings up outranks the composer (by design; the draft is kept).
    await x.evaluate(`(() => {
      window.__calls = [];
      for (const n of ['create', 'update']) chrome.tabs[n] = (...a) => { __calls.push({ call: n, args: a.filter((v) => typeof v !== 'function') }); return Promise.resolve({ id: -1 }); };
    })()`);
    await x.evaluate(`document.querySelector('#modal .reply-target-open').click()`);
    await sleep(1000);
    const calls = await x.calls();
    const nav = calls.find((c) => (c.call === 'create' || c.call === 'update') && c.args.some((a) => a && a.url));
    assert.ok(nav, 'pressing the link opened nothing: ' + JSON.stringify(calls));
    const url = nav.args.find((a) => a && a.url).url;
    assert.match(url, /^https:\/\/primal\.net\//, 'it did not open in Primal: ' + url);
    const code = url.match(/(nevent1[02-9ac-hj-np-z]+|note1[02-9ac-hj-np-z]+)/);
    assert.ok(code, 'no note address in ' + url);
    const decoded = NT.decode(code[1]);
    const id = decoded.type === 'note' ? decoded.data : decoded.data.id;
    assert.equal(id, fromBea.id, 'it opened some other note than the one being answered');
    // The composer is still there to come back to.
    assert.ok(await x.evaluate(`!!document.querySelector('#modal .compose-editor') && !document.getElementById('modal').classList.contains('is-closing')`), 'opening the thread closed the composer');

    // The full-size tab draws the same link, to the same note.
    const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {
      [pk + '|r:' + fromBea.id]: { text: '', media: [], savedAt: Date.now(), replyTo: { id: fromBea.id, pubkey: fromBea.pubkey, kind: 1, tags: fromBea.tags, content: fromBea.content } },
    } });
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html?reply=${fromBea.id}`);
    await until(tab, `!!document.querySelector('#compose-reply-target .reply-target-open')`);
    const link = await tab.evaluate(`(() => { const a = document.querySelector('#compose-reply-target .reply-target-open'); return { text: [...a.querySelectorAll('.open-in-words, .open-in-name')].map((e) => e.textContent).join(''), title: a.title, href: a.href, target: a.target, count: document.querySelectorAll('#compose-reply-target .reply-target-open').length }; })()`);
    assert.equal(link.text, 'Open in Primal');
    assert.equal(link.title, link.text, 'the full label is not the tooltip');
    assert.equal(link.target, '_blank');
    assert.equal(link.count, 1, 'the link was drawn more than once');
    const tabCode = link.href.match(/(nevent1[02-9ac-hj-np-z]+|note1[02-9ac-hj-np-z]+)/);
    const td = NT.decode(tabCode[1]);
    assert.equal(td.type === 'note' ? td.data : td.data.id, fromBea.id);
    if (SHOTS) await tab.screenshot(path.join(SHOTS, 'tab.png'), { width: 900, height: 800, scale: 1 });

    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('the footer holds at panel width: right to left, the pseudo-locale, a long client name', opts, async (t) => {
  for (const language of ['ar', 'en-XA']) {
    let x;
    try { x = await startExtension({ settings: { language } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      // A custom client is named by whoever added it, at whatever length they chose.
      const label = 'My very own self-hosted Nostr reader with a long name';
      await x.message({ type: 'SIDECAR_SET_SETTINGS', settings: {
        defaultClient: 'custom:reader.example',
        customClients: { 'custom:reader.example': { label, url: 'https://reader.example/e/{ne}', profile: 'https://reader.example/p/{np}', urlForm: 'nevent', profileForm: 'npub' } },
      } });
      await bellReply(x);
      const f = await x.evaluate(footLayout);
      assert.ok(f.text.includes(label), language + ': the link does not name the custom client: ' + f.text);
      if (language === 'ar') assert.equal(f.dir, 'rtl', 'the footer is not right to left in Arabic');
      assert.ok(f.inside, language + ': a footer control runs past the block');
      assert.ok(f.sameRow && f.apart, language + ': Show more and the link overlap or wrap');
      assert.ok(f.moreFirst, language + ': Show more is not at the start of the row');
      assert.ok(f.moreWhole, language + ': Show more was squeezed');
      // Quote instead is between them, so a name this long has no room: the link says Open, or
      // is an arrow, named by its tooltip and its label. With the row to itself it is words, cut at the
      // name's own end.
      assert.deepEqual([f.short, f.label], [true, f.text], language + ': the link is not short, or lost its name');
      await x.evaluate(`document.querySelector('#modal .mode-switch-btn').remove(); document.querySelector('#modal .show-toggle').remove();`);
      await x.screenshot(path.join(os.tmpdir(), 'reply-parent-link-panel.png'), { width: 361, height: 800 });
      await sleep(200);
      const alone = await x.evaluate(`(() => { const o = document.querySelector('#modal .reply-target-open'), n = o.querySelector('.open-in-name'); return { short: /is-(short|icon)/.test(o.className), clipped: n.scrollWidth > n.clientWidth + 1, words: [...o.querySelectorAll('.open-in-words')].every((w) => w.scrollWidth <= w.clientWidth + 1) }; })()`);
      assert.deepEqual(alone, { short: false, clipped: true, words: true }, language);
      assert.equal(f.title, f.text, language + ': the full label is not the tooltip');
      if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel-' + language + '.png'), { width: 360, height: 800 });
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  }
});
