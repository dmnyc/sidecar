'use strict';

// Your own wallet, read back by a site you logged into, against the REAL extension. A wallet
// app restores its connection from copies encrypted to your account, several at once on a
// login. That asks once, on a calm card (no red box, nothing to acknowledge, Allow ready),
// even on a Trusted site; every read waits on that one card; after Allow the site reads
// your wallets without a card. A private key read on the same site still gets the red,
// locked warning. The unit tests in security-hardening-primal.test.js run each rule; this
// runs the path a click takes.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };
const SK_ME = '05'.repeat(32); // the harness's own account, "me"

// Ciphertext a wallet app would have stored: NIP-44, from the account to itself, sealed
// outside Sidecar (as a backup on the relays is), so Sidecar has never seen the site hold it.
function sealToSelf(plaintexts) {
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, console, URL, setTimeout, clearTimeout, queueMicrotask });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
  ctx.__in = JSON.stringify({ sk: SK_ME, plaintexts });
  return JSON.parse(vm.runInContext(`(() => {
    const { sk, plaintexts } = JSON.parse(__in);
    const b = Uint8Array.from(sk.match(/../g).map((h) => parseInt(h, 16)));
    const key = NostrTools.nip44.v2.utils.getConversationKey(b, NostrTools.getPublicKey(b));
    return JSON.stringify(plaintexts.map((p) => NostrTools.nip44.v2.encrypt(p, key)));
  })()`, ctx));
}

const card = `(() => {
  const v = document.getElementById('view-approval');
  if (!v || v.classList.contains('hidden')) return null;
  const note = document.getElementById('approval-consent-note');
  const trust = document.getElementById('approval-trust');
  return {
    ask: document.getElementById('approval-ask').textContent,
    allow: document.getElementById('approval-allow').textContent.trim(),
    allowDisabled: document.getElementById('approval-allow').disabled,
    danger: !!v.querySelector('.destructive-warn'),
    note: note && !note.classList.contains('hidden') ? note.textContent : '',
    trust: !!trust && !trust.classList.contains('hidden') && !trust.closest('.hidden'),
  };
})()`;

test('your own wallet on a site you logged into: one calm card for the whole login, then none; a private key still gets the red card', opts, async (t) => {
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>wallet app</title><p>wallet app'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  let x;
  try { x = await startExtension(); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const page = await x.openPage(`http://127.0.0.1:${site.address().port}/`);
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })');
    let n = 0;
    const call = async (expr) => {
      const id = 'c' + (++n);
      await page.evaluate(`(window.__r = window.__r || {}, window.__r.${id} = { state: 'pending' }, (${expr}).then((v) => { window.__r.${id} = { state: 'ok', v }; }, (e) => { window.__r.${id} = { state: 'err', e: String(e && e.message || e) }; }), true)`, { wait: false });
      return n;
    };
    const result = async (id) => {
      const end = Date.now() + 10000;
      while (Date.now() < end) {
        const r = await page.evaluate(`window.__r && window.__r.c${id}`);
        if (r && r.state !== 'pending') return r;
        await x.sleep(100);
      }
      return { state: 'pending' };
    };
    const cardUp = () => x.waitFor(card, 10000);
    const press = async (id) => {
      await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
      await x.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
      await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 8000).catch(() => {});
    };

    // Log in and Trust the site: the wallet card must still come up past Trust.
    const login = await call('window.nostr.getPublicKey()');
    await cardUp();
    await press('approval-trust');
    assert.equal((await result(login)).state, 'ok');

    const NWC_A = 'nostr+walletconnect://' + 'd'.repeat(64) + '?relay=wss%3A%2F%2Frelay.example&secret=' + 'e'.repeat(64);
    const NWC_B = 'nostr+walletconnect://' + 'f'.repeat(64) + '?relay=wss%3A%2F%2Frelay.example&secret=' + '9'.repeat(64);
    const NSEC = 'nsec1' + 'q'.repeat(58);
    const [ctA, ctB, ctC, ctKey] = sealToSelf([JSON.stringify({ nwc: NWC_A }), NWC_B, NWC_A, NSEC]);
    const me = x.me;
    const read = (ct) => `window.nostr.nip44.decrypt(${JSON.stringify(me)}, ${JSON.stringify(ct)})`;

    // A login checking two different backups at once.
    const a = await call(read(ctA));
    const b = await call(read(ctB));
    const c = await cardUp();
    assert.equal(c.danger, false, 'no red warning box');
    assert.equal(c.allowDisabled, false, 'nothing to acknowledge first');
    assert.equal(c.allow, 'Allow');
    assert.equal(c.trust, false, 'Trust is not offered');
    assert.match(c.ask, /wants to read your wallet connection/);
    assert.match(c.note, /Allow it only if you just did that here/);
    if (process.env.SIDECAR_SHOT_DIR) await x.screenshot(path.join(process.env.SIDECAR_SHOT_DIR, 'wallet-read-card.png'));
    await press('approval-allow');
    const [ra, rb] = [await result(a), await result(b)];
    assert.equal(ra.state, 'ok');
    assert.equal(ra.v, JSON.stringify({ nwc: NWC_A }));
    assert.equal(rb.state, 'ok', 'the second read waited on the same card');
    assert.equal(rb.v, NWC_B);
    assert.equal(await x.evaluate(card), null, 'one card for both reads');

    // Allowed: the next read has no card.
    const again = await call(read(ctC));
    assert.equal((await result(again)).state, 'ok');
    assert.equal(await x.evaluate(card), null);

    // A private key on the same site: the red, locked warning.
    const key = await call(read(ctKey));
    const k = await cardUp();
    assert.equal(k.danger, true);
    assert.equal(k.allowDisabled, true);
    await press('approval-reject');
    const rk = await result(key);
    assert.equal(rk.state, 'err');
    assert.equal(JSON.stringify(rk).includes(NSEC), false);

    // The site is forgotten while its page stays signed in, so the page starts with a read:
    // the ordinary card, then the same calm one, and a refusal gives it nothing.
    await x.message({ type: 'SIDECAR_REMOVE_HOST', host: `127.0.0.1:${site.address().port}` });
    const first = await call(read(ctA));
    await cardUp();
    await press('approval-allow');
    const f = await x.waitFor(`(() => { const c = ${card}; return c && /wallet/.test(c.ask) && c; })()`);
    assert.equal(f.danger, false, 'a red warning for your own wallet');
    assert.equal(f.allow, 'Allow');
    await press('approval-reject');
    const rf = await result(first);
    assert.equal(rf.state, 'err');
    assert.equal(JSON.stringify(rf).includes(NWC_A), false);
  } finally {
    x.close();
    site.close();
  }
});
