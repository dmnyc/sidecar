'use strict';
// A pretend Nostr Wallet Connect wallet, answering on the test relay, and invoices for it.
// `behave` decides what a payment does, so a test can make one slow, refused or silent.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL, queueMicrotask });
ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'nostr-tools.js'), 'utf8'), ctx);
vm.runInContext(`
  const bytes = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
  this.pub = (sk) => NostrTools.getPublicKey(bytes(sk));
  this.open = (sk, from, c) => NostrTools.nip04.decrypt(sk, from, c);
  this.notice = (sk, to, text) => JSON.stringify(NostrTools.finalizeEvent({ kind: 23196, created_at: Math.floor(Date.now() / 1000), tags: [['p', to]], content: NostrTools.nip04.encrypt(sk, to, text) }, bytes(sk)));
  this.sign = (sk, e) => JSON.stringify(NostrTools.finalizeEvent(JSON.parse(e), bytes(sk)));
  this.reply = (sk, to, id, text) => JSON.stringify(NostrTools.finalizeEvent({ kind: 23195, created_at: Math.floor(Date.now() / 1000), tags: [['p', to], ['e', id]], content: NostrTools.nip04.encrypt(sk, to, text) }, bytes(sk)));
`, ctx);

const CHARS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function words(buf) {
  let acc = 0; let bits = 0; const out = [];
  for (const b of buf) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { out.push((acc >> (bits - 5)) & 31); bits -= 5; } acc &= (1 << bits) - 1; }
  if (bits) out.push((acc << (5 - bits)) & 31);
  return out;
}
const tagged = (type, buf) => { const w = words(buf); return [type, w.length >> 5, w.length & 31, ...w]; };
// The bech32 checksum, which the panel's own reader checks.
function checksum(hrp, data) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of [...[...hrp].map((c) => c.charCodeAt(0) >>> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31), ...data, 0, 0, 0, 0, 0, 0]) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i];
  }
  return Array.from({ length: 6 }, (_, i) => ((chk ^ 1) >>> (5 * (5 - i))) & 31);
}
// Shaped like BOLT11 as far as Sidecar reads it. The signature is zeros.
function invoice(sats, memo = 'test') {
  const now = Math.floor(Date.now() / 1000);
  const time = Array.from({ length: 7 }, (_, i) => Math.floor(now / 32 ** (6 - i)) % 32);
  const data = [...time, ...tagged(1, crypto.randomBytes(32)), ...tagged(13, Buffer.from(memo)), ...new Array(104).fill(0)];
  const hrp = 'lnbc' + sats * 10 + 'n';
  return hrp + '1' + [...data, ...checksum(hrp, data)].map((w) => CHARS[w]).join('');
}

function pretendWallet(sk, { balance = 50000, behave = async () => ({}) } = {}) {
  const pubkey = ctx.pub(sk);
  const paid = [];
  const w = {
    pubkey, paid, behave, balance, busy: 0, mostAtOnce: 0, asked: 0, listed: 0, silent: false,
    connection: (relayUrl, clientSk) => `nostr+walletconnect://${pubkey}?relay=${encodeURIComponent(relayUrl)}&secret=${clientSk}`,
    // For startRelay's onEvent.
    async onEvent(ev, { push }) {
      if (ev.kind !== 23194 || !ev.tags.some((t) => t[0] === 'p' && t[1] === pubkey)) return;
      const { method, params } = JSON.parse(await ctx.open(sk, ev.pubkey, ev.content));
      let result = null; let error = null;
      if (method === 'get_balance') w.asked++;
      if (method === 'list_transactions') w.listed++;
      if (method === 'get_balance' && w.silent) return;
      if (method === 'get_balance') result = { balance: w.balance * 1000 };
      else if (method === 'list_transactions') result = { transactions: w.history || paid.map((p) => ({ type: 'outgoing', amount: 1000, description: 'x', settled_at: 1 })) };
      else if (method === 'lookup_invoice') result = { settled_at: w.settled ? 1 : null };
      else if (method === 'make_invoice') result = { invoice: invoice(params.amount / 1000, params.description) };
      else if (method === 'pay_invoice') {
        paid.push(params.invoice);
        w.mostAtOnce = Math.max(w.mostAtOnce, ++w.busy);
        const r = await w.behave(params.invoice);
        w.busy--;
        if (r === 'silent') return;
        if (r.error) error = r.error; else result = { preimage: '00'.repeat(32) };
      } else error = { code: 'NOT_IMPLEMENTED', message: method };
      push(JSON.parse(await ctx.reply(sk, ev.pubkey, ev.id, JSON.stringify({ result_type: method, result, error }))));
    },
  };
  // Say a payment came or went, to whoever is connected with clientSk.
  w.notify = async (relay, clientSk, type, notification) => relay.push(JSON.parse(await ctx.notice(sk, ctx.pub(clientSk), JSON.stringify({ notification_type: type, notification }))));
  return w;
}
// A zap request as a wallet hands it back: the signed event, as text.
const zapRequest = (sk, { content = '', to = '00'.repeat(32), tags = [] } = {}) => ctx.sign(sk, JSON.stringify({ kind: 9734, created_at: 1700000000, content, tags: [['p', to], ['relays', 'wss://relay.test'], ...tags] }));
const signProfile = (sk, p) => JSON.parse(ctx.sign(sk, JSON.stringify({ kind: 0, created_at: 1700000000, content: JSON.stringify(p), tags: [] })));
module.exports = { pretendWallet, invoice, zapRequest, signProfile, pubOf: ctx.pub };
