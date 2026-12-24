'use strict';

// MEMEIFY ON A LINKED PICTURE: the bytes sniffed, the guarded fetch, and the slot's life
// from Memeify to Apply (staged, its link remembered) or Reset (the link again). Runs the
// real composer-core.js and private-host.js in a VM with a scripted fetch and a scripted
// Memeify, so every path here is the shipped code.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const hostSrc = fs.readFileSync(path.join(ROOT, 'private-host.js'), 'utf8');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

// A fetch answer: bytes streamed in chunks, a final URL, and headers.
function answer(bytes, { status = 200, url = '', headers = {}, chunk = 1 << 20 } = {}) {
  const buf = new Uint8Array(bytes);
  let at = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (k) => (k.toLowerCase() in headers ? String(headers[k.toLowerCase()]) : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (at >= buf.length) return { done: true, value: undefined };
          const value = buf.subarray(at, at + chunk);
          at += chunk;
          return { done: false, value };
        },
        cancel: async () => { at = buf.length; },
      }),
    },
  };
}

function harness({ withHostGuard = true, fetchImpl } = {}) {
  const calls = [];
  const opened = [];
  const ctx = {
    window: {
      SidecarI18n: {
        t: (k, v = {}) => k.replace(/\{\{(\w+)\}\}/g, (_, key) => v[key]),
        tn: (one, other, n) => (n === 1 ? one : other).replace('{{count}}', n),
      },
    },
    Date, URL, TextEncoder, TextDecoder, crypto: webcrypto, Uint8Array, DataView, Blob, File,
    AbortController, AbortSignal, setTimeout, clearTimeout, btoa, FormData,
    console: { warn() {}, log() {}, info() {} },
  };
  ctx.self = ctx.window;
  ctx.window.fetch = async (url, init) => {
    calls.push({ url, init });
    return fetchImpl ? fetchImpl(url, init) : answer(PNG);
  };
  ctx.fetch = ctx.window.fetch;
  vm.createContext(ctx);
  if (withHostGuard) vm.runInContext(hostSrc, ctx);
  vm.runInContext(coreSrc, ctx);
  const SC = ctx.window.SidecarCore;
  const backend = SC.memoryStagedBackend();
  SC.useStagedBackend(backend, { now: () => 1_800_000_000_000 });
  // A scripted Memeify: each open() is recorded and answered by the test.
  let script = async () => {};
  ctx.window.SidecarMemeify = { open: async (opts) => { opened.push(opts); await script(opts); } };
  return { SC, backend, calls, opened, setScript: (fn) => { script = fn; }, ctx };
}

const rendered = () => ({ blob: new Blob([new Uint8Array([0xFF, 0xD8, 0xFF, 1, 2, 3])], { type: 'image/jpeg' }), mime: 'image/jpeg', dim: '1x1', meme: { version: 1, boxes: [{ text: 'hi' }] } });

test('sniffImageMime reads the four editable types from their bytes and nothing else', () => {
  const { SC } = harness();
  assert.equal(SC.sniffImageMime(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])), 'image/jpeg');
  assert.equal(SC.sniffImageMime(PNG.subarray(0, 16)), 'image/png');
  assert.equal(SC.sniffImageMime(Buffer.from('GIF87a......')), 'image/gif');
  assert.equal(SC.sniffImageMime(GIF.subarray(0, 16)), 'image/gif');
  assert.equal(SC.sniffImageMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(SC.sniffImageMime(Buffer.from('RIFF\0\0\0\0WAVEfmt ')), '', 'a RIFF that is not WebP');
  assert.equal(SC.sniffImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">')), '');
  assert.equal(SC.sniffImageMime(Buffer.from('<!doctype html><html>')), '');
  assert.equal(SC.sniffImageMime(Buffer.from('\0\0\0\x1cftypavif')), '', 'AVIF is not editable');
  assert.equal(SC.sniffImageMime(new Uint8Array([0x89, 0x50, 0x4E])), '', 'a truncated PNG');
  assert.equal(SC.sniffImageMime(new Uint8Array([])), '');
});

test('isRemoteMemeableSlot takes picture links only: not videos, quotes, staged slots or other schemes', () => {
  const { SC } = harness();
  assert.equal(SC.isRemoteMemeableSlot({ url: 'https://image.nostr.build/a.gif', isVideo: false }), true);
  assert.equal(SC.isRemoteMemeableSlot({ url: 'https://cdn.example/photo' }), true, 'a link with no extension is still tried');
  assert.equal(SC.isRemoteMemeableSlot({ url: 'http://cdn.example/a.png' }), true);
  assert.equal(SC.isRemoteMemeableSlot({ url: 'https://cdn.example/a.mp4', isVideo: true }), false);
  assert.equal(SC.isRemoteMemeableSlot({ url: 'https://cdn.example/a.mp4' }), false, 'a video URL even without the flag');
  assert.equal(SC.isRemoteMemeableSlot({ quote: 'nostr:nevent1abc' }), false);
  assert.equal(SC.isRemoteMemeableSlot({ localId: 'st1', mime: 'image/png' }), false, 'a staged picture is the staged path');
  assert.equal(SC.isRemoteMemeableSlot({ url: 'data:image/png;base64,AAAA' }), false);
  assert.equal(SC.isRemoteMemeableSlot({ url: 'blob:https://x/1' }), false);
  assert.equal(SC.isRemoteMemeableSlot(null), false);
});

test('filenameFromUrl names the file for its link and its real type', () => {
  const { SC } = harness();
  assert.equal(SC.filenameFromUrl('https://cdn.example/path/cat%20pic.webp?x=1', 'image/png'), 'cat pic.png');
  assert.equal(SC.filenameFromUrl('https://cdn.example/', 'image/gif'), 'image.gif');
  assert.equal(SC.filenameFromUrl('https://cdn.example/a%2F..%2Fb<c>.jpg', 'image/jpeg'), 'a..bc.jpg');
  assert.equal(SC.filenameFromUrl('not a url', 'image/webp'), 'image.webp');
});

test('the fetch sends no cookies or referrer and returns a typed File', async () => {
  const { SC, calls } = harness();
  const f = await SC.fetchRemoteImageForMemeify('https://cdn.example/x/photo.jpg');
  assert.equal(f.type, 'image/png', 'the type is the bytes’, not the extension’s');
  assert.equal(f.name, 'photo.png');
  assert.equal(f.size, PNG.length);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.referrerPolicy, 'no-referrer');
});

test('private, loopback, single-label and credentialed hosts are refused before any request', async () => {
  const { SC, calls } = harness();
  for (const url of [
    'https://localhost/a.png', 'https://127.0.0.1/a.png', 'http://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/a.png', 'https://192.168.1.1/a.png', 'https://[::1]/a.png', 'https://intranet/a.png',
    'https://printer.local/a.png', 'https://user:pass@cdn.example/a.png',
  ]) {
    await assert.rejects(SC.fetchRemoteImageForMemeify(url), /Could not load this image for editing\./, url);
  }
  await assert.rejects(SC.fetchRemoteImageForMemeify('ftp://cdn.example/a.png'), /Only http\(s\) image URLs can be edited\./);
  await assert.rejects(SC.fetchRemoteImageForMemeify('javascript:alert(1)'), /Only http\(s\) image URLs can be edited\./);
  assert.equal(calls.length, 0, 'nothing was fetched');
});

test('without the host guard loaded nothing is fetched (fails closed)', async () => {
  const { SC, calls } = harness({ withHostGuard: false });
  await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Could not load this image/);
  assert.equal(calls.length, 0);
});

test('a redirect that lands on a private host is refused', async () => {
  const { SC } = harness({ fetchImpl: () => answer(PNG, { url: 'http://192.168.0.10/secret.png' }) });
  await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Could not load this image for editing\./);
});

test('the 25 MB cap holds on the declared length and on the bytes actually read', async () => {
  const cap = 25 * 1024 * 1024;
  {
    const { SC } = harness({ fetchImpl: () => answer(PNG, { headers: { 'content-length': cap + 1 } }) });
    assert.equal(SC.MAX_REMOTE_IMAGE_BYTES, cap);
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Image is too large to edit \(max 25 MB\)\./);
  }
  {
    // No length header: the stream is counted and stopped as soon as it passes the cap.
    const big = new Uint8Array(cap + 10);
    big.set(PNG.subarray(0, 16));
    let cancelled = false;
    const { SC } = harness({
      fetchImpl: () => {
        const a = answer(big, { chunk: 4 * 1024 * 1024 });
        const r = a.body.getReader();
        a.body.getReader = () => ({ read: r.read, cancel: async () => { cancelled = true; await r.cancel(); } });
        return a;
      },
    });
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Image is too large to edit/);
    assert.equal(cancelled, true, 'the reader is cancelled');
  }
});

// A RESPONSE REFUSED BEFORE IT IS READ is canceled, so its connection is let go; and a read
// that ends, any way at all, gives its reader back.
test('a refused response is canceled before it fails, and the reader is always released', async () => {
  const tracked = (opts) => {
    const a = answer(PNG, opts);
    const r = a.body.getReader();
    a.track = { canceled: false, released: false };
    a.body.cancel = async () => { a.track.canceled = true; };
    a.body.getReader = () => ({ read: r.read, cancel: r.cancel, releaseLock: () => { a.track.released = true; } });
    return a;
  };
  for (const [why, opts] of [
    ['a 404', { status: 404 }],
    ['a redirect to a private host', { url: 'http://192.168.0.10/secret.png' }],
    ['a declared length over the cap', { headers: { 'content-length': 25 * 1024 * 1024 + 1 } }],
  ]) {
    let res;
    const { SC } = harness({ fetchImpl: () => (res = tracked(opts)) });
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'));
    assert.equal(res.track.canceled, true, why + ' was left unread and open');
  }
  let res;
  const { SC } = harness({ fetchImpl: () => (res = tracked({})) });
  await SC.fetchRemoteImageForMemeify('https://cdn.example/a.png');
  assert.equal(res.track.released, true, 'the reader was kept after a whole read');
});

test('an SVG, a web page or a 404 is refused with a clear message', async () => {
  {
    const { SC } = harness({ fetchImpl: () => answer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), { headers: { 'content-type': 'image/png' } }) });
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Only JPEG, PNG, WebP, and GIF images can be edited\./);
  }
  {
    const { SC } = harness({ fetchImpl: () => answer(Buffer.from('<!doctype html>'), {}) });
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Only JPEG, PNG, WebP, and GIF/);
  }
  {
    const { SC } = harness({ fetchImpl: () => answer(PNG, { status: 404 }) });
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Could not load this image for editing\./);
  }
  {
    const { SC } = harness({ fetchImpl: () => { throw new TypeError('Failed to fetch'); } });
    await assert.rejects(SC.fetchRemoteImageForMemeify('https://cdn.example/a.png'), /Could not load this image for editing\./);
  }
});

test('Cancel leaves the link exactly as it was and keeps nothing in this browser', async () => {
  const h = harness();
  const slot = { url: 'https://cdn.example/a.png', isVideo: false, alt: 'a cat' };
  const media = [slot];
  let changes = 0;
  h.setScript(async () => {}); // closed without Apply
  await h.SC.memeifySlot(slot, { getMedia: () => media, onChange: () => { changes++; }, onError: (m) => assert.fail(m) });
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].mime, 'image/png');
  assert.equal(h.opened[0].meme, null);
  assert.equal(typeof h.opened[0].onReset, 'undefined', 'a link has nothing to reset to yet');
  assert.deepEqual(media, [{ url: 'https://cdn.example/a.png', isVideo: false, alt: 'a cat' }]);
  assert.equal(media[0], slot, 'the very same slot');
  assert.equal(h.backend.map.size, 0, 'no record kept');
  assert.equal(changes, 0);
});

test('Apply stages the edit, keeps the description and the link, and reopens on the clean original', async () => {
  const h = harness();
  const slot = { url: 'https://cdn.example/pics/cat.png', isVideo: false, alt: 'a cat' };
  const media = [{ url: 'https://cdn.example/first.png', isVideo: false }, slot, { quote: 'nostr:nevent1x' }];
  const changed = [];
  h.setScript(async (o) => { await o.onApply(rendered()); });
  await h.SC.memeifySlot(slot, { getMedia: () => media, onChange: (s) => changed.push(s), onError: (m) => assert.fail(m) });
  const staged = media[1];
  assert.notEqual(staged, slot);
  assert.equal(media[0].url, 'https://cdn.example/first.png', 'its neighbors stay put');
  assert.ok(media[2].quote);
  assert.ok(staged.localId);
  assert.equal(staged.url, undefined);
  assert.equal(staged.sourceUrl, 'https://cdn.example/pics/cat.png');
  assert.equal(staged.alt, 'a cat');
  assert.equal(staged.memed, true);
  assert.equal(staged.memeRev, 1);
  assert.equal(staged.mime, 'image/jpeg');
  assert.equal(h.SC.isMemeableSlot(staged), true);
  assert.equal(changed.length, 1);
  const rec = h.backend.map.get(staged.localId);
  assert.equal(rec.originalBlob.size, PNG.length, 'the fetched picture is kept as the original');
  assert.equal(rec.blob.type, 'image/jpeg', 'the edit is what goes up');
  const reopened = await h.SC.readStagedMeme(staged);
  assert.equal(reopened.blob.size, PNG.length);
  assert.equal(reopened.meme.boxes[0].text, 'hi');

});

test('Reset on a memeified link discards the kept copy and restores the link with its description', async () => {
  const h = harness();
  const slot = { url: 'https://cdn.example/cat.png', isVideo: false, alt: 'a cat' };
  const media = [slot];
  h.setScript(async (o) => { await o.onApply(rendered()); });
  await h.SC.memeifySlot(slot, { getMedia: () => media, onChange() {}, onError: (m) => assert.fail(m) });
  const staged = media[0];
  assert.equal(h.backend.map.size, 1);
  const before = h.calls.length;
  h.setScript(async (o) => {
    assert.equal(o.meme.boxes[0].text, 'hi', 'reopens with the saved edit');
    await o.onReset();
  });
  await h.SC.memeifySlot(staged, { getMedia: () => media, onChange() {}, onError: (m) => assert.fail(m) });
  assert.deepEqual(JSON.parse(JSON.stringify(media)), [{ url: 'https://cdn.example/cat.png', isVideo: false, alt: 'a cat' }]);
  assert.equal(h.backend.map.size, 0, 'the copy in this browser is gone');
  assert.equal(h.calls.length, before, 'nothing fetched or uploaded');
});

test('Reset on a picture staged from a file still clears its edit in place', async () => {
  const h = harness();
  const id = await h.SC.stagedStore().add(new File([PNG], 'p.png', { type: 'image/png' }), { dim: '1x1' });
  const slot = { localId: id, isVideo: false, mime: 'image/png', name: 'p.png' };
  const media = [slot];
  h.setScript(async (o) => { await o.onApply(rendered()); });
  await h.SC.memeifySlot(slot, { getMedia: () => media, onChange() {} });
  assert.equal(slot.memed, true);
  h.setScript(async (o) => { await o.onReset(); });
  await h.SC.memeifySlot(slot, { getMedia: () => media, onChange() {} });
  assert.equal(media[0], slot);
  assert.equal(slot.memed, undefined);
  assert.equal(slot.url, undefined, 'no link to go back to');
  assert.equal(h.backend.map.size, 1);
});

test('a link removed while its picture loads opens nothing and keeps nothing', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness({ fetchImpl: async () => { await gate; return answer(PNG); } });
  const slot = { url: 'https://cdn.example/a.png', isVideo: false };
  const media = [slot];
  const pending = h.SC.memeifySlot(slot, { getMedia: () => media, onChange: () => assert.fail('no change') });
  assert.equal(h.SC.isRemoteMemeLoading(slot.url), true, 'busy while it loads');
  // A second tap while it loads does nothing, and returns at once.
  const second = h.SC.memeifySlot(slot, { getMedia: () => media, onChange: () => assert.fail('no change') });
  const quick = await Promise.race([second.then(() => 'returned'), new Promise((r) => setTimeout(() => r('still waiting'), 50))]);
  assert.equal(quick, 'returned', 'a second tap does not start a second load');
  media.splice(0, 1);
  release();
  await pending;
  assert.equal(h.SC.isRemoteMemeLoading(slot.url), false);
  assert.equal(h.opened.length, 0);
  assert.equal(h.calls.length, 1, 'one request for two taps');
  assert.equal(h.backend.map.size, 0);
});

test('a failed load says why and leaves the slot alone', async () => {
  const h = harness({ fetchImpl: () => answer(Buffer.from('<svg/>')) });
  const slot = { url: 'https://cdn.example/a.png', isVideo: false };
  const media = [slot];
  const errors = [];
  await h.SC.memeifySlot(slot, { getMedia: () => media, onError: (m) => errors.push(m), onChange: () => assert.fail('no change') });
  assert.deepEqual(errors, ['Only JPEG, PNG, WebP, and GIF images can be edited.']);
  assert.equal(media[0], slot);
  assert.equal(h.SC.isRemoteMemeLoading(slot.url), false, 'the button is released');
});

test('Apply after the slot was removed keeps nothing', async () => {
  const h = harness();
  const slot = { url: 'https://cdn.example/a.png', isVideo: false };
  const media = [slot];
  h.setScript(async (o) => { media.splice(0, 1); await o.onApply(rendered()); });
  await h.SC.memeifySlot(slot, { getMedia: () => media, onChange: () => assert.fail('no change') });
  assert.equal(media.length, 0);
  assert.equal(h.backend.map.size, 0);
});

test('the upload forgets the link a staged picture began as', () => {
  const { SC } = harness();
  assert.match(coreSrc, /function applyUploaded\(m, info\) \{[\s\S]*?delete m\.sourceUrl;[\s\S]*?\n  \}/);
  // And the field is gone from a slot run through it.
  const vmSlot = { localId: 'st1', sourceUrl: 'https://cdn.example/a.png', memed: true, memeRev: 2, mime: 'image/png' };
  // applyUploaded is internal; resolveUploaded runs it for a record that already went up.
  const store = SC.stagedStore();
  return store.markUploaded('st1', { url: 'https://blossom.example/abc.jpg', mime: 'image/jpeg' }).then(async () => {
    await SC.resolveUploadedMedia([vmSlot]);
    assert.equal(vmSlot.url, 'https://blossom.example/abc.jpg');
    assert.equal(vmSlot.sourceUrl, undefined);
    assert.equal(vmSlot.localId, undefined);
  });
});

test('both composers hand Memeify links through the core, and compose.html loads the host guard', () => {
  const page = fs.readFileSync(path.join(ROOT, 'compose.js'), 'utf8');
  const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  for (const [name, src] of [['compose.js', page], ['sidepanel.js', panel]]) {
    assert.match(src, /isRemoteMemeableSlot\(m\)/, name + ' never offers Memeify on a link');
    assert.match(src, /markRemoteMemeButton\(memeBtn, m\.url\)/, name + ' never marks the pill busy');
    assert.match(src, /memeifySlot\(draft\.media\[i\]/, name + ' does not use the shared lifecycle');
    assert.match(src, /fetchRemoteImage: \(url\) => /, name + ' never says how links are read');
  }
  const html = fs.readFileSync(path.join(ROOT, 'compose.html'), 'utf8');
  const guard = html.indexOf('src="private-host.js"');
  assert.ok(guard > 0 && guard < html.indexOf('src="composer-core.js"'), 'compose.html loads private-host.js before composer-core.js');
  const sp = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  assert.ok(sp.indexOf('src="private-host.js"') > 0, 'sidepanel.html loads private-host.js');
});
