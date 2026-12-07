'use strict';

// The periodic relay check's decisions (relay-watch.js): a relay is named only after
// repeated failures over half a day, an answer clears it, sign-in and payment gates never
// count, "Keep it" sets the run aside, and a relay taken off the list is forgotten.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../relay-watch.js');

const PK = 'a'.repeat(64);
const H = 60 * 60 * 1000;
const A = 'wss://a.example', B = 'wss://b.example', C = 'wss://c.example';
const round = (store, at, verdicts) => W.record(store, PK, Object.entries(verdicts).map(([url, verdict]) => ({ url, verdict })), at);

test('due every six hours, per account', () => {
  assert.equal(W.due({}, PK, 1000), true);
  const s = round({}, 1, { [A]: 'healthy' });
  assert.equal(W.due(s, PK, 5 * H), false);
  assert.equal(W.due(s, PK, 6 * H + 1), true);
  assert.equal(W.due(s, 'b'.repeat(64), 1), true, 'another account shares the clock');
});

test('one failure, or failures inside half a day, say nothing', () => {
  let s = round({}, 1, { [A]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A]), []);
  s = round(s, 6 * H, { [A]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A]), [], 'two failures six hours apart are not yet half a day');
  s = round(s, 12 * H + 1, { [A]: 'not-serving' });
  assert.deepEqual(W.failing(s, PK, [A]), [A]);
  assert.equal(W.since(s, PK, A), 1);
});

test('an answer clears the run', () => {
  let s = round({}, 0, { [A]: 'down' });
  s = round(s, 12 * H, { [A]: 'healthy' });
  s = round(s, 18 * H, { [A]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A]), [], 'the run started again at the last failure');
});

test('a relay asking for sign-in or payment is answering, not failing', () => {
  let s = {};
  for (let h = 0; h <= 24; h += 6) s = round(s, h * H, { [A]: 'auth-gated', [B]: 'gated' });
  assert.deepEqual(W.failing(s, PK, [A, B]), []);
});

test('Keep it sets the run aside until the relay answers again', () => {
  let s = round({}, 0, { [A]: 'down', [B]: 'down' });
  s = round(s, 13 * H, { [A]: 'down', [B]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A, B]), [A, B]);
  s = W.keep(s, PK, A);
  assert.deepEqual(W.failing(s, PK, [A, B]), [B]);
  s = round(s, 20 * H, { [A]: 'down', [B]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A, B]), [B], 'kept stays kept through the run');
  s = round(s, 26 * H, { [A]: 'healthy', [B]: 'down' });
  s = round(s, 32 * H, { [A]: 'down', [B]: 'down' });
  s = round(s, 45 * H, { [A]: 'down', [B]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A, B]), [B, A], 'a new run after an answer is named again, longest first');
});

test('only relays still on the list are named, and one taken off is forgotten', () => {
  let s = round({}, 0, { [A]: 'down', [C]: 'down' });
  s = round(s, 13 * H, { [A]: 'down', [C]: 'down' });
  assert.deepEqual(W.failing(s, PK, [A]), [A]);
  s = round(s, 19 * H, { [A]: 'down' }); // C was removed from the list
  s = round(s, 20 * H, { [A]: 'down', [C]: 'down' }); // and added back
  assert.deepEqual(W.failing(s, PK, [A, C]), [A]);
});

test('a broken store reads as empty', () => {
  assert.equal(W.due(null, PK, 1), true);
  assert.deepEqual(W.failing({ [PK]: 'junk' }, PK, [A]), []);
  assert.deepEqual(W.failing(undefined, PK, [A]), []);
});

test('a round where every relay failed counts only if the control relay answered', () => {
  const all = [{ url: A, verdict: 'down' }, { url: B, verdict: 'not-serving' }];
  assert.equal(W.needsControl(all), true);
  assert.equal(W.roundCounts(all, null), false, 'no control asked: cannot tell');
  assert.equal(W.roundCounts(all, { url: C, verdict: 'down' }), false, 'the connection is down, not the relays');
  assert.equal(W.roundCounts(all, { url: C, verdict: 'healthy' }), true, 'the connection works: the relays are down');
  assert.equal(W.roundCounts(all, { url: C, verdict: 'auth-gated' }), true, 'asking for sign-in is an answer');
});

test('a round where any relay answered counts without a control', () => {
  const some = [{ url: A, verdict: 'down' }, { url: B, verdict: 'healthy' }];
  assert.equal(W.needsControl(some), false);
  assert.equal(W.roundCounts(some, null), true);
  assert.equal(W.roundCounts([], null), false, 'an empty round says nothing');
});

test('a relay that answers its second try answered the round', () => {
  const first = [{ url: A, verdict: 'down' }, { url: B, verdict: 'down' }, { url: C, verdict: 'healthy' }];
  assert.deepEqual(W.failedUrls(first), [A, B], 'only the failures are asked again');
  const merged = W.mergeRetry(first, [{ url: A, verdict: 'healthy' }, { url: B, verdict: 'not-serving' }]);
  assert.deepEqual(merged.map((r) => r.verdict), ['healthy', 'down', 'healthy'], 'A recovered, B failed both');
  // Recorded: A is cleared, B fails.
  const s = W.record({}, PK, merged, 1);
  assert.deepEqual(Object.keys(s[PK].relays), [B]);
  assert.deepEqual(W.mergeRetry(first, []).map((r) => r.verdict), ['down', 'down', 'healthy'], 'no second answer leaves the first');
});

test('any one of several control relays answering shows the connection works', () => {
  const all = [{ url: A, verdict: 'down' }];
  assert.equal(W.roundCounts(all, [{ url: 'c1', verdict: 'down' }, { url: 'c2', verdict: 'down' }]), false);
  assert.equal(W.roundCounts(all, [{ url: 'c1', verdict: 'down' }, { url: 'c2', verdict: 'healthy' }]), true, 'one control out is not your connection');
  assert.equal(W.CONTROLS >= 2, true);
});
