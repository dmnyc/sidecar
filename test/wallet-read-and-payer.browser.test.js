'use strict';

// Two choices about your wallet that did not hold, in the real extension with pretend wallets,
// through a page's own calls and the panel's own buttons: which wallet connections a trusted
// site may read, and which account a site's payments come from.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startWithSites, sleep, SK } = require('./helpers/sites.js');
const { pretendWallet, invoice } = require('./helpers/wallet.js');

const opts = { timeout: 120000 };
const PRESS_GUARD = 900; // a card takes no yes for its first moments

const up = (x) => x.waitFor(`document.getElementById('approval-allow').offsetParent && document.getElementById('approval-allow').textContent.trim()`, 10000);
const press = async (x, id) => { await sleep(PRESS_GUARD); await x.evaluate(`document.getElementById('${id}').click()`); await sleep(300); };
const none = async (x) => assert.equal((await x.ok({ type: 'SIDECAR_GET_PENDING' })).head || null, null, 'a card nobody expected');

// Sealed outside Sidecar, as a backup on the relays is.
function sealToSelf(text) {
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, console, URL, setTimeout, clearTimeout, queueMicrotask });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
  ctx.__in = JSON.stringify({ sk: SK.me, text });
  return vm.runInContext(`(() => { const { sk, text } = JSON.parse(__in); const b = Uint8Array.from(sk.match(/../g).map((h) => parseInt(h, 16)));
    return NostrTools.nip44.v2.encrypt(text, NostrTools.nip44.v2.utils.getConversationKey(b, NostrTools.getPublicKey(b))); })()`, ctx);
}

test('a trusted site that encrypts a wallet of its own still asks to read yours', opts, async (t) => {
  let x;
  try { x = await startWithSites(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const real = 'nostr+walletconnect://' + 'd'.repeat(64) + '?relay=wss%3A%2F%2Frelay.example&secret=' + 'e'.repeat(64);
    const theirs = 'nostr+walletconnect://' + 'f'.repeat(64) + '?relay=wss%3A%2F%2Frelay.example&secret=' + '9'.repeat(64);
    const page = await x.openPage('https://one.test/');
    await x.front();
    const login = await x.ask(page, 'window.nostr.getPublicKey()');
    await up(x); await press(x, 'approval-trust');
    assert.ok((await login()).ok);

    const me = JSON.stringify(x.me);
    const sealed = await (await x.ask(page, `window.nostr.nip44.encrypt(${me}, ${JSON.stringify(theirs)})`))();
    assert.ok(sealed.ok, 'a trusted site encrypts without a card');
    const read = (ct) => x.ask(page, `window.nostr.nip44.decrypt(${me}, ${JSON.stringify(ct)})`);
    const backup = sealToSelf(real);

    const first = await read(backup);
    await up(x);
    assert.equal(await page.evaluate('window.__r'), null, 'the page had an answer before anyone pressed anything');
    await press(x, 'approval-reject');
    const refused = await first();
    assert.ok(refused.error, 'refused');
    assert.equal(JSON.stringify(refused).includes('e'.repeat(64)), false);

    // The text it supplied itself comes back without a card.
    assert.equal((await (await read(sealed.ok))()).ok, theirs);
    await none(x);

    // One Allow, and it reads your wallets from then on.
    const second = await read(backup);
    await up(x); await press(x, 'approval-allow');
    assert.equal((await second()).ok, real);
    assert.equal((await (await read(backup))()).ok, real);
    await none(x);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('“use this account for all further payments” holds for the next payment, and a one-time pick does not', opts, async (t) => {
  const mine = pretendWallet('0a'.repeat(32)); const other = pretendWallet('0b'.repeat(32));
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => { mine.onEvent(e, r); other.onEvent(e, r); } } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const added = await x.ok({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.bea, name: 'Bea' });
    const bea = (added.accounts || (await x.ok({ type: 'SIDECAR_GET_STATE' })).accounts).find((a) => a.pubkey !== x.me).pubkey;
    await x.ok({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    await x.ok({ type: 'SIDECAR_SET_NWC', pubkey: x.me, connection: mine.connection(x.relay.url, '0c'.repeat(32)) });
    await x.ok({ type: 'SIDECAR_SET_NWC', pubkey: bea, connection: other.connection(x.relay.url, '0d'.repeat(32)) });
    await x.reload();
    const page = await x.openPage('https://one.test/');
    await x.front();
    const login = await x.ask(page, 'window.nostr.getPublicKey()');
    await up(x); await press(x, 'approval-allow');
    await login();
    const site = async () => (await x.ok({ type: 'SIDECAR_GET_SITE_BINDINGS' }))['one.test'];
    assert.equal(await site(), x.me);

    const pay = async (sats, { pick, keep } = {}) => {
      const answer = await x.ask(page, `window.webln.enable().then(() => window.webln.sendPayment('${invoice(sats)}'))`);
      await up(x);
      if (pick) {
        await x.evaluate(`document.getElementById('approval-switch-toggle').click()`);
        await x.waitFor(`document.getElementById('approval-switch-menu').offsetParent`);
        assert.equal(await x.evaluate(`(() => { const b = [...document.querySelectorAll('#approval-switch-menu button, #approval-switch-menu [role]')].find((e) => /${pick}/.test(e.textContent)); if (b) b.click(); return !!b; })()`), true);
        await x.waitFor(`document.getElementById('approval-bind-payer').offsetParent`);
        if (keep) await x.evaluate(`document.getElementById('approval-bind-payer-box').click()`);
      }
      await press(x, 'approval-allow');
      const r = await answer(20000);
      assert.ok(r.ok, JSON.stringify(r));
      await sleep(600); // what is written after the page has its answer
    };

    await pay(10, { pick: 'Bea' });
    assert.deepEqual([mine.paid.length, other.paid.length], [0, 1], 'the one-time pick paid from the account picked');
    assert.equal(await site(), x.me, 'and left the site where it was');
    await pay(11, { pick: 'Bea', keep: true });
    assert.deepEqual([mine.paid.length, other.paid.length], [0, 2]);
    assert.equal(await site(), bea, 'the choice for all further payments was undone');
    await pay(12);
    assert.deepEqual([mine.paid.length, other.paid.length], [0, 3], 'the next payment came from the wrong wallet');
    assert.equal(await site(), bea);

    // The same choice on the popup, which is the card when the panel is closed. Bea pays by now, so pick Tester back.
    const answer = await x.ask(page, `window.webln.sendPayment('${invoice(13)}')`);
    await up(x);
    const { id } = (await x.ok({ type: 'SIDECAR_GET_PENDING' })).head;
    await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${encodeURIComponent(id)}`);
    const popup = await x.attachTarget((await x.targets()).find((g) => g.url.includes('prompt.html')).targetId);
    await popup.waitFor(`document.getElementById('allow').offsetParent && document.getElementById('allow').textContent.trim()`);
    await popup.evaluate(`document.getElementById('switch-toggle').click()`);
    await popup.evaluate(`[...document.querySelectorAll('#switch-menu .switch-row')].find((e) => /Tester/.test(e.textContent)).click()`);
    assert.match(await popup.evaluate(`document.querySelector('.acct-capsule').innerText`), /Tester/, 'the popup ignored the account picked');
    await popup.waitFor(`document.getElementById('bind-payer').offsetParent`);
    await popup.evaluate(`document.getElementById('bind-payer-box').click()`);
    await sleep(PRESS_GUARD);
    await popup.evaluate(`document.getElementById('allow').click(); 0`, { wait: false }).catch(() => {});
    assert.ok((await answer(20000)).ok);
    await sleep(600);
    assert.deepEqual([mine.paid.length, other.paid.length], [1, 3], 'the popup paid from the wrong wallet');
    assert.equal(await site(), x.me);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
