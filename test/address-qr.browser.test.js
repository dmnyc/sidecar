'use strict';
// A Lightning address's QR code has the orange slice in its middle, and a camera still reads it. The
// code is read off a picture of the real panel. SHOTS=<dir> keeps those pictures.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet } = require('./helpers/wallet.js');

const jsqr = fs.readFileSync(path.join(__dirname, '..', 'jsqr.js'), 'utf8');

test('a Lightning address’s code reads with the orange slice on it', { timeout: 90000 }, async (t) => {
  const w = pretendWallet('0a'.repeat(32));
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  const file = path.join(os.tmpdir(), 'sidecar-scan-' + process.pid + '.png');
  t.after(() => fs.rmSync(file, { force: true }));
  const picture = () => x.screenshot(file, { width: 360, height: 760 });
  const scan = async (name) => {
    // Taken twice: the first sets the panel's size, and the code is then brought to its middle.
    await picture();
    await x.evaluate(`[...document.querySelectorAll('canvas.recv-qr')].pop().scrollIntoView({ block: 'center' })`);
    await sleep(500);
    await picture();
    if (process.env.SHOTS) fs.copyFileSync(file, path.join(process.env.SHOTS, name + '.png'));
    await x.evaluate(`{ const module = undefined, exports = undefined, define = undefined; (function () { ${jsqr} }).call(window); } 0`);
    return x.evaluate(`(async () => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob('${fs.readFileSync(file, 'base64')}'), (c) => c.charCodeAt(0))]));
      const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
      const g = c.getContext('2d'); g.drawImage(image, 0, 0);
      const r = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height); return r && r.data;
    })()`);
  };
  // White disc, black rind: what is drawn at the middle of a code.
  const middle = (q) => x.evaluate(`(() => { const c = document.querySelector('${q}'), g = c.getContext('2d'), at = (x, y) => g.getImageData(x, y, 1, 1).data[0]; return c.width === 440 && at(252, 252) === 0 && at(200, 200) === 255 && at(220, 170) === 255; })()`);

  for (const address of ['me@pay.test', 'a.much.longer.name.than.most.people.have@wallet.example-lightning.test']) {
    await t.test(address.length + ' characters', async () => {
      await x.ok({ type: 'SIDECAR_SET_NWC', pubkey: x.me, connection: w.connection(x.relay.url, '0c'.repeat(32)) + '&lud16=' + encodeURIComponent(address) });
      await x.reload();
      await x.evaluate(`document.querySelector('.tab[data-tab="wallet"]').click()`);
      await x.waitFor(`!!document.querySelector('.address-qr-toggle')`, 15000);
      await x.waitFor(`document.querySelector('#wallet-view').innerText.includes('No transactions yet.')`, 15000);
      await x.evaluate(`document.querySelector('.address-qr-toggle').click()`);
      assert.equal(await middle('.address-qr canvas'), true, 'no orange slice on the Wallet tab');
      assert.equal(await scan('wallet-' + address.length), 'lightning:' + address);

      await x.evaluate(`[...document.querySelectorAll('#wallet-view button')].find((b) => b.textContent.trim() === 'Receive').click()`);
      await x.waitFor(`[...document.querySelectorAll('#modal .compose-tab')].some((b) => b.textContent === 'Address')`, 15000);
      await x.evaluate(`[...document.querySelectorAll('#modal .compose-tab')].find((b) => b.textContent === 'Address').click()`);
      assert.equal(await middle('#modal canvas.recv-qr'), true, 'no orange slice in Receive');
      assert.equal(await scan('receive-' + address.length), 'lightning:' + address);
    });
  }

  await t.test('a CLINK offer is too long for one, and stays plain', async () => {
    const offer = 'lightning:noffer1' + 'q9x8gf2tvdw0s3jn'.repeat(12);
    await x.evaluate(`SidecarQR.drawMarked(document.querySelector('#modal canvas.recv-qr'), '${offer}', 240)`);
    assert.equal(await x.evaluate(`document.querySelector('#modal canvas.recv-qr').width`), 240);
    assert.equal(await scan('offer'), offer);
  });
});
