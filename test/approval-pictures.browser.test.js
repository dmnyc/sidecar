'use strict';
// A site writes the note on an approval card, so opening the card must not fetch that note's
// pictures, videos or link previews: each would tell whoever wrote it that you are looking.
// Counted at the server, on both surfaces, in the real extension.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('NOTHING IN A NOTE IS FETCHED UNTIL IT IS ASKED FOR', { skip: CHROME ? false : 'no Chrome found', timeout: 120000 }, async (t) => {
  const hits = [];
  const site = http.createServer((q, r) => {
    if (q.url === '/') { r.setHeader('content-type', 'text/html'); return r.end('<!doctype html><title>app</title><p>app'); }
    if (q.url !== '/favicon.ico') hits.push(q.url);
    r.setHeader('content-type', 'image/png'); r.end(PNG);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${site.address().port}`;
  let x;
  try { x = await startExtension(); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const quoted = x.put({ kind: 1, created_at: 1700000000, tags: [], content: `Quoted ${at}/quoted.png` }, 'bea');
    await x.reload();
    const ref = await x.evaluate(`NostrTools.nip19.noteEncode('${quoted.id}')`);
    const page = await x.openPage(at + '/');
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })');
    const content = `Look ${at}/one.png and ${at}/two.mp4 and https://127.0.0.1:1/story nostr:${ref}`;
    await page.evaluate(`window.nostr.signEvent({ kind: 1, content: ${JSON.stringify(content)}, tags: [], created_at: Math.floor(Date.now() / 1000) }).then(() => 0, () => 0)`, { wait: false });
    const labels = (root) => `[...document.querySelectorAll('${root} .note-media-held')].map((b) => b.textContent)`;
    await x.waitFor(`${labels('#approval-preview')}.length === 3`, 15000); // the third is in the quoted note
    assert.deepEqual(await x.evaluate(labels('#approval-preview')), ['Show image', 'Show video', 'Show image']);
    assert.equal(await x.evaluate(`document.querySelectorAll('#approval-preview .link-card').length`), 0, 'a link was looked up');
    if (process.env.SHOT) { await sleep(400); await x.screenshot(process.env.SHOT + '-panel.png'); }

    const { head } = (await x.message({ type: 'SIDECAR_GET_PENDING' })).result;
    const popup = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${head.id}`);
    for (let i = 0; i < 50 && (await popup.evaluate(labels('#preview'))).length < 2; i++) await sleep(100);
    assert.deepEqual(await popup.evaluate(labels('#preview')), ['Show image', 'Show video']);
    await sleep(1000);
    assert.deepEqual(hits, [], 'fetched before anyone asked');

    const show = (root) => `document.querySelector('${root} .note-media-held').click()`;
    await popup.evaluate(show('#preview'));
    for (let i = 0; i < 50 && !hits.length; i++) await sleep(100);
    assert.deepEqual(hits, ['/one.png']);
    assert.equal(await popup.evaluate(`document.activeElement.className`), 'ev-media', 'the focus was dropped');
    await popup.close().catch(() => {});

    await x.evaluate(show('#approval-preview'));
    await x.waitFor(`(() => { const i = document.querySelector('#approval-preview img.note-media'); return i && i.naturalWidth > 0; })()`, 5000);
    // Opened stays opened when the view is redrawn.
    const mode = (l) => `[...document.querySelectorAll('#approval-preview .evpreview-mode')].find((b) => b.textContent.trim() === '${l}').click()`;
    await x.evaluate(mode('Raw')); await x.evaluate(mode('Formatted'));
    assert.equal(await x.evaluate(`!!document.querySelector('#approval-preview img.note-media')`), true);
    assert.ok(hits.every((h) => h === '/one.png'), 'something else was fetched: ' + hits);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); site.close(); }
});
