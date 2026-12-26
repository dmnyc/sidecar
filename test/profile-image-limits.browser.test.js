'use strict';

// PROFILE IMAGES HAVE A SIZE LIMIT, AND AN UPLOAD A TIME LIMIT. A profile picture is shown a
// few hundred pixels across and fetched by every client that shows you, so it is held to
// 1 MB and a banner to 2 MB, refused before anything is sent. And an upload to a server that
// never answers ends with a message instead of a spinner that never stops. Against the real
// extension, from the Profile tab; only the upload endpoint is stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const MB = 1024 * 1024;

// A real PNG padded to `size` bytes; a PNG goes up as chosen, so this is the size checked.
const choose = (size) => `(() => {
  const input = document.querySelector('.profile-header input[type="file"]');
  const png = Uint8Array.from(atob('${PNG}'), (c) => c.charCodeAt(0));
  const bytes = new Uint8Array(${size});
  // The PNG's own header, one block of picture data as long as it takes, and its end: bytes
  // after the end are not part of the picture, and are taken off before it is measured.
  bytes.set(png.subarray(0, 33));
  new DataView(bytes.buffer).setUint32(33, bytes.length - 57);
  bytes.set([0x49, 0x44, 0x41, 0x54], 37);
  bytes.set(png.subarray(-12), bytes.length - 12);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], 'p.png', { type: 'image/png' }));
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
})()`;
const toasts = (x) => x.evaluate(`[...document.querySelectorAll('#toasts .toast-error')].map((e) => e.textContent.trim())`);

test('a picture over 1 MB and a banner over 2 MB are refused, and a silent server times out', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    x.put({ kind: 0, created_at: Math.floor(Date.now() / 1000) - 60, tags: [], content: JSON.stringify({ name: 'tester' }) }, 'me');
    await x.reload();
    await x.evaluate(`document.querySelector('.tab[data-tab="profile"]').click()`);
    await x.waitFor(`!!document.querySelector('.profile-header')`, 15000);
    // Uploads answer at once, unless told to time out.
    await x.evaluate(`(() => {
      const real = window.fetch;
      window.__uploads = 0;
      window.__silent = false;
      window.fetch = (url, init) => {
        if (!String(url).startsWith('https://nostr.build/api/v2/upload/')) return real(url, init);
        window.__uploads++;
        if (window.__silent) return Promise.reject(new DOMException('signal timed out', 'TimeoutError'));
        return Promise.resolve(new Response(JSON.stringify({ data: [{ url: 'https://img.test/' + window.__uploads + '.png' }] }), { status: 200 }));
      };
    })()`);
    const idle = `!document.querySelector('.profile-header.uploading-media')`;

    // A picture a little over 1 MB: refused, and nothing sent.
    await x.evaluate(`document.querySelector('.profile-avatar-empty').click()`);
    await x.evaluate(choose(MB + 1000));
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].length > 0`, 10000);
    await x.waitFor(idle, 10000);
    assert.deepEqual(await toasts(x), ['Image too large (max 1 MB)']);
    assert.equal(await x.evaluate('window.__uploads'), 0, 'an oversized picture was sent');

    // The same size is a fine banner; one over 2 MB is not.
    await x.evaluate(`document.querySelector('.profile-upload-ph').click()`);
    await x.evaluate(choose(2 * MB + 1000));
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].some((e) => /max 2 MB/.test(e.textContent))`, 10000);
    await x.waitFor(idle, 10000);
    assert.equal(await x.evaluate('window.__uploads'), 0, 'an oversized banner was sent');

    // A server that never answers: the upload ends with a message, and the picture can be tried again.
    await x.evaluate(`window.__silent = true; document.querySelector('.profile-avatar-empty').click()`);
    await x.evaluate(choose(1000));
    await x.waitFor(`[...document.querySelectorAll('#toasts .toast-error')].some((e) => /timed out/.test(e.textContent))`, 10000);
    await x.waitFor(idle, 10000);
    assert.ok((await toasts(x)).includes('Upload failed (timed out)'));

    await x.evaluate(`window.__silent = false; document.querySelector('.profile-upload-ph').click()`);
    await x.evaluate(choose(MB + 1000));
    await x.waitFor(`!document.querySelector('.profile-upload-ph')`, 15000);
    assert.equal(await x.evaluate('window.__uploads'), 2, 'a banner within its limit did not go up');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
