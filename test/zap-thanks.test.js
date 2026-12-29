'use strict';

// THANKS FOR A ZAP is a reaction to its receipt. The receipt is written by a wallet service, so
// who gets thanked, and who must not be, is decided here.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
const lift = (re) => { const m = source.match(re); assert.ok(m, 'not found: ' + re); return m[0]; };
const fnRe = (name) => new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}\\n');

const ME = 'a'.repeat(64), ANA = 'b'.repeat(64), SERVICE = 'c'.repeat(64), THROWAWAY = 'd'.repeat(64);

function load({ inbox = [], read = ['wss://ana.example/'] } = {}) {
  const sent = { own: [], reader: [] };
  const ctx = vm.createContext({
    JSON, Set, Promise, setTimeout, console, state: { activePubkey: ME }, t: (s) => s,
    inboxRelays: async () => inbox, normalizeRelay: (u) => u.replace(/\/$/, ''),
    authorRelayHint: async (pk) => (pk === ANA ? 'wss://ana.example' : 'wss://wrong.example'),
    call: async (m) => (m.type === 'SIDECAR_OWNER_SIGN' ? { ...m.event, id: '1'.repeat(64), pubkey: ME } : {}),
    publishSigned: async (ev) => { sent.own.push(ev); },
    getNip65: async (pk) => (pk === ANA ? { read } : null),
    publishToRelays: async (relays, ev) => { sent.reader.push({ relays, ev }); },
    CLIENT_TAG: ['client', 'Sidecar'],
  });
  vm.runInContext([fnRe('zapSender'), fnRe('zapThanksTo'), /  const isZapThanks = [^\n]*\n/, fnRe('zapReceiptHint'), fnRe('publishReaction'), fnRe('sendToReader')]
    .map(lift).join('\n') + '\nglobalThis.api = { zapThanksTo, isZapThanks, zapReceiptHint, publishReaction };', ctx);
  return { ...ctx.api, sent };
}

const receipt = ({ by = ANA, tags = [], desc, P } = {}) => ({
  id: 'e'.repeat(64), kind: 9735, pubkey: SERVICE, content: '',
  tags: [['p', ME], ...(P ? [['P', P]] : []), ['description', desc !== undefined ? desc : JSON.stringify({ kind: 9734, pubkey: by, tags, content: '' })]],
});

test('THE ZAPPER IS THANKED, never the wallet service that wrote the receipt', () => {
  const { zapThanksTo } = load();
  assert.equal(zapThanksTo(receipt(), ME), ANA);
  assert.equal(zapThanksTo(receipt({ by: SERVICE }), ME), '');
});

test('nobody to thank: an anonymous zap, your own, one that cannot be read, and anything else', () => {
  const { zapThanksTo } = load();
  assert.equal(zapThanksTo(receipt({ by: THROWAWAY, tags: [['anon']] }), ME), '');
  assert.equal(zapThanksTo(receipt({ by: THROWAWAY, tags: [['anon', '']] }), ME), '');
  assert.equal(zapThanksTo(receipt({ by: ME }), ME), '');
  for (const desc of ['', '{', 'null', '[]', '{"tags":"x"}', JSON.stringify({ pubkey: '<b>', tags: [] })]) {
    assert.equal(zapThanksTo(receipt({ desc }), ME), '', desc);
  }
  assert.equal(zapThanksTo({ kind: 9735, pubkey: SERVICE, tags: [] }, ME), '');
  assert.equal(zapThanksTo({ kind: 1, pubkey: ANA, tags: [] }, ME), '');
  assert.equal(zapThanksTo(null, ME), '');
});

test('THE EVENT: the receipt in e with a relay that has it, the zapper in p, and it reaches where they read', async () => {
  const { publishReaction, sent } = load({ inbox: ['wss://mine.example'] });
  const ev = receipt({ tags: [['relays', 'wss://first.example', 'wss://mine.example/']] });
  await publishReaction(ev, '🙏');
  await new Promise((r) => setTimeout(r, 5));
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.equal(sent.own.length, 1);
  assert.equal(sent.own[0].content, '🙏');
  assert.deepEqual(plain(sent.own[0].tags).slice(0, 3), [
    ['e', ev.id, 'wss://mine.example/', SERVICE], ['p', ANA, 'wss://ana.example'], ['k', '9735']]);
  assert.deepEqual(plain(sent.reader.map((s) => s.relays)), [['wss://ana.example/']]);
});

test('nothing is signed when there is nobody to thank', async () => {
  const { publishReaction, sent } = load();
  await assert.rejects(publishReaction(receipt({ tags: [['anon']] }), '🙏'));
  assert.equal(sent.own.length, 0);
});

test('a reaction to a note is unchanged: its author, and no extra relays', async () => {
  const { publishReaction, sent } = load();
  await publishReaction({ id: 'f'.repeat(64), kind: 1, pubkey: ANA, tags: [] }, '🔥');
  assert.deepEqual(JSON.parse(JSON.stringify(sent.own[0].tags)).slice(0, 3), [
    ['e', 'f'.repeat(64), 'wss://ana.example', ANA], ['p', ANA, 'wss://ana.example'], ['k', '1']]);
  assert.equal(sent.reader.length, 0);
});

test('the receipt’s relay comes from its request, and only a wss:// one', async () => {
  const { zapReceiptHint } = load();
  assert.equal(await zapReceiptHint(receipt({ tags: [['relays', 'ws://127.0.0.1:1', 'javascript:x', 'wss://ok.example']] })), 'wss://ok.example');
  assert.equal(await zapReceiptHint(receipt({ desc: '{' })), '');
});

test('a reaction to your zap is told apart from one to your note', () => {
  const { isZapThanks } = load();
  assert.equal(isZapThanks({ kind: 7, tags: [['k', '9735']] }), true);
  assert.equal(isZapThanks({ kind: 7, tags: [['k', '1']] }), false);
  assert.equal(isZapThanks({ kind: 7 }), false);
  assert.equal(isZapThanks({ kind: 1, tags: [['k', '9735']] }), false);
});
