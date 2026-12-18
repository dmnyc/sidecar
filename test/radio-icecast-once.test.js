'use strict';

// A STATION'S ICECAST STATUS PAGE THAT DID NOT ANSWER IS NOT ASKED AGAIN. PRIVACY.md says a
// server without the page is not asked again, but a failed poll left nothing behind, and every
// resume or recovery from buffering ('playing' again) asked once more. The real
// startIcecastPoll out of streams.js, with fetch stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'streams.js'), 'utf8');
const start = source.indexOf('  const icecastFailed = new Set()');
const CODE = source.slice(start, source.indexOf('\n  }\n', source.indexOf('  function startIcecastPoll(', start)) + 4);
const radioCore = require('../radio-core.js');

function harness(respond) {
  const asked = [], timers = [];
  const ctx = {
    radioCore, radioMode: true, generation: 1, radioHls: null, radioCandidateIndex: 0,
    radioStation: { name: 'Example FM', url: 'https://stream.example.org/live', candidates: ['https://stream.example.org/live'] },
    radioNowTimer: null, radioNowAbort: null, document: { hidden: false }, audio: { paused: false },
    setRadioNowPlaying: (text) => { ctx.nowPlaying = text; },
    fetch: async (url) => { asked.push(url); return respond(); },
    AbortController, JSON, Number,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { ctx, asked, timers, settle: () => new Promise((r) => setTimeout(r, 10)) };
}

test('a status page that fails is asked once, not on every resume', async () => {
  const h = harness(() => ({ ok: false, status: 404, headers: { get: () => null } }));
  h.ctx.startIcecastPoll(1); await h.settle();
  h.ctx.startIcecastPoll(1); await h.settle();
  h.ctx.startIcecastPoll(1); await h.settle();
  assert.equal(h.asked.length, 1, 'the missing status page was asked again');
});

test('a status page that answers keeps being polled', async () => {
  const body = JSON.stringify({ icestats: { source: { listenurl: 'https://stream.example.org/live', title: 'Artist - Song' } } });
  const h = harness(() => ({ ok: true, headers: { get: () => null }, text: async () => body }));
  h.ctx.startIcecastPoll(1); await h.settle();
  assert.equal(h.asked.length, 1);
  assert.equal(h.ctx.nowPlaying, 'Artist - Song');
  assert.ok(h.timers.some((t) => t.ms === 30000), 'the next poll was not scheduled');
});

test('a poll cut short by switching stations does not mark the page as failed', async () => {
  const h = harness(() => { h.ctx.generation++; throw new Error('aborted'); });
  h.ctx.startIcecastPoll(1); await h.settle();
  h.ctx.generation = 3; h.ctx.startIcecastPoll(3); await h.settle();
  assert.equal(h.asked.length, 2, 'an aborted poll stopped the station from being asked later');
});

test('a page that answered before and then misses is asked again, and its old song is taken down', async () => {
  const body = JSON.stringify({ icestats: { source: { listenurl: 'https://stream.example.org/live', title: 'Artist - Song' } } });
  let fail = false;
  const h = harness(() => (fail ? { ok: false, status: 503, headers: { get: () => null } } : { ok: true, headers: { get: () => null }, text: async () => body }));
  h.ctx.startIcecastPoll(1); await h.settle();
  assert.equal(h.ctx.nowPlaying, 'Artist - Song');
  fail = true;
  await h.timers.pop().fn(); await h.settle();
  assert.equal(h.ctx.nowPlaying, '', 'the last song stayed up (and shared) after the page stopped answering');
  assert.ok(h.timers.some((t) => t.ms === 30000), 'a page that used to answer was given up on after one miss');
  fail = false;
  await h.timers.pop().fn(); await h.settle();
  assert.equal(h.ctx.nowPlaying, 'Artist - Song', 'the song did not come back once the page answered again');
});
