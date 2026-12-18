'use strict';

// THE YULE LOG'S WEEK AND ITS CRACKLE. The fire is offered December 18 through 25 on the
// device's own calendar and at no other time, and the crackle is a schedule of pops a test
// can read without any audio.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('../yule-core.js');

test('the week runs from the first minute of December 18 to the last of December 25, local time', () => {
  assert.equal(Y.inYuleWeek(new Date(2026, 11, 17, 23, 59, 59)), false);
  assert.equal(Y.inYuleWeek(new Date(2026, 11, 18, 0, 0, 0)), true);
  assert.equal(Y.inYuleWeek(new Date(2026, 11, 25, 23, 59, 59)), true);
  assert.equal(Y.inYuleWeek(new Date(2026, 11, 26, 0, 0, 0)), false);
  // Not the same days in another month.
  assert.equal(Y.inYuleWeek(new Date(2026, 10, 20, 12)), false);
  assert.equal(Y.inYuleWeek(new Date(2027, 0, 20, 12)), false);
});

test('a season is its year, so next year asks again', () => {
  assert.equal(Y.yuleSeason(new Date(2026, 11, 20)), '2026');
  assert.equal(Y.yuleSeason(new Date(2027, 11, 20)), '2027');
});

test('the crackle is sparse clicks in small runs, mostly ticks and now and then a snap, all inside the span', () => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pops = Y.popSchedule(60, random);
  assert.ok(pops.length > 90 && pops.length < 240, `two or three a second, got ${pops.length} in a minute`);
  for (let i = 1; i < pops.length; i++) assert.ok(pops[i].at > pops[i - 1].at, 'in order');
  assert.ok(pops.every(p => p.at >= 0 && p.at < 60 && p.gain > 0 && p.gain <= 0.9 && p.length > 0 && p.length < 0.08));
  const snaps = pops.filter(p => p.gain >= 0.5).length;
  assert.ok(snaps > 0 && snaps < pops.length * 0.2, 'a few loud snaps among the ticks');
  const gaps = pops.slice(1).map((p, i) => p.at - pops[i].at);
  assert.ok(Math.max(...gaps) > 4 * Math.min(...gaps), 'irregular, not a metronome');
  assert.ok(gaps.filter(g => g < 0.07).length > pops.length * 0.2, 'some clicks come in quick runs');
  assert.ok(pops.filter(p => p.gain < 0.5).every(p => p.length <= 0.005 && p.q >= 4), 'a tick is a short, narrow click, not a burst of hiss');
});

test('the crackle does nothing without Web Audio rather than throwing', () => {
  const c = Y.createCrackle(null);
  assert.equal(c.start(), false);
  assert.equal(c.running, false);
  c.setVolume(0.5); c.stop();
});

test('the video is an HTTPS address', () => {
  assert.match(Y.VIDEO_URL, /^https:\/\//);
});

// A canvas stand-in that paints what the given font would: color pixels, or a gray box.
function fakeDoc(pixel) {
  return { createElement: () => ({ getContext: () => ({ fillText() {}, getImageData: (x, y, w, h) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => pixel[i % 4]) }) }) }) };
}

test('the cards show the log only where the system draws it, and the fire everywhere', () => {
  Y._resetGlyph();
  assert.equal(Y.cardGlyph(fakeDoc([150, 90, 40, 255])), '\u{1F525}\u{1FAB5}', 'a color log is kept');
  Y._resetGlyph();
  assert.equal(Y.cardGlyph(fakeDoc([0, 0, 0, 255])), '\u{1F525}', 'a black box is left out');
  Y._resetGlyph();
  assert.equal(Y.cardGlyph(fakeDoc([0, 0, 0, 0])), '\u{1F525}', 'nothing drawn is left out');
  Y._resetGlyph();
  assert.equal(Y.cardGlyph({ createElement() { throw new Error('no canvas'); } }), '\u{1F525}', 'no canvas is left out');
  Y._resetGlyph();
  assert.equal(Y.cardGlyph(undefined), '\u{1F525}', 'no document at all is left out');
  Y._resetGlyph();
});
