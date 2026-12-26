'use strict';

// THE PAGE A QUOTED NOTE LINKS TO IS A CARD UNDER THE NOTE, in place of the bare address: in
// the Quoting block and in Preview. Built with the real composer code and the real styles in
// a real Chrome; only the note and what is known about the page are made up.
//
//     node --test test/quote-link-card.browser.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const SHOTS = process.env.SIDECAR_SHOTS || os.tmpdir();
const LINK = 'https://zap.cooking/recipe/chilaquiles';

const SETUP = `(() => {
  window.qt = { n: 0, asked: [], answer: async () => ({ title: 'Quick Chilaquiles', description: 'With eggs and salsa verde, in twenty minutes', image: null, site: 'Zap Cooking' }) };
  qt.make = (content) => {
    const id = (++qt.n).toString(16).padStart(64, '0');
    const note = { id, kind: 1, pubkey: 'ab'.repeat(32), content, tags: [], created_at: 1 };
    const composer = window.SidecarCore.installComposer({
      NT: NostrTools, applyAvatar() {}, shortNpub: (s) => s.slice(0, 12), cachedProfile: () => null,
      fetchPreviewProfile: async () => null, relayUrls: async () => ['wss://relay.example'],
      poolGet: async () => note, poolQuerySync: async () => [note],
      call: (m) => { qt.asked.push(m.url); return qt.answer(m.url); },
    });
    return { composer, ref: 'nostr:' + NostrTools.nip19.noteEncode(id) };
  };
  qt.host = document.createElement('div');
  qt.host.className = 'compose-thumbs';
  qt.host.style.cssText = 'position:fixed;inset:20px auto auto 20px;width:320px;z-index:99999;display:flex;flex-wrap:wrap;background:var(--bg)';
  document.body.append(qt.host);
  qt.quote = (content) => { qt.asked.length = 0; const m = qt.make(content); qt.host.replaceChildren(m.composer.buildQuoteBlock(m.ref, {})); };
  qt.read = () => {
    const card = qt.host.querySelector('.link-card'), body = qt.host.querySelector('.reply-target-body, .embed-body');
    return { cards: qt.host.querySelectorAll('.link-card').length, href: card && card.getAttribute('href'), title: card && card.querySelector('.link-card-title').textContent,
      text: body.textContent, inside: !!(card && body.contains(card)), more: (qt.host.querySelector('.show-toggle') || {}).textContent || '', asked: [...qt.asked],
      wide: qt.host.scrollWidth > qt.host.clientWidth };
  };
})()`;

test('the page a quoted note links to is a card', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const page = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
  try {
    await page.evaluate(SETUP);
    const quote = async (content, shot) => {
      await page.evaluate(`qt.quote(${JSON.stringify(content)})`);
      await sleep(250);
      await page.screenshot(path.join(SHOTS, 'quote-link-' + (shot || 'last') + '.png')); // a frame, which Show more waits for
      return page.evaluate('qt.read()');
    };

    let r = await quote(`For Christmas morning.\n${LINK}?a`, 'end');
    assert.deepEqual([r.cards, r.href, r.title, r.text, r.inside, r.more, r.wide], [1, LINK + '?a', 'Quick Chilaquiles', 'For Christmas morning.', false, '', false]);

    r = await quote(`I read ${LINK}?b, and liked it`, 'middle');
    assert.deepEqual([r.cards, r.asked, r.text], [1, [LINK + '?b'], `I read ${LINK}?b, and liked it`], 'a link inside a sentence stays');

    r = await quote(`Good (see ${LINK}?h).`);
    assert.deepEqual([r.asked, r.text], [[LINK + '?h'], `Good (see ${LINK}?h).`], 'the bracket is not part of the address');
    r = await quote('On https://en.wikipedia.org/wiki/Mole_(sauce)');
    assert.deepEqual(r.asked, ['https://en.wikipedia.org/wiki/Mole_(sauce)'], 'and one that belongs to it stays');

    r = await quote('See https://cdn.example/a.jpg and `https://example.com/api`');
    assert.deepEqual([r.cards, r.asked], [0, []], 'a picture and a link in code get no card');

    r = await quote(`First ${LINK}?1 then ${LINK}?2`);
    assert.deepEqual([r.cards, r.asked], [1, [LINK + '?1']], 'one card, for the first link');

    r = await quote('word '.repeat(80) + LINK + '?e', 'long');
    assert.deepEqual([r.cards, r.more], [1, 'Show more']);
    await page.evaluate(`qt.host.querySelector('.show-toggle').click()`);
    r = await page.evaluate('qt.read()');
    assert.deepEqual([r.cards, r.more, r.text.trim()], [1, 'Show less', 'word '.repeat(80).trim()]);

    // Redrawn while the page is still loading: the same answer, asked for once.
    await page.evaluate(`(() => { const old = qt.answer; let go; qt.answer = () => new Promise((d) => { go = d; }); qt.asked.length = 0;
      const m = qt.make('Look ${LINK}?d'); qt.host.replaceChildren(m.composer.buildQuoteBlock(m.ref, {}));
      setTimeout(() => { qt.host.replaceChildren(m.composer.buildQuoteBlock(m.ref, {})); setTimeout(() => { old().then(go); qt.answer = old; }, 100); }, 100); })()`);
    await sleep(500);
    r = await page.evaluate('qt.read()');
    assert.deepEqual([r.cards, r.asked.length], [1, 1], 'a redraw keeps the card');

    // Preview of the post.
    await page.evaluate(`(() => { const m = qt.make('Look ${LINK}?f'); qt.host.replaceChildren(); m.composer.renderNotePreview(qt.host, 'Mine\\n' + m.ref); })()`);
    await sleep(400);
    await page.screenshot(path.join(SHOTS, 'quote-link-preview.png'));
    r = await page.evaluate('qt.read()');
    assert.deepEqual([r.cards, r.text], [1, 'Look']);

    // Nothing known about the page: the link stays as it was.
    await page.evaluate(`qt.answer = async () => { throw new Error('offline'); }`);
    r = await quote(`Look ${LINK}?c`);
    assert.deepEqual([r.cards, r.text, r.asked.length], [0, `Look ${LINK}?c`, 1]);
  } finally { await page.close(); await x.close(); }
});
