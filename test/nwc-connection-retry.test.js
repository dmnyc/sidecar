'use strict';
// A relay that would not open is tried again, and is never mistaken for a wallet that did not answer.
//
// Against the real vendored nostr-tools: the bug was in what it does when a connection fails.
// publish() resolves with "connection failure: ..." instead of rejecting, so the request was
// counted as sent. The wallet had been asked nothing.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// A browser whose first `failures` connections fail, and a wallet behind the ones that open.
function world(failures) {
  const seen = { sockets: 0, asked: [] };
  class Socket {
    constructor() {
      const n = ++seen.sockets;
      this.readyState = 0;
      setTimeout(() => {
        if (n <= failures) { this.readyState = 3; this.onerror && this.onerror({}); return; }
        this.readyState = 1; this.onopen && this.onopen({});
      }, 2);
    }
    addEventListener() {}
    close() { this.readyState = 3; }
    send(text) {
      const [type, a, b] = JSON.parse(text);
      const say = (m) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(m) }), 1);
      if (type === 'REQ') { this.subs = [...(this.subs || []), [a, b]]; say(['EOSE', a]); }
      if (type !== 'EVENT') return;
      const { method } = JSON.parse(ctx.NostrTools.nip04.decrypt(wallet, a.pubkey, a.content));
      seen.asked.push(method);
      say(['OK', a.id, true, '']);
      // Signed inside the sandbox: the library refuses objects made outside it.
      ctx.draft = JSON.stringify({ kind: 23195, created_at: a.created_at, tags: [['p', a.pubkey], ['e', a.id]], content: ctx.NostrTools.nip04.encrypt(wallet, a.pubkey, JSON.stringify({ result: { balance: 5000, preimage: 'aa' } })) });
      const reply = vm.runInContext('NostrTools.finalizeEvent(JSON.parse(draft), new Uint8Array(32).fill(7))', ctx);
      for (const [id, f] of this.subs || []) if (f['#e'] && f['#e'].includes(a.id)) say(['EVENT', id, reply]);
    }
  }
  const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, URL, URLSearchParams, TextEncoder, TextDecoder, crypto: webcrypto, atob, btoa, WebSocket: Socket };
  ctx.self = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['nostr-tools.js', 'ws-guard.js', 'nwc-client.js']) vm.runInContext(read(f), ctx, { filename: f });
  const wallet = vm.runInContext('new Uint8Array(32).fill(7)', ctx);
  const uri = 'nostr+walletconnect://' + ctx.NostrTools.getPublicKey(wallet) + '?relay=wss%3A%2F%2Frelay.example&secret=' + '0c'.repeat(32);
  return { seen, client: ctx.SidecarNWC.makeClient(uri) };
}
const later = (ms) => new Promise((r) => setTimeout(r, ms));

test('one failed connection costs a moment, not the request', async () => {
  const { seen, client } = world(1);
  const start = Date.now();
  assert.equal((await client.getBalance()).balance, 5000);
  assert.ok(Date.now() - start < 3000);
  assert.deepEqual(seen.asked, ['get_balance']);
  client.close();
});

test('a payment tried again is still asked for once', async () => {
  const { seen, client } = world(2);
  await client.payInvoice('lnbc10n1x');
  await later(50);
  assert.deepEqual(seen.asked, ['pay_invoice']);
  client.close();
});

test('a relay that never opens is what gets the blame, and nothing is sent afterwards', async () => {
  const { seen, client } = world(Infinity);
  await assert.rejects(() => client.lookupInvoice({ payment_hash: 'x' }, 1200), (e) => {
    assert.equal(e.relayDown, true, e.message);
    assert.ok(!e.walletSilent, 'the wallet was never asked');
    assert.ok(!e.walletDenied, 'still not proof about money');
    return true;
  });
  const { sockets } = seen;
  await later(1500);
  assert.equal(seen.sockets, sockets, 'it went on trying after saying it had failed');
  assert.deepEqual(seen.asked, []);
  client.close();
});

test('closing the client ends the wait', async () => {
  const { client } = world(Infinity);
  const answer = client.getBalance();
  setTimeout(() => client.close(), 100);
  const start = Date.now();
  await assert.rejects(() => answer, /closed/);
  assert.ok(Date.now() - start < 3000);
});
