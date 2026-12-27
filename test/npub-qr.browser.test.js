'use strict';
// The codes in the accounts menu, read off a picture of the real panel: an npub with the account's
// picture over it, in both encodings, and a private key. SHOTS=<dir> keeps the pictures.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startExtension, sleep, _internals } = require('./helpers/real-extension.js');

const jsqr = fs.readFileSync(path.join(__dirname, '..', 'jsqr.js'), 'utf8');
const PICTURE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#335"/><circle cx="40" cy="40" r="20" fill="#e96"/></svg>');

test('the npub and private key codes read, at both sizes', { timeout: 90000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  await x.reload();
  await x.front();
  const file = path.join(os.tmpdir(), 'sidecar-npub-' + process.pid + '.png');
  t.after(() => fs.rmSync(file, { force: true }));
  await x.evaluate(`{ const module = undefined, exports = undefined, define = undefined; (function () { ${jsqr} }).call(window); } 0`);
  // The account's picture is drawn as it is, so any will do; a real one would need a server.
  await x.evaluate(`window.setPicture = () => { const i = document.querySelector('#modal .qr-over img'); if (i) { i.onerror = null; i.src = ${JSON.stringify(PICTURE)}; } }`);
  const scan = async (name) => {
    await x.screenshot(file, { width: 360, height: 760 });
    await sleep(300);
    await x.screenshot(file, { width: 360, height: 760 });
    if (process.env.SHOTS) fs.copyFileSync(file, path.join(process.env.SHOTS, name + '.png'));
    return x.evaluate(`(async () => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob('${fs.readFileSync(file, 'base64')}'), (c) => c.charCodeAt(0))]));
      const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
      const g = c.getContext('2d'); g.drawImage(image, 0, 0);
      const r = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height); return r && r.data;
    })()`);
  };
  const theme = (name) => x.evaluate(`document.documentElement.dataset.theme = '${name}'`);
  const item = async (label) => {
    await x.evaluate(`document.querySelector('#account-list .item[data-pubkey] .item-actions .icon-btn').click()`);
    const b = `[...document.querySelectorAll('#modal .menu-item')].find((b) => b.textContent === '${label}')`;
    await x.waitFor('!!' + b);
    await x.evaluate(b + '.click()');
  };
  const npub = await x.evaluate(`NostrTools.nip19.npubEncode('${x.me}')`);

  await item('Show npub QR');
  await x.waitFor(`!!document.querySelector('#modal .qr-code')`);
  assert.equal(await scan('npub-plain'), 'nostr:' + npub);
  // With a picture: the same call the menu makes, for an account that has one.
  await x.evaluate(`(() => { const v = document.querySelector('#modal .qr-view'); const face = document.createElement('div'); face.className = 'npub-qr-face'; face.append(new Image()); const w = SidecarQR.view('nostr:${npub}', { over: face }); v.replaceWith(w); setPicture(); })()`);
  assert.equal(await x.evaluate(`document.querySelectorAll('#modal .qr-code circle').length`), 1);
  const [ring] = await x.evaluate(`(() => { const r = (q) => document.querySelector('#modal ' + q).getBoundingClientRect(); const a = r('.qr-code circle'), b = r('.qr-over'), c = r('.qr-paper'); return [[a.width - b.width, (b.left + b.right) / 2 - (c.left + c.right) / 2, b.width - b.height]]; })()`);
  assert.ok(ring[0] >= 4 && Math.abs(ring[1]) < 0.6 && Math.abs(ring[2]) < 0.6, 'the picture is not inside its white ring: ' + ring);
  for (const name of ['speakeasy', 'wabi-sabi', 'cast-iron', 'ben-day', 'par-avion']) {
    await theme(name);
    assert.equal(await scan('npub-' + name), 'nostr:' + npub, name);
  }
  await x.evaluate(`document.querySelector('#modal .qr-size').click()`);
  await sleep(400);
  assert.equal(await scan('npub-large'), 'nostr:' + npub, 'enlarged');
  assert.ok(await x.evaluate(`(() => { const m = document.querySelector('#modal'); return m.scrollWidth <= m.clientWidth; })()`), 'wider than its sheet');
  await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Done').click()`);
  await sleep(400);

  // Both encodings, on the sheet as it opens.
  await item('Show npub QR');
  await x.waitFor(`!!document.querySelector('#modal .npub-qr-mode')`);
  await x.evaluate(`document.querySelectorAll('#modal .npub-qr-mode')[1].click()`);
  assert.equal(await scan('npub-bare'), npub);
  await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Done').click()`);
  await sleep(400);

  await item('Back up private key');
  await x.waitFor(`!!document.querySelector('#modal input[type=password]')`);
  await x.evaluate(`(() => { const p = document.querySelector('#modal input[type=password]'); p.value = ${JSON.stringify(_internals.PIN)}; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const press = (label) => x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.offsetParent && b.textContent.trim() === '${label}').click()`);
  await press('Reveal');
  await x.waitFor(`!!document.querySelector('#modal .qr-reveal-btn')`);
  await press('Show QR code');
  await x.waitFor(`!!document.querySelector('#modal .qr-code')`);
  await x.evaluate(`document.querySelector('#modal .qr-paper').scrollIntoView({ block: 'center' })`);
  assert.match(await scan('nsec') || '', /^nsec1/);
  assert.equal(await x.evaluate(`document.querySelectorAll('#modal .qr-code path').length`), 1, 'a private key’s code carries a mark');
  assert.deepEqual(x.errors, []);
});
