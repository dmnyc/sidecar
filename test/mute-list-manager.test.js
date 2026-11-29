'use strict';

// THE MUTE LIST, MANAGED THE WAY MUTABLE DOES. A new mute is saved to the private part only,
// and a public part written by another app is never rewritten except to take entries out of
// it: into the private part, or off the list. Nothing moves from private to public. A private
// entry can carry a reason and the note it was muted over, in Mutable's shape,
// ['p', <pubkey>, <reason>, <note id>], so either app reads the other's. These run the real
// writer against stand-in relays.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n');

const source = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
function lift(pattern, label) {
  const m = source.match(pattern);
  if (!m) throw new Error('Could not find ' + label + ' in sidepanel.js');
  return m[0];
}
const plain = (x) => JSON.parse(JSON.stringify(x));

const ME = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const CAL = 'c'.repeat(64);
const DAN = 'd'.repeat(64);
const NOTE = '1'.repeat(64);
const RELAY = 'wss://relay.test';

const CODE = [
  lift(/  const emptyMuteSet = [^\n]*\n/, 'emptyMuteSet'),
  lift(/  function collectMuteTags\(tags, into\) \{[\s\S]*?\n  \}\n/, 'collectMuteTags'),
  lift(/  function applyLocalMutes\(entries, set\) \{[\s\S]*?\n  \}\n/, 'applyLocalMutes'),
  lift(/  async function listRelays\(pubkey\) \{[\s\S]*?\n  \}\n/, 'listRelays'),
  lift(/  async function readOwnList\([\s\S]*?\n  \}\n/, 'readOwnList'),
  lift(/  let _muteWrite = [^\n]*\n  function changeMute\([\s\S]*?\n  \}\n(  const [^\n]*\n)+/, 'changeMute'),
  lift(/  const setMuteReason = [^\n]*\n/, 'setMuteReason'),
  lift(/  const makeMutesPrivate = [^\n]*\n/, 'makeMutesPrivate'),
  lift(/  const makeAllMutesPrivate = [^\n]*\n/, 'makeAllMutesPrivate'),
  lift(/  const MUTE_REASONS = [\s\S]*?\n  function cleanMuteReason\(r\) \{[\s\S]*?\n  \}\n/, 'mute reasons'),
  lift(/  async function signRemoval\([\s\S]*?\n  \}\n/, 'signRemoval'),
  lift(/  async function readMuteListForEdit\(pubkey\) \{[\s\S]*?\n  \}\n/, 'readMuteListForEdit'),
  lift(/  async function writeMute\([\s\S]*?\n  \}\n/, 'writeMute'),
].join('\n');

// opts.guard: the worker's overwrite guard, which counts the public people only and refuses a
// list that shrinks unless told the loss is meant.
function world(list, opts = {}) {
  const w = { published: [], signs: [], events: list ? [list] : [] };
  const ctx = withI18n({
    state: { activePubkey: ME },
    _muteLists: new Map(), _localMutes: new Map(),
    readRelayUrls: async () => [RELAY],
    postRelays: async () => [],
    poolQueryAnswered: async (relays, f) => {
      const out = w.events.filter((e) => f.kinds.includes(e.kind)).map((e) => ({ pubkey: ME, ...e }));
      if (f.kinds.includes(0)) out.push({ pubkey: ME, kind: 0, created_at: 1, tags: [], content: '{}' });
      return { events: out, answered: true };
    },
    publishSigned: async (ev) => { w.published.push(ev); w.events = [ev]; },
    seedBaseline: () => {}, pruneNameMuted: () => {},
    call: async (m) => {
      if (m.type === 'SIDECAR_OWNER_DECRYPT') return String(m.ciphertext).replace(/^nip44:/, '');
      if (m.type === 'SIDECAR_OWNER_ENCRYPT') return 'nip44:' + m.plaintext;
      if (m.type === 'SIDECAR_OWNER_SIGN') {
        w.signs.push(!!m.confirmedDestructive);
        const before = (list && list.tags.filter((x) => x[0] === 'p').length) || 0;
        const after = m.event.tags.filter((x) => x[0] === 'p').length;
        if (opts.guard && after < before && !m.confirmedDestructive) {
          const e = new Error('This removes people from your mute list.');
          e.destructive = { type: after === 0 ? 'emptied' : 'shrink', from: before, to: after };
          throw e;
        }
        return { ...m.event, id: 'f'.repeat(64), pubkey: ME, sig: '0'.repeat(128) };
      }
      throw new Error('unexpected ' + m.type);
    },
  });
  vm.createContext(ctx);
  vm.runInContext(CODE + '\nglobalThis.api = { addPrivateMute, removeMute, setMuteReason, makeMutesPrivate, makeAllMutesPrivate, muteTagParts, muteTag, muteReasonLabel };', ctx);
  w.api = ctx.api;
  return w;
}
const list = (tags, hidden) => ({ kind: 10000, created_at: 100, tags, content: hidden ? 'nip44:' + JSON.stringify(hidden) : '' });
const privateOf = (ev) => JSON.parse(ev.content.replace(/^nip44:/, ''));

test('a new mute goes into the private part with its note, and the public part is left exactly as it was', async () => {
  const pub = [['p', CAL, 'wss://hint.test'], ['t', 'spoilers'], ['client', 'other app']];
  const w = world(list(pub, [['word', 'crypto']]));
  assert.equal(await w.api.addPrivateMute(ME, w.api.muteTag('p', BOB, '', NOTE)), true);
  const ev = w.published[0];
  assert.deepEqual(plain(ev.tags), pub, 'the public part was rewritten');
  assert.deepEqual(privateOf(ev), [['word', 'crypto'], ['p', BOB, '', NOTE]]);
});

test('a reason is saved on the private entry, in Mutable’s place, and its note is kept', async () => {
  const w = world(list([], [['p', BOB, '', NOTE]]));
  await w.api.setMuteReason(ME, ['p', BOB], 'spam');
  assert.deepEqual(privateOf(w.published[0]), [['p', BOB, 'spam', NOTE]]);
  // Other text, as typed, one line and held to a length.
  await w.api.setMuteReason(ME, ['p', BOB], '  Reply guy\n' + 'x'.repeat(100));
  const [entry] = privateOf(w.published[1]);
  assert.equal(entry[2].startsWith('Reply guy x'), true);
  assert.equal(entry[2].length, 60);
  assert.equal(entry[3], NOTE);
  // And taken off again.
  await w.api.setMuteReason(ME, ['p', BOB], '');
  assert.deepEqual(privateOf(w.published[2]), [['p', BOB, '', NOTE]]);
});

test('giving a reason keeps the note’s relay', async () => {
  const w = world(list([], [['p', BOB, '', NOTE, 'wss://chat.example']]));
  await w.api.setMuteReason(ME, ['p', BOB], 'bot');
  assert.deepEqual(privateOf(w.published[0]), [['p', BOB, 'bot', NOTE, 'wss://chat.example']]);
});

test('a public entry is never given a reason: that would rewrite the public list', async () => {
  const w = world(list([['p', BOB]], []));
  await assert.rejects(() => w.api.setMuteReason(ME, ['p', BOB], 'spam'), /Only a private mute/);
  assert.equal(w.published.length, 0);
});

test('making public mutes private moves them, keeping the others public, and nothing goes the other way', async () => {
  const w = world(list([['p', BOB], ['p', CAL], ['t', 'nostr'], ['client', 'x']], [['p', DAN, 'bot']]), { guard: true });
  await w.api.makeMutesPrivate(ME, [['p', BOB], ['t', 'nostr']]);
  const ev = w.published[0];
  assert.deepEqual(plain(ev.tags), [['p', CAL], ['client', 'x']]);
  assert.deepEqual(privateOf(ev), [['p', DAN, 'bot'], ['p', BOB], ['t', 'nostr']]);
  assert.deepEqual(w.signs, [false, true], 'the guard was passed only because nobody was lost');
});

test('moving every public mute empties the public part without being taken for a wipe', async () => {
  const w = world(list([['p', BOB], ['p', CAL]], []), { guard: true });
  await w.api.makeMutesPrivate(ME, [['p', BOB], ['p', CAL]]);
  assert.deepEqual(plain(w.published[0].tags), []);
  assert.deepEqual(privateOf(w.published[0]), [['p', BOB], ['p', CAL]]);
});

test('an entry already private is not added twice when its public copy moves', async () => {
  const w = world(list([['p', BOB]], [['p', BOB, 'spam', NOTE]]), { guard: true });
  await w.api.makeMutesPrivate(ME, [['p', BOB]]);
  assert.deepEqual(privateOf(w.published[0]), [['p', BOB, 'spam', NOTE]]);
});

test('a private part that cannot be read stops every change', async () => {
  const w = world({ kind: 10000, created_at: 100, tags: [['p', BOB]], content: 'garbage' });
  await assert.rejects(() => w.api.makeMutesPrivate(ME, [['p', BOB]]), /private mutes/);
  await assert.rejects(() => w.api.addPrivateMute(ME, ['p', CAL]), /private mutes/);
  assert.equal(w.published.length, 0);
});

test('Mutable’s shape is read the way Mutable reads it', () => {
  const w = world(null);
  assert.deepEqual(plain(w.api.muteTagParts(['p', BOB, 'spam', NOTE])), { reason: 'spam', note: NOTE, relay: '' });
  assert.deepEqual(plain(w.api.muteTagParts(['p', BOB, '', NOTE])), { reason: '', note: NOTE, relay: '' });
  assert.deepEqual(plain(w.api.muteTagParts(['p', BOB, 'wss://relay.example'])), { reason: '', note: '', relay: '' }, 'a relay hint is no reason, and not the note’s');
  // The note's relay follows the note, where Mutable's parser reads it as neither reason nor note.
  assert.deepEqual(plain(w.api.muteTagParts(['p', BOB, 'bot', NOTE, 'wss://chat.example'])), { reason: 'bot', note: NOTE, relay: 'wss://chat.example' });
  assert.deepEqual(plain(w.api.muteTag('p', BOB, '', NOTE, 'wss://chat.example')), ['p', BOB, '', NOTE, 'wss://chat.example']);
  assert.deepEqual(plain(w.api.muteTag('p', BOB, '', NOTE, 'not a relay')), ['p', BOB, '', NOTE]);
  assert.deepEqual(plain(w.api.muteTag('p', BOB, '', '', 'wss://chat.example')), ['p', BOB], 'a relay with no note means nothing');
  assert.deepEqual(plain(w.api.muteTag('p', BOB, '', '')), ['p', BOB]);
  assert.deepEqual(plain(w.api.muteTag('p', BOB, 'nsfw', '')), ['p', BOB, 'nsfw']);
  assert.equal(w.api.muteReasonLabel('nsfw'), 'NSFW');
  assert.equal(w.api.muteReasonLabel('Reply guy'), 'Reply guy');
});

test('making them all private moves every public mute of all four kinds, as the list reads now, and keeps other tags', async () => {
  const w = world(list([['p', BOB], ['t', 'airdrop'], ['word', 'giveaway'], ['e', NOTE], ['client', 'x'], ['p', CAL, 'wss://hint.test']], [['p', CAL, 'spam']]), { guard: true });
  await w.api.makeAllMutesPrivate(ME);
  const ev = w.published[0];
  assert.deepEqual(plain(ev.tags), [['client', 'x']], 'only the non-mute tag stays public');
  assert.deepEqual(privateOf(ev), [['p', CAL, 'spam'], ['p', BOB], ['t', 'airdrop'], ['word', 'giveaway'], ['e', NOTE]],
    'every public mute moved once, and the private copy kept its reason');
});

test('making them all private with nothing public publishes nothing', async () => {
  const w = world(list([['client', 'x']], [['p', BOB]]));
  const r = await w.api.makeAllMutesPrivate(ME);
  assert.equal(r.changed, false);
  assert.equal(w.published.length, 0);
});
