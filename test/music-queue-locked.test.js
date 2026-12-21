'use strict';

// A QUEUE KEEPS PLAYING BEHIND THE LOCK. The deck stays on the lock screen and public audio
// needs no key, but playMusic and playRadioStation refused everything while locked, so the
// auto-lock ended an album or the jukebox at the end of the current track, and Next, Previous
// and the media keys did nothing. A step through the queue now goes through; a fresh pick from
// a list (which the lock hides anyway) still does not. These run the real functions out of
// streams.js with the rest stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'streams.js'), 'utf8');
const lift = (name) => {
  const start = source.indexOf(`  function ${name}(`);
  return source.slice(start, source.indexOf('\n  }\n', start) + 4);
};

function guardHarness() {
  // Each function stops at its first real step past the guard: a preview track, or a station
  // with no stream. Reaching it proves the guard let the call through.
  const reached = [];
  const ctx = {
    enabled: true, locked: true, isLocked: () => ctx.locked,
    musicCore: {}, radioCore: {},
    directory: { hidden: false }, directoryError: (text) => reached.push(text),
    t: (s) => s, message() {}, messageEl: {}, setTimeout() {},
  };
  vm.createContext(ctx);
  vm.runInContext(lift('playMusic') + lift('playRadioStation'), ctx);
  return { ctx, reached };
}

test('locked: a fresh pick is refused, a queue step goes through (tracks)', () => {
  const h = guardHarness();
  h.ctx.playMusic({ isPreview: true }, []);
  assert.equal(h.reached.length, 0, 'a fresh pick played behind the lock');
  h.ctx.playMusic({ isPreview: true }, [], { queueStep: true });
  assert.equal(h.reached.length, 1, 'the next track in the queue was refused behind the lock');
});

test('locked: a fresh pick is refused, a queue step goes through (stations)', () => {
  const h = guardHarness();
  h.ctx.playRadioStation({ candidates: [] }, []);
  assert.equal(h.reached.length, 0);
  h.ctx.playRadioStation({ candidates: [] }, [], { queueStep: true });
  assert.equal(h.reached.length, 1, 'the next station in the queue was refused behind the lock');
});

test('next, previous, the end of a track and the jukebox all step with queueStep', () => {
  const calls = [];
  const ctx = {
    musicMode: true, radioMode: false, podcastMode: false, jukeboxMode: false,
    musicQueue: ['a', 'b', 'c'], musicQueueIndex: 1, radioQueue: ['r0', 'r1'], radioQueueIndex: 0,
    audio: { currentTime: 0 }, paintMusicProgress() {},
    playMusic: (track, queue, opts) => calls.push({ track, opts }),
    playRadioStation: (station, queue, opts) => calls.push({ station, opts }),
    buildJukeboxQueue: () => ['j0'],
    Number,
  };
  vm.createContext(ctx);
  vm.runInContext(lift('stepMusicQueue'), ctx);
  ctx.stepMusicQueue(1); ctx.stepMusicQueue(-1);
  ctx.musicQueueIndex = 2; ctx.jukeboxMode = true; ctx.stepMusicQueue(1);
  ctx.radioMode = true; ctx.stepMusicQueue(1);
  assert.deepEqual(calls.map((c) => c.track || c.station), ['c', 'a', 'j0', 'r1']);
  assert.ok(calls.every((c) => c.opts && c.opts.queueStep === true), 'a queue step went out without queueStep');
});

test('the end of a track in a plain queue (no jukebox) steps with queueStep too', () => {
  const start = source.indexOf("    audio.addEventListener('ended', () => {");
  const body = source.slice(start, source.indexOf('\n    });\n', start) + 8);
  const handlers = {}, calls = [];
  const ctx = {
    audio: { duration: 200, addEventListener: (name, fn) => { handlers[name] = fn; } },
    syncEntryStreaming() {}, paintMusicTransport() {}, stepMusicQueue() { calls.push('step'); },
    musicMode: true, selected: {}, radioMode: false, podcastMode: false, jukeboxMode: false, jukeboxErrors: 0,
    musicQueue: ['a', 'b'], musicQueueIndex: 0,
    playMusic: (track, queue, opts) => calls.push({ track, opts }),
    Number,
  };
  vm.createContext(ctx);
  vm.runInContext(body, ctx);
  handlers.ended();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].track, 'b');
  assert.equal(calls[0].opts && calls[0].opts.queueStep, true, 'an album stopped at the end of a track behind the lock');
});
