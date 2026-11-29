'use strict';

// A NEW ACCOUNT'S FIRST MINUTE, against the real extension. Generating one used to bring the
// network bar up at the foot of the panel, over the setup screens, to end on "No network to
// sort by yet": an account a minute old follows nobody, so there is nothing to build and
// nothing to say. And on the setup's photo step, Continue stayed live while the photo
// uploaded, so a tap moved on and the photo never made it into the profile. Only the upload
// endpoint is stubbed, and held open until the test lets it answer.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const buttons = (x) => x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button, #modal .setup-skip')].map((b) => b.textContent + (b.disabled ? ':off' : ':on'))`);

test('a new account shows no network bar, and its photo step waits for the upload', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    // Everything the bar says from here on.
    await x.evaluate(`window.__bar = []; setInterval(() => {
      const b = document.getElementById('network-status');
      const s = b && !b.classList.contains('hidden') ? b.textContent.trim() : '';
      if (s && window.__bar[window.__bar.length - 1] !== s) window.__bar.push(s);
    }, 100)`);
    await x.evaluate(`document.getElementById('add-generate').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => /saved it/.test(b.textContent))`, 15000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /saved it/.test(b.textContent)).click()`);
    await x.waitFor(`/Step 1 of/.test((document.getElementById('modal') || {}).textContent || '')`, 10000);
    await x.evaluate(`[...document.querySelectorAll('#modal .setup-actions button')].find((b) => b.textContent === 'Continue').click()`);
    await x.waitFor(`/Add a photo/.test(document.getElementById('modal').textContent)`, 10000);

    // An upload that answers only when told to.
    await x.evaluate(`(() => {
      const real = window.fetch;
      window.fetch = (url, init) => {
        if (!String(url).startsWith('https://nostr.build/api/v2/upload/')) return real(url, init);
        return new Promise((resolve) => { window.__release = () => resolve(new Response(JSON.stringify({ data: [{ url: 'https://img.test/me.png' }] }), { status: 200 })); });
      };
      const input = document.querySelector('#modal input[type="file"]');
      const bytes = Uint8Array.from(atob('${PNG}'), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'p.png', { type: 'image/png' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await x.waitFor(`typeof window.__release === 'function'`, 10000);
    assert.deepEqual(await buttons(x), ['Back:off', 'Continue:off', 'I’ll do this later:off'], 'the photo step can be left while its photo uploads');

    await x.evaluate(`window.__release()`);
    await x.waitFor(`!!document.querySelector('#modal .upload-preview img')`, 10000);
    assert.deepEqual(await buttons(x), ['Back:on', 'Continue:on', 'I’ll do this later:on'], 'the buttons stay off after the upload');

    // Long enough for a network build to have come and gone.
    await sleep(8000);
    assert.deepEqual(await x.evaluate('window.__bar'), [], 'the network bar came up for an account that follows nobody');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
