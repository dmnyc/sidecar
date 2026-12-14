'use strict';

// A QUOTED ARTICLE SHOWS ITS FACE, in the real extension: the cover, the title and the
// summary its author tagged, in the Quoting block under the text and in the preview's card.
// Before, both showed the title and nothing else. A plain note quoted the same way keeps its
// text, and an article whose cover is not an http(s) address shows no picture.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

// A real 2x1 PNG, so the cover has something to load.
function png() {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, 255, 160, 27, 189, 161, 255]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function seed(x, text, media) {
  const pk = (await x.message({ type: 'SIDECAR_GET_STATE' })).result.activePubkey;
  await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [pk]: { text, media, savedAt: Date.now() } } });
}

const face = (root) => `(() => {
  const f = ${root} && ${root}.querySelector('.article-face');
  if (!f) return null;
  const im = f.querySelector('.article-face-cover');
  const q = (s) => { const e = f.querySelector(s); return e ? e.textContent : null; };
  return { compact: f.classList.contains('is-compact'), cover: im ? im.getAttribute('src') : null, loaded: !!im && im.complete && im.naturalWidth > 0,
    referrer: im ? im.referrerPolicy : null, title: q('.article-face-title'), summary: q('.article-face-summary') };
})()`;

test('a quoted article shows its cover, title and summary in the Quoting block and the preview', opts, async (t) => {
  let x;
  const cover = png();
  try {
    x = await startExtension({ relayOptions: { http: (req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(cover); } } });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const now = Math.floor(Date.now() / 1000);
    const image = `http://127.0.0.1:${x.relay.port}/cover.png`;
    const article = x.put({ kind: 30023, created_at: now - 600, tags: [['d', 'house-style'], ['title', 'The House Style'], ['summary', 'A signer should feel like a place you trust.'], ['image', image]], content: '# Long form\n\nThe body is not shown.' }, 'bea');
    const naddr = await x.evaluate(`'nostr:' + NostrTools.nip19.naddrEncode({ kind: 30023, pubkey: ${JSON.stringify(article.pubkey)}, identifier: 'house-style', relays: [${JSON.stringify(x.relay.url)}] })`);
    await seed(x, 'If you have ever wondered why it looks the way it does.\n\n' + naddr, [{ quote: naddr }]);

    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    let got = null;
    for (let i = 0; i < 80 && !(got && got.loaded); i++) { await sleep(250); got = await tab.evaluate(face(`document.querySelector('.quote-block')`)); }
    assert.ok(got, 'the Quoting block shows no article face');
    assert.deepEqual(got, { compact: true, cover: image, loaded: true, referrer: 'no-referrer', title: 'The House Style', summary: 'A signer should feel like a place you trust.' });
    assert.equal(await tab.evaluate(`document.querySelector('.quote-block').textContent.includes('The body is not shown')`), false, 'the article body leaked into the block');
    assert.equal(await tab.evaluate(`!!document.querySelector('.quote-block .show-toggle')`), false, 'an article face offers Show more');

    // The preview's card: the cover across the top, then the words.
    await tab.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Preview' && b.offsetParent).click()`);
    let card = null;
    for (let i = 0; i < 80 && !(card && card.loaded); i++) { await sleep(250); card = await tab.evaluate(face(`document.querySelector('.compose-preview .note-embed')`)); }
    assert.ok(card, 'the preview card shows no article face');
    assert.deepEqual(card, { compact: false, cover: image, loaded: true, referrer: 'no-referrer', title: 'The House Style', summary: 'A signer should feel like a place you trust.' });
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a quoted note keeps its text, and an article cover that is not http(s) is not shown', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const now = Math.floor(Date.now() / 1000);
    const note = x.put({ kind: 1, created_at: now - 600, tags: [], content: 'Just a plain note.' }, 'bea');
    const article = x.put({ kind: 30023, created_at: now - 600, tags: [['d', 'odd'], ['title', 'Odd cover'], ['image', 'javascript:alert(1)']], content: 'x' }, 'bea');
    const nevent = await x.evaluate(`'nostr:' + NostrTools.nip19.neventEncode({ id: ${JSON.stringify(note.id)}, relays: [${JSON.stringify(x.relay.url)}] })`);
    const naddr = await x.evaluate(`'nostr:' + NostrTools.nip19.naddrEncode({ kind: 30023, pubkey: ${JSON.stringify(article.pubkey)}, identifier: 'odd', relays: [${JSON.stringify(x.relay.url)}] })`);

    await seed(x, 'a note\n\n' + nevent, [{ quote: nevent }]);
    let tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    let text = null;
    for (let i = 0; i < 60 && !(text && text.includes('Just a plain note')); i++) { await sleep(250); text = await tab.evaluate(`(() => { const b = document.querySelector('.quote-block .reply-target-body'); return b ? b.textContent : null; })()`); }
    assert.ok(text && text.includes('Just a plain note.'), 'the note lost its text: ' + text);
    assert.equal(await tab.evaluate(`!!document.querySelector('.quote-block .article-face')`), false);
    await tab.close();

    await seed(x, 'an article\n\n' + naddr, [{ quote: naddr }]);
    tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    let got = null;
    for (let i = 0; i < 60 && !got; i++) { await sleep(250); got = await tab.evaluate(face(`document.querySelector('.quote-block')`)); }
    assert.ok(got, 'the article shows no face');
    assert.equal(got.title, 'Odd cover');
    assert.equal(got.cover, null, 'a javascript: cover became a picture');
    assert.equal(got.summary, null);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
