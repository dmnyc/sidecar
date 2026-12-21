'use strict';

// A DRAFT'S COPY ON THE RELAYS BELONGS TO THE ACCOUNT WHOSE SLOT IT IS. The composer tab keeps
// one draft slot per active account and saves its relay copy under that account, while
// "Posting as" can name another. Posting must blank the copy under the slot's account,
// whichever account the note went out as, or the posted draft comes back from the relays.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startExtension, CHROME, sleep, _internals: { SK } } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };
SK.other = '5e'.repeat(32);

function selfCipher(hex) {
  const ctx = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, console, URL });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8'), ctx);
  vm.runInContext(`
    const sk = Uint8Array.from(${JSON.stringify(hex)}.match(/../g).map((h) => parseInt(h, 16)));
    const ck = NostrTools.nip44.v2.utils.getConversationKey(sk, NostrTools.getPublicKey(sk));
    this.enc = (s) => NostrTools.nip44.v2.encrypt(s, ck);
    this.pk = NostrTools.getPublicKey(sk);
  `, ctx);
  return { enc: ctx.enc, pk: ctx.pk };
}

async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(100); }
  throw new Error('timed out');
}

test('posting as another account blanks the relay copy under the account whose draft it was', opts, async (t) => {
  let x;
  try { x = await startExtension({ settings: { noteCountdown: false } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const { enc } = selfCipher(SK.me);
    const other = selfCipher(SK.other).pk;
    const now = Math.floor(Date.now() / 1000);
    for (const who of ['me', 'other']) x.put({ kind: 10002, created_at: now - 500, tags: [['r', x.relay.url]], content: '' }, who);
    x.put({ kind: 10013, created_at: now - 400, tags: [], content: enc(JSON.stringify([['relay', x.relay.url]])) }, 'me');
    x.put({ kind: 31234, created_at: now - 300, tags: [['d', 'mine-1'], ['k', '1'], ['expiration', String(now + 3600)]],
      content: enc(JSON.stringify({ kind: 1, created_at: now - 300, tags: [], content: 'Going out as Other' })) }, 'me');

    const add = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: SK.other, name: 'Other' });
    assert.ok(add && add.ok !== false, JSON.stringify(add));
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: x.me });
    const sum = await x.evaluate(`window.SidecarCore.draftSum({ text: 'Going out as Other', media: [] })`);
    // My slot, saved to my relays, set to post as Other.
    await x.message({ type: 'SIDECAR_SECRET_SET', store: 'drafts', value: {
      [x.me]: { text: 'Going out as Other', media: [], savedAt: Date.now(), postAs: other, relay: { d: 'mine-1', k: 1, at: now - 300, sum } },
    } });

    const tab = await x.openPage(`chrome-extension://${x.extId}/compose.html`);
    const end = Date.now() + 15000;
    while (Date.now() < end && !(await tab.evaluate(`(() => { const b = document.getElementById('compose-post'); return !!b && !b.disabled; })()`))) await sleep(150);
    await tab.evaluate(`document.getElementById('compose-post').click()`);

    const note = await until(() => x.relay.events.find((e) => e.kind === 1 && e.content === 'Going out as Other'), 15000);
    assert.equal(note.pubkey, other, 'the note went out as Other');
    const blank = await until(() => x.relay.events.find((e) => e.kind === 31234 && e.content === '' && e.tags.some((tg) => tg[0] === 'd' && tg[1] === 'mine-1')), 15000)
      .catch(() => null);
    assert.ok(blank, 'a blank for the posted draft went out');
    assert.equal(blank.pubkey, x.me, 'the blank is under the account whose draft it was, which saved the copy');
  } finally { x.close(); }
});
