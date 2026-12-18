'use strict';

// A LONG SONG DRIFTS TOWARD THE ROW'S HIDDEN END. The overflow sits where the row's direction
// puts it, but the drift read the song's own direction (dir=auto), so a Hebrew song in the
// English panel, or a Latin one in a right-to-left panel, slid into blank space and never showed
// the hidden part. The real driftSong out of streams.js with layout stubbed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'streams.js'), 'utf8');
const start = source.indexOf('  function driftSong() {');
const CODE = source.slice(start, source.indexOf('\n  }\n', start) + 4);

function travel(rowDir, songDir) {
  let frames = null;
  const textEl = { scrollWidth: 300, animate: (f) => { frames = f; return {}; }, dir: songDir };
  const row = { clientWidth: 200, querySelector: () => textEl, classList: { add() {}, remove() {} }, dir: rowDir };
  const ctx = {
    radioMetaEl: row, radioMode: true, radioNowPlaying: 'song', songDriftAnimation: null, songDriftTimer: null,
    audio: { paused: false }, document: { hidden: false }, songMotionAllowed: () => true, scheduleSongDrift() {},
    getComputedStyle: (el) => ({ direction: el.dir }), Math,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  ctx.driftSong();
  return Number(/translateX\((-?\d+)px\)/.exec(frames[2].transform)[1]);
}

test('in a left-to-right panel the song drifts left, whatever its own direction', () => {
  assert.equal(travel('ltr', 'ltr'), -100);
  assert.equal(travel('ltr', 'rtl'), -100, 'a right-to-left song in the English panel drifted the wrong way');
});

test('in a right-to-left panel the song drifts right, whatever its own direction', () => {
  assert.equal(travel('rtl', 'rtl'), 100);
  assert.equal(travel('rtl', 'ltr'), 100, 'a Latin song in a right-to-left panel drifted the wrong way');
});
