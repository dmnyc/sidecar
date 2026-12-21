'use strict';

// THE END REEL'S CUE (end-reel.js, watchEnd): when a stream has nothing more to show, the panel
// and the watch tab roll a film loop over the player instead of leaving the browser's spinner
// turning. This runs the real watcher against a stand-in video and a hand-cranked clock.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { watchEnd, writeScript, FPS, LOOP, LEAD, STILL, STALL_MS } = require('../end-reel.js');

function rig({ live = true } = {}) {
  const video = new EventTarget();
  video.paused = false;
  video.readyState = 1;
  const timers = new Map();
  let next = 1;
  const log = [];
  const state = { live };
  const watcher = watchEnd(video, {
    live: () => state.live,
    onEnd: (why) => log.push('end:' + why),
    onBack: () => log.push('back'),
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id; },
    clearTimer: (id) => timers.delete(id),
  });
  const fire = (type) => video.dispatchEvent(new Event(type));
  const crank = () => { const due = [...timers.values()]; timers.clear(); due.forEach((t) => t.fn()); };
  return { video, watcher, log, state, fire, crank, timers };
}

test('a live stream that runs dry for the stall time rolls the reel, and coming back hands it back', () => {
  const r = rig();
  r.fire('waiting');
  assert.equal(r.timers.size, 1);
  assert.equal([...r.timers.values()][0].ms, STALL_MS);
  r.crank();
  assert.deepEqual(r.log, ['end:stalled']);
  assert.equal(r.watcher.out, 'stalled');
  // More waiting while the reel runs is not a second end.
  r.fire('waiting');
  assert.equal(r.timers.size, 0);
  r.fire('playing');
  assert.deepEqual(r.log, ['end:stalled', 'back']);
  assert.equal(r.watcher.out, null);
});

test('a wait that ends before the stall time is only buffering', () => {
  const r = rig();
  r.fire('waiting');
  r.fire('playing');
  assert.equal(r.timers.size, 0, 'playing again clears the stall clock');
  r.crank();
  assert.deepEqual(r.log, []);
});

test('a stream that has data again by the stall time, or was paused, is not ended', () => {
  const r = rig();
  r.fire('waiting');
  r.video.readyState = 4;
  r.crank();
  assert.deepEqual(r.log, []);
  r.video.readyState = 1;
  r.fire('waiting');
  r.video.paused = true;
  r.crank();
  assert.deepEqual(r.log, []);
});

test('a live stream whose playlist closes ends with ended', () => {
  const r = rig();
  r.fire('ended');
  assert.deepEqual(r.log, ['end:ended']);
});

test('a replay or a file is left alone at its end and while it buffers', () => {
  const r = rig({ live: false });
  r.fire('ended');
  r.fire('waiting');
  assert.equal(r.timers.size, 0);
  r.crank();
  assert.deepEqual(r.log, []);
});

test('a failure rolls the reel once, and a new source starts clean', () => {
  const r = rig({ live: false });
  r.watcher.fail();
  r.watcher.fail();
  r.fire('ended');
  assert.deepEqual(r.log, ['end:failed']);
  r.watcher.reset();
  assert.equal(r.watcher.out, null);
  r.state.live = true;
  r.fire('waiting');
  r.watcher.reset();
  assert.equal(r.timers.size, 0, 'reset stops a stall clock left running');
  r.fire('ended');
  assert.deepEqual(r.log, ['end:failed', 'end:ended']);
});

test('the reel is the same loop every time round', () => {
  const a = writeScript(), b = writeScript();
  assert.equal(a.frames.length, LOOP);
  assert.deepEqual(a, b, 'a fixed seed, so the loop repeats exactly');
  // The splices are where the leader meets the picture and the loop's end its start; nowhere
  // else slips.
  assert.deepEqual(a.frames.map((f, i) => (f.slip ? i : null)).filter((i) => i !== null), [LEAD, LEAD + 1, LOOP - 2, LOOP - 1]);
  // The cue is four frames, as a projectionist's was, and comes near the reel's end.
  assert.equal(a.cue.to - a.cue.from, 4);
  assert.ok(a.cue.from > LOOP - 2 * FPS);
});

test('the leader counts 3, 2, 1, a second apiece, with one sweep of the hand each, then the picture', () => {
  const { frames } = writeScript();
  const counts = frames.map((f) => f.count);
  assert.equal(LEAD, 3 * FPS);
  assert.deepEqual([...new Set(counts.slice(0, LEAD))], [3, 2, 1]);
  for (const n of [3, 2, 1]) assert.equal(counts.filter((c) => c === n).length, FPS, `${n} holds for a second`);
  assert.ok(counts.slice(LEAD).every((c) => c === 0), 'no number on the picture');
  // The hand starts at the top for each number and goes almost all the way round.
  assert.deepEqual([0, FPS, 2 * FPS].map((f) => frames[f].sweep), [0, 0, 0]);
  assert.equal(frames[FPS - 1].sweep, (FPS - 1) / FPS);
  // Everything else on the film is on the picture, after the leader, and inside the loop.
  const { hair, stain, cue } = writeScript();
  for (const span of [hair, stain, cue]) assert.ok(span.from >= LEAD && span.to <= LOOP);
  // Anyone who asked for less motion gets the picture, not a number that never counts down.
  assert.equal(frames[STILL].count, 0);
  assert.equal(frames[STILL].slip, 0);
});
