'use strict';

// PICTURES WAIT FOR THE POST, in the real extension. A picture picked, pasted or dropped into a
// note is kept in this browser and uploads only when the note goes out: so one removed again,
// or a post never made, leaves nothing on the person's server.
//
// What this proves, against the real panel, the real full-size composer and the real worker:
//   - a picked or pasted picture sends nothing until Post
//   - choosing or pasting a picture never stripes the Media button: nothing is uploading
//   - Post uploads before the review countdown, striping each thumbnail as it goes, and the
//     countdown then shows the link; canceling it and posting again sends nothing twice, and
//     the note goes out with the URL and its imeta
//   - a picture removed before Post is never uploaded, and its copy here is deleted
//   - a picture missing from this browser stops Post instead of publishing without it
//   - Save to relays uploads first, and the copy on the relays carries the URL
//   - the panel handing the draft to the full-size composer keeps the picture
//   - Upload media now sends one picture early, in both composers, and Post does not send it again
//
// Uploads go to a stub: fetch is wrapped in the page, and the account's Blossom server is
// https://blossom.test, answered there. Nothing leaves the machine.
//
// STAGED_SHOTS=<dir> writes what the panel looked like with pictures waiting.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const SHOTS = process.env.STAGED_SHOTS || '';
const BLOSSOM = 'https://blossom.test';

// fetch, wrapped: the Blossom server answers here, and any other request for the outside
// world is refused and written down, so an upload to anywhere else is seen.
const STUB = `(() => {
  if (window.__stubbed) return true;
  window.__stubbed = true; window.__uploads = []; window.__external = [];
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url === '${BLOSSOM}/upload') {
      if (window.__hold) await window.__hold; // a test holding the upload open
      const buf = await new Response(init.body).arrayBuffer();
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
      window.__uploads.push({ hex, bytes: buf.byteLength, at: Date.now() });
      return new Response(JSON.stringify({ url: '${BLOSSOM}/' + hex + '.png', sha256: hex }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (/^https?:/i.test(url) && !/^https?:\\/\\/127\\.0\\.0\\.1/.test(url)) {
      window.__external.push(url);
      return new Response('', { status: 404 });
    }
    return real(input, init);
  };
  return true;
})()`;

// A real picture, made in the page: 640x480, two colors.
const PNG = (shade) => `(async () => {
  const c = new OffscreenCanvas(640, 480); const g = c.getContext('2d');
  g.fillStyle = '${shade}'; g.fillRect(0, 0, 640, 480); g.fillStyle = '#f4d35e'; g.beginPath(); g.arc(320, 240, 120, 0, 7); g.fill();
  return c.convertToBlob({ type: 'image/png' });
})()`;
const pick = (input, name, shade) => `(async () => {
  const f = new File([await ${PNG(shade)}], ${JSON.stringify(name)}, { type: 'image/png' });
  const dt = new DataTransfer(); dt.items.add(f);
  const el = document.querySelector(${JSON.stringify(input)});
  if (!el) return false;
  el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;
const paste = (editor, name, shade) => `(async () => {
  const f = new File([await ${PNG(shade)}], ${JSON.stringify(name)}, { type: 'image/png' });
  const dt = new DataTransfer(); dt.items.add(f);
  const ed = document.querySelector(${JSON.stringify(editor)});
  ed.focus();
  ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  return true;
})()`;
const type = (editor, text) => `(() => { const ed = document.querySelector(${JSON.stringify(editor)}); ed.focus(); ed.textContent = ${JSON.stringify(text)}; ed.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const click = (selector) => `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`;
const clickText = (selector, text) => `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)}); if (!e) return false; e.click(); return true; })()`;
// How many pictures this browser holds for drafts.
const STORED = `new Promise((res) => { const r = indexedDB.open('sidecar-staged-media', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
  r.onsuccess = () => { const q = r.result.transaction('files').objectStore('files').getAll(); q.onsuccess = () => res(q.result.map((x) => ({ id: x.id, blob: !!x.blob, url: x.url || '' }))); }; })`;
// Thumbnails drawn from this browser and actually decoded.
const STAGED_THUMBS = (scope) => `[...document.querySelectorAll('${scope} .compose-thumb img')].filter((i) => i.src.startsWith('blob:') && i.naturalWidth > 0).length`;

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
  return { enc: ctx.enc, dec: ctx.dec };
}

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); }
  throw new Error('timed out');
}

async function boot(settings) {
  const x = await startExtension({ settings });
  // The account's Blossom server, on its relay, where the uploader looks for it.
  x.put({ kind: 10063, created_at: Math.floor(Date.now() / 1000) - 60, tags: [['server', BLOSSOM]], content: '' }, 'me');
  await x.reload();
  await x.evaluate(STUB);
  return x;
}
async function openPanelComposer(x, { resume = false } = {}) {
  await x.evaluate(click('#compose-note-btn'));
  await sleep(600);
  await x.evaluate(clickText('#modal button', resume ? 'Resume draft' : 'Start fresh'));
  await x.waitFor(`!!document.querySelector('#modal .compose-editor')`);
}
const ED = '#modal .compose-editor';
// WHAT AN UPLOAD LOOKS LIKE, read the same way wherever it was started: the picture's
// thumbnail, its row in the attachments list, the row's button, and the Media button.
// The row's own Upload button and Post must both give exactly UPLOADING_LOOK.
const uploadLook = (scope) => `(() => {
  const thumb = document.querySelector('${scope} .compose-thumb');
  const row = document.querySelector('${scope} .compose-media-row.is-staged');
  const btn = row && row.querySelector('.compose-media-upload');
  const media = document.querySelector('${scope} .compose-add');
  return {
    thumbStriped: !!thumb && thumb.classList.contains('is-uploading'),
    rowText: row ? row.querySelector('.compose-media-url').textContent : null,
    rowMarked: !!row && row.classList.contains('is-uploading'),
    rowButtonHeld: !!btn && btn.disabled && btn.getAttribute('aria-busy') === 'true' && btn.classList.contains('is-busy'),
    mediaButtonStriped: !!media && (media.classList.contains('is-uploading') || media.disabled),
  };
})()`;
const UPLOADING_LOOK = { thumbStriped: true, rowText: 'Uploading…', rowMarked: true, rowButtonHeld: true, mediaButtonStriped: false };
const openList = (scope) => `(() => { if (!document.querySelector('${scope} .compose-media-row')) document.querySelector('${scope} .compose-media-toggle').click(); return true; })()`;
const uploads = (page) => page.evaluate('window.__uploads.length');
const externalUploads = async (page) => (await page.evaluate('window.__external')).filter((u) => /upload|nostr\.build/i.test(u));

test('in the panel: nothing uploads until Post, a removed picture never does, and Post uploads before the countdown', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: true, noteCountdownSecs: 5 }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    // NO STRIPES FOR A PICTURE. It is prepared and kept here, not uploaded, so the Media
    // button never sweeps or dims, even for the moment preparing it takes.
    await x.evaluate(`(() => { const b = document.querySelector('#modal .compose-add'); window.__mediaBusy = []; new MutationObserver(() => { if (b.classList.contains('is-uploading') || b.disabled) window.__mediaBusy.push(b.className); }).observe(b, { attributes: true }); })()`);
    // Picked with the Media button, and pasted.
    assert.ok(await x.evaluate(pick('#modal input[type=file]', 'garden.png', '#2b6cb0')));
    // The thumbnail is up, and nothing was sent for it.
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb').length === 1`);
    await sleep(300);
    assert.equal(await uploads(x), 0, 'picking a picture uploaded it');
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 1`);
    assert.ok(await x.evaluate(paste(ED, 'image.png', '#9b2c2c')));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb').length === 2`);
    await sleep(300);
    assert.equal(await uploads(x), 0, 'pasting a picture uploaded it');
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 2`);
    await x.evaluate(type(ED, 'Two pictures, waiting'));
    await sleep(700); // the autosave
    assert.equal(await uploads(x), 0, 'a picture was uploaded before Post');
    assert.deepEqual(await x.evaluate('window.__mediaBusy'), [], 'the Media button showed an upload for a picture kept here');
    assert.deepEqual(await externalUploads(x), []);
    let stored = await x.evaluate(STORED);
    assert.equal(stored.length, 2);
    assert.ok(stored.every((r) => r.blob));
    // The draft holds them by their local ids, no URL. Waited for: the autosave is a timer,
    // and under load it lands later than any fixed sleep.
    const draft = await until(async () => {
      const d = (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result[x.me];
      return d && d.media && d.media.length === 2 && d;
    });
    assert.equal(draft.media.length, 2);
    assert.ok(draft.media.every((m) => m.localId && !m.url), 'the saved draft has URLs in it');
    // The drawer counts them, names them, and offers to send each one now.
    await x.evaluate(click('#modal .compose-media-toggle'));
    assert.match(await x.evaluate(`document.querySelector('#modal .compose-media-note').innerText`), /2 attachments[\s\S]*garden\.png[\s\S]*image\.png/);
    assert.deepEqual(await x.evaluate(`[...document.querySelectorAll('#modal .compose-media-upload')].map((b) => b.getAttribute('aria-label'))`), ['Upload media now', 'Upload media now']);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await x.screenshot(path.join(SHOTS, 'panel-staged-thumbnails.png')); }
    // Preview draws them from this browser.
    await x.evaluate(clickText('#modal .compose-tab', 'Preview'));
    await x.waitFor(`[...document.querySelectorAll('#modal .compose-preview img.note-media')].filter((i) => i.src.startsWith('blob:') && i.naturalWidth > 0).length === 2`);
    if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel-staged-preview.png'));
    await x.evaluate(clickText('#modal .compose-tab', 'Write'));

    // Removed before Post: its copy here goes, and it is never uploaded.
    assert.ok(await x.evaluate(`(() => { document.querySelectorAll('#modal .compose-thumb')[1].querySelector('.compose-thumb-x').click(); return true; })()`));
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb').length === 1`);
    stored = await until(async () => { const s = await x.evaluate(STORED); return s.length === 1 && s; });
    assert.equal(stored.length, 1);

    // POST UPLOADS FIRST, THEN COUNTS DOWN. Held open, so what it looks like while it goes can
    // be seen: the thumbnail striped, as its own upload button stripes it.
    await x.evaluate(openList('#modal'));
    await x.waitFor(`!!document.querySelector('#modal .compose-media-row.is-staged')`);
    await x.evaluate(`(() => { window.__hold = new Promise((r) => { window.__release = r; }); return true; })()`);
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb.is-uploading').length === 1`);
    assert.deepEqual(await x.evaluate(uploadLook('#modal')), UPLOADING_LOOK, 'Post’s upload looks different from the row’s own');
    if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel-uploading-from-post.png'));
    // The stripes keep to the picture's lower third.
    const band = await x.evaluate(`(() => { const e = document.querySelector('#modal .compose-thumb.is-uploading'); const s = getComputedStyle(e, '::after'); return { share: parseFloat(s.height) / e.clientHeight, bottom: s.bottom, left: s.left, right: s.right }; })()`);
    assert.ok(Math.abs(band.share - 1 / 3) < 0.02, 'the stripes cover ' + band.share + ' of the picture');
    assert.deepEqual([band.bottom, band.left, band.right], ['0px', '0px', '0px']);
    // FOLDED, THE LINE UNDER THE THUMBNAILS SAYS IT. Open, the row says "Uploading…" and the
    // line keeps its count; folded, the stripes were the only sign, so the line takes the word.
    const line = `(() => { const l = document.querySelector('#modal .compose-media-toggle-label'); return [l.textContent, l.classList.contains('is-uploading')]; })()`;
    assert.deepEqual(await x.evaluate(line), ['1 attachment', false], 'with the rows open, the line lost its count');
    await x.evaluate(click('#modal .compose-media-toggle'));
    assert.deepEqual(await x.evaluate(line), ['Uploading…', true], 'folded, the line does not say the picture is going up');
    if (SHOTS) await x.screenshot(path.join(SHOTS, 'panel-uploading-folded.png'));
    assert.equal(await x.evaluate(`!!document.querySelector('#modal .countdown-ring')`), false, 'the countdown started before the upload finished');
    await x.evaluate(`(() => { window.__hold = null; window.__release(); return true; })()`);
    // By the time the countdown is up the picture has gone, and the countdown shows its
    // link: when it ends the note goes straight out.
    await x.waitFor(`!!document.querySelector('#modal .countdown-ring')`);
    assert.equal(await uploads(x), 1, 'the countdown started before the picture went up');
    const shownUrl = await x.evaluate(`document.querySelector('#modal .countdown-preview').innerHTML.match(/https:\\/\\/blossom\\.test\\/[0-9a-f]{64}\\.png/)?.[0] || ''`);
    assert.ok(shownUrl, 'the countdown does not show the uploaded link');
    // Canceled: back to the editor, the picture now a link, and nothing sent again.
    await x.evaluate(clickText('#modal .actions button', 'Cancel'));
    await x.waitFor(`!!document.querySelector('${ED}')`);
    await sleep(300);
    assert.equal(await uploads(x), 1, 'canceling the countdown sent the picture again');
    assert.equal(await x.evaluate(STAGED_THUMBS('#modal')), 0, 'the uploaded picture still shows as waiting');
    assert.deepEqual(await x.evaluate(line), ['1 attachment', false], 'the line still says Uploading… after the upload');

    // Post again, and Post now: no second upload, and the note goes out with its URL.
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    await x.waitFor(`!!document.querySelector('#modal .countdown-ring')`);
    await x.evaluate(clickText('#modal .actions button', 'Post now'));
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.pubkey === x.me && e.content.startsWith('Two pictures')));
    const up = await x.evaluate('window.__uploads');
    assert.equal(up.length, 1, 'only the picture still attached was uploaded');
    const url = BLOSSOM + '/' + up[0].hex + '.png';
    assert.equal(note.content, 'Two pictures, waiting\n\n' + url);
    assert.equal(shownUrl, url, 'the countdown showed a different link from the one posted');
    const imeta = note.tags.find((tg) => tg[0] === 'imeta');
    assert.deepEqual(imeta.slice(0, 5), ['imeta', 'url ' + url, 'm image/png', 'x ' + up[0].hex, 'dim 640x480']);
    // And the blurred stand-in, read from the bytes that went up: four by three components
    // across a wide picture, so an 'L' and 28 characters.
    assert.equal(imeta.length, 6);
    assert.match(imeta[5], /^blurhash L[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{27}$/);
    assert.deepEqual(await externalUploads(x), []);
    // Its blob is gone from this browser.
    stored = await until(async () => { const s = await x.evaluate(STORED); return s.every((r) => !r.blob) && s; });
    assert.ok(stored.every((r) => !r.blob));
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('a picture missing from this browser stops Post rather than publishing without it', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    // A draft from another profile, say: its picture was never in this browser.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: { [x.me]: {
      text: 'Where did it go', media: [{ localId: 'stnothere', isVideo: false, mime: 'image/png', name: 'gone.png' }], savedAt: Date.now(),
    } } });
    await openPanelComposer(x, { resume: true });
    await x.waitFor(`!!document.querySelector('#modal .compose-thumb.is-missing')`);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await x.screenshot(path.join(SHOTS, 'panel-staged-missing.png')); }
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    await x.waitFor(`/no longer saved in this browser/.test(document.querySelector('#modal .error').textContent)`);
    await sleep(800);
    assert.ok(!x.relay.events.some((e) => e.kind === 1 && e.pubkey === x.me), 'the note went out without its picture');
    assert.equal(await uploads(x), 0);
    // Removing it lets the words go out.
    await x.evaluate(`document.querySelector('#modal .compose-thumb .compose-thumb-x').click()`);
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.pubkey === x.me));
    assert.equal(note.content, 'Where did it go');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Save to relays uploads first; the panel hands a waiting picture to the full-size composer, which posts it', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const { enc, dec } = selfCipher();
    // The account's private relays for drafts (NIP-37): this relay.
    x.put({ kind: 10013, created_at: Math.floor(Date.now() / 1000) - 60, tags: [], content: enc(JSON.stringify([['relay', x.relay.url]])) }, 'me');

    await openPanelComposer(x);
    assert.ok(await x.evaluate(pick('#modal input[type=file]', 'kept.png', '#276749')));
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 1`);
    await x.evaluate(type(ED, 'Saved with its picture'));
    await sleep(700);
    assert.equal(await uploads(x), 0);
    await x.evaluate(click('#modal .compose-drafts-btn'));
    await x.waitFor(`!!document.querySelector('#modal .saved-draft-current .saved-draft-cloud')`);
    await x.evaluate(click('#modal .saved-draft-current .saved-draft-cloud'));
    const wrap = await until(() => x.relay.events.find((e) => e.kind === 31234 && e.pubkey === x.me));
    const up = await x.evaluate('window.__uploads');
    assert.equal(up.length, 1, 'the picture did not go up before the draft was saved to relays');
    const inner = JSON.parse(dec(wrap.content));
    assert.equal(inner.content, 'Saved with its picture\n\n' + BLOSSOM + '/' + up[0].hex + '.png', 'another device would open it without the picture');
    // The local draft points at the uploaded file now, so Post will not send it again.
    await until(async () => {
      const d = (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result[x.me];
      return d && d.media[0] && d.media[0].url && !d.media[0].localId;
    });

    // A new note in the panel, with a picture waiting, handed to the full-size composer.
    await x.evaluate(clickText('#modal button', 'Back to composer'));
    await x.waitFor(`!!document.querySelector('${ED}')`);
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`); // posts the saved draft (already uploaded)
    await until(() => x.relay.events.find((e) => e.kind === 1 && e.content.startsWith('Saved with its picture')));
    assert.equal(await uploads(x), 1, 'Post uploaded a picture that had already gone up');
    await sleep(800);
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pick('#modal input[type=file]', 'handed.png', '#6b46c1')));
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 1`);
    await x.evaluate(type(ED, 'Finished in the tab'));
    await sleep(700);
    // Expand, for real: the panel saves the draft and hands it over. The tab it would open is
    // opened here instead, at the address it asked for, so the test can drive it.
    await x.evaluate(`(() => { window.__opened = null; chrome.tabs.create = (o) => { window.__opened = o.url; return Promise.resolve({ id: -1 }); }; return true; })()`);
    await x.evaluate(click('#modal .compose-expand'));
    const opened = await x.waitFor(`window.__opened`);
    await x.waitFor(`!document.querySelector('#modal .compose-editor')`);
    assert.match(opened, /compose\.html/);
    const tab = await x.openPage(opened);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await tab.evaluate(STUB);
    await until(() => tab.evaluate(`${STAGED_THUMBS('#compose-thumbs')} === 1`));
    // One more, picked in the tab: still nothing sent.
    assert.ok(await tab.evaluate(pick('#compose-actions input[type=file]', 'second.png', '#c05621')));
    await until(() => tab.evaluate(`${STAGED_THUMBS('#compose-thumbs')} === 2`));
    assert.equal(await uploads(tab), 0, 'the full-size composer uploaded a picture before Post');
    await tab.evaluate(`document.getElementById('compose-post').click()`);
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.content.startsWith('Finished in the tab')), 20000);
    const tabUps = await tab.evaluate('window.__uploads');
    assert.equal(tabUps.length, 2);
    assert.equal(note.content, 'Finished in the tab\n\n' + tabUps.map((u) => BLOSSOM + '/' + u.hex + '.png').join('\n'), 'in the strip’s order');
    assert.equal(note.tags.filter((tg) => tg[0] === 'imeta').length, 2);
    assert.deepEqual(await externalUploads(tab), []);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('Upload media now sends one picture early, its row becomes a link, and Post does not send it again', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: false }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pick('#modal input[type=file]', 'early.png', '#2b6cb0')));
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 1`);
    assert.ok(await x.evaluate(paste(ED, 'later.png', '#9b2c2c')));
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 2`);
    await x.evaluate(click('#modal .compose-media-toggle'));
    await x.waitFor(`document.querySelectorAll('#modal .compose-media-upload').length === 2`);
    assert.equal(await uploads(x), 0);
    // Tapped twice: one upload. Held open, so what it looks like while it goes can be seen:
    // its thumbnail striped, and its row saying so in the name's place.
    await x.evaluate(`(() => { window.__hold = new Promise((r) => { window.__release = r; }); return true; })()`);
    await x.evaluate(`(() => { const b = document.querySelector('#modal .compose-media-upload'); b.click(); b.click(); return true; })()`);
    await x.waitFor(`document.querySelectorAll('#modal .compose-thumb.is-uploading').length === 1`);
    assert.equal(await x.evaluate(`document.querySelectorAll('#modal .compose-thumb')[0].classList.contains('is-uploading')`), true, 'the wrong thumbnail is striped');
    assert.equal(await x.evaluate(`document.querySelector('#modal .compose-media-row.is-uploading .compose-media-url').textContent`), 'Uploading…');
    assert.equal(await x.evaluate(`document.querySelectorAll('#modal .compose-media-row.is-staged:not(.is-uploading)').length`), 1, 'the other picture still waits');
    assert.deepEqual(await x.evaluate(uploadLook('#modal')), UPLOADING_LOOK, 'the row’s own upload looks different from Post’s');
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await x.screenshot(path.join(SHOTS, 'panel-uploading-from-row.png')); }
    await x.evaluate(`(() => { window.__hold = null; window.__release(); return true; })()`);
    await x.waitFor(`document.querySelectorAll('#modal .compose-media-drawer .compose-media-copy').length === 1`);
    // Landed: its copy button shows the check, and nothing is striped.
    assert.equal(await x.evaluate(`document.querySelector('#modal .compose-media-drawer .compose-media-copy').classList.contains('did')`), true, 'no sign the upload finished');
    assert.equal(await x.evaluate(`document.querySelectorAll('#modal .compose-thumb.is-uploading').length`), 0);
    const up = await x.evaluate('window.__uploads');
    assert.equal(up.length, 1, 'one picture, once');
    const url = BLOSSOM + '/' + up[0].hex + '.png';
    // Its row is a link with a copy button now; the other still offers to upload.
    assert.equal(await x.evaluate(`document.querySelector('#modal .compose-media-drawer .compose-media-url:not(.is-staged *)').textContent`), url);
    assert.equal(await x.evaluate(`document.querySelectorAll('#modal .compose-media-upload').length`), 1);
    // The thumbnail draws from the link, and the saved draft keeps it.
    await x.waitFor(`[...document.querySelectorAll('#modal .compose-thumb img')].some((i) => i.src === ${JSON.stringify(url)})`);
    const draft = await until(async () => {
      const d = (await x.message({ type: 'SIDECAR_SECRET_GET', store: 'drafts' })).result[x.me];
      return d && d.media[0] && d.media[0].url === url && d;
    });
    assert.equal(draft.media[0].localId, undefined);
    assert.ok(draft.media[1].localId && !draft.media[1].url, 'the other waits for Post');
    const stored = await x.evaluate(STORED);
    assert.equal(stored.find((r) => r.url === url).blob, false, 'its copy here is let go');
    // Post sends only the one still waiting.
    await x.evaluate(type(ED, 'One early, one at Post'));
    await sleep(300);
    await x.evaluate(`document.querySelector('#modal .actions button.primary').click()`);
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.content.startsWith('One early')));
    const all = await x.evaluate('window.__uploads');
    assert.equal(all.length, 2, 'the early picture was sent again at Post');
    assert.equal(note.content, 'One early, one at Post\n\n' + url + '\n' + BLOSSOM + '/' + all[1].hex + '.png', 'in the strip’s order');

    // The full-size composer has the same button.
    await sleep(800);
    await openPanelComposer(x);
    assert.ok(await x.evaluate(pick('#modal input[type=file]', 'tab.png', '#6b46c1')));
    await x.waitFor(`${STAGED_THUMBS('#modal')} === 1`);
    await sleep(700);
    await x.evaluate(`(() => { window.__opened = null; chrome.tabs.create = (o) => { window.__opened = o.url; return Promise.resolve({ id: -1 }); }; return true; })()`);
    await x.evaluate(click('#modal .compose-expand'));
    const opened = await x.waitFor(`window.__opened`);
    const tab = await x.openPage(opened);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await tab.evaluate(STUB);
    await until(() => tab.evaluate(`${STAGED_THUMBS('#compose-thumbs')} === 1`));
    await tab.evaluate(click('.compose-media-toggle'));
    await until(() => tab.evaluate(`document.querySelectorAll('.compose-media-upload').length === 1`));
    await tab.evaluate(click('.compose-media-upload'));
    await until(() => tab.evaluate(`document.querySelectorAll('.compose-media-drawer .compose-media-copy').length === 1`));
    const tabUps = await tab.evaluate('window.__uploads');
    assert.equal(tabUps.length, 1);
    assert.equal(await tab.evaluate(`document.querySelector('.compose-media-drawer .compose-media-url').textContent`), BLOSSOM + '/' + tabUps[0].hex + '.png');
    assert.deepEqual(await externalUploads(x), []);
    assert.deepEqual(await externalUploads(tab), []);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

// THE FULL-SIZE COMPOSER, THE SAME TWO WAYS. A picture chosen there leaves the Media button
// alone, and Post uploads it before the review window, which then shows its link.
test('in the full-size composer: no stripes for a picture, and Post uploads before the review window', opts, async (t) => {
  let x;
  try { x = await boot({ noteCountdown: true, noteCountdownSecs: 5 }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    for (let i = 0; i < 60 && !(await tab.evaluate(`!!document.querySelector('.compose-editor') && !document.documentElement.classList.contains('compose-booting')`)); i++) await sleep(250);
    await tab.evaluate(STUB);
    await tab.evaluate(`(() => { const b = document.querySelector('#compose-actions .compose-add'); window.__mediaBusy = []; new MutationObserver(() => { if (b.classList.contains('is-uploading') || b.disabled) window.__mediaBusy.push(b.className); }).observe(b, { attributes: true }); })()`);
    assert.ok(await tab.evaluate(pick('#compose-actions input[type=file]', 'tab.png', '#2f855a')));
    await until(() => tab.evaluate(`${STAGED_THUMBS('#compose-thumbs')} === 1`));
    assert.deepEqual(await tab.evaluate('window.__mediaBusy'), [], 'the Media button showed an upload for a picture kept here');
    await tab.evaluate(type('.compose-editor', 'From the big composer'));
    await sleep(700);
    assert.equal(await uploads(tab), 0);

    await tab.evaluate(openList('body'));
    await until(() => tab.evaluate(`!!document.querySelector('.compose-media-row.is-staged')`));
    await tab.evaluate(`(() => { window.__hold = new Promise((r) => { window.__release = r; }); return true; })()`);
    await tab.evaluate(`document.getElementById('compose-post').click()`);
    await until(() => tab.evaluate(`document.querySelectorAll('#compose-thumbs .compose-thumb.is-uploading').length === 1`));
    if (SHOTS) await tab.screenshot(path.join(SHOTS, 'tab-uploading.png'));
    assert.deepEqual(await tab.evaluate(uploadLook('body')), UPLOADING_LOOK, 'Post’s upload looks different from the row’s own');
    await tab.evaluate(`(() => { window.__hold = null; window.__release(); return true; })()`);
    await until(() => tab.evaluate(`!!document.querySelector('#compose-countdown:not(.hidden) .countdown-line')`));
    assert.equal(await uploads(tab), 1, 'the review window opened before the picture went up');
    const up = await tab.evaluate('window.__uploads');
    const url = BLOSSOM + '/' + up[0].hex + '.png';
    assert.ok(await tab.evaluate(`document.querySelector('#compose-countdown .countdown-preview').innerHTML.includes(${JSON.stringify(url)})`), 'the review window does not show the uploaded link');
    await tab.evaluate(clickText('#compose-countdown button', 'Post now'));
    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.content.startsWith('From the big composer')), 20000);
    assert.equal(note.content, 'From the big composer\n\n' + url);
    assert.equal(await uploads(tab), 1, 'the picture went up twice');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
