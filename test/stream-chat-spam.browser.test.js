'use strict';

// SPAM AND MUTES IN A STREAM'S CHAT. The chat asks the panel about the messages it shows
// (SidecarStreamChatAccount.judge), and the panel answers with the bell's spam check: a
// stranger's message the model is sure of comes back to be folded, while you and the people
// you follow show as they are, however they write. A message that is only a link to a note
// is read with the note it points to, which is the usual shape of chat spam. Mute comes from
// the bell's writer. Against the REAL extension and its real model; the bundles are from the
// model's reference set, as in nspam-bell.browser.test.js.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startExtension, CHROME, sleep, _internals: { SK } } = require('./helpers/real-extension');
SK.eve = '7e'.repeat(32);

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const fixtures = fs.readFileSync(path.join(__dirname, 'fixtures', 'nspam', 'parity_fixtures.jsonl'), 'utf8')
  .trim().split('\n').map((l) => JSON.parse(l));
const PERSON = fixtures[16];
const BOT = fixtures[13];

test('the chat’s spam check folds a stranger’s spam, reads a linked note, and leaves follows alone', opts, async (t) => {
  assert.equal(PERSON.label, 0);
  assert.equal(BOT.label, 1);
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    const now = Math.floor(Date.now() / 1000);
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea]], content: '' }, 'me');
    // A note of Dan's that the bot text fills, for a message that only links to it.
    const linked = x.put({ kind: 1, created_at: now - 3000, tags: [], content: BOT.notes[0].content }, 'dan');
    await x.reload();
    // Straight after the panel opens: no network yet and no follow list loaded, so the check
    // has to find out who you follow before it folds anything.
    const r = await x.evaluate(`(async () => {
      const NT = window.NostrTools;
      const chat = (who, content, i) => ({ id: (who + i).padEnd(64, '0').slice(0, 64).replace(/[^0-9a-f]/g, '0'), kind: 1311, pubkey: who, created_at: ${now} - 600 + i * 60, tags: [['a', '30311:x:y']], content });
      const dan = ${JSON.stringify(x.dan)}, cal = ${JSON.stringify(x.cal)}, bea = ${JSON.stringify(x.bea)};
      const bot = ${JSON.stringify(BOT.notes.map((n) => n.content))};
      const person = ${JSON.stringify(PERSON.notes.map((n) => n.content))};
      const link = 'https://njump.to/' + NT.nip19.noteEncode(${JSON.stringify(linked.id)});
      const events = [
        ...bot.slice(1, 3).map((c, i) => ({ ...chat('d' + i, c, i), pubkey: dan })),
        ...person.slice(0, 2).map((c, i) => ({ ...chat('c' + i, c, i), pubkey: cal })),
        ...bot.slice(1, 3).map((c, i) => ({ ...chat('b' + i, c, i), pubkey: bea })),
      ];
      const linkOnly = { ...chat('e0', link, 9), pubkey: ${JSON.stringify(x.nt.pubkey('eve'))} };
      const spam = await window.SidecarStreamChatAccount.judge([...events, linkOnly]);
      // Who the chat may show before the check answers: you and the people you follow.
      const A = window.SidecarStreamChatAccount;
      const vouched = { me: A.vouched(A.identity().pubkey), bea: A.vouched(bea), dan: A.vouched(dan) };
      return { spam, vouched, dan: events.filter((e) => e.pubkey === dan).map((e) => e.id), cal: events.filter((e) => e.pubkey === cal).map((e) => e.id), bea: events.filter((e) => e.pubkey === bea).map((e) => e.id), link: linkOnly.id };
    })()`);
    for (const id of r.dan) assert.ok(r.spam.includes(id), 'a stranger’s bot message was not folded');
    for (const id of r.cal) assert.ok(!r.spam.includes(id), 'a stranger who writes like a person was folded');
    for (const id of r.bea) assert.ok(!r.spam.includes(id), 'someone you follow was folded');
    assert.ok(r.spam.includes(r.link), 'a message that only links to a spam note was not folded');
    assert.deepEqual(r.vouched, { me: true, bea: true, dan: false }, 'the chat would hold back the wrong people');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('with the sort switched off, the chat folds nothing', opts, async (t) => {
  let x;
  try { x = await startExtension({ settings: { notifWotFilter: false } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const spam = await x.evaluate(`window.SidecarStreamChatAccount.judge(${JSON.stringify(BOT.notes.map((n, i) => ({ id: String(i).repeat(64).slice(0, 64), kind: 1311, pubkey: x.dan, created_at: 1700000000 + i, tags: [], content: n.content })))})`);
    assert.deepEqual(spam, []);
  } finally { x.close(); }
});
