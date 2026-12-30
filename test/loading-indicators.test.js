'use strict';

// One way to say "working", across the whole panel.
//
// The panel had grown three answers to the same question: a circular spinner, a shimmering
// line of text, and in one place the word "Loading" with nothing moving at all. Worse, the
// spinner itself existed three times over, at 0.7s, 0.8s and 0.9s, for the same 14px circle.
// A loading indicator is a promise that the app is working; three dialects of it read as
// three different apps.
//
// The rule is by SHAPE, not by surface:
//   a control you clicked        the control's own icon spins in place
//   a region with room for a line  the shared spinner row (waitingRow)
//   a value waiting in place       a pulsing bar, because a spinner does not fit beside a number
//   a page of blocks               the same pulse, in the blocks' shapes (the Profile skeleton)

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
// waiting.css is the pulse itself, loaded by styles.css and shared with Coaster.
const css = ['waiting.css', 'styles.css'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
const bare = panel.replace(/^\s*\/\/.*$/gm, '');
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '');

test('ONE ROTATION KEYFRAME, NOT THREE', () => {
  const spins = [...cssCode.matchAll(/@keyframes ([\w-]*spin[\w-]*)/g)].map((m) => m[1]);
  assert.deepEqual(spins, ['spin'], 'every spinner turns the same way: found ' + spins.join(', '));
  // The three it replaced, by name, so none of them creeps back.
  for (const dead of ['recv-spin', 'ac-spin', 'profile-refresh-spin']) {
    assert.doesNotMatch(cssCode, new RegExp('animation:[^;]*' + dead), dead + ' is back');
  }
  // And at one duration. Three speeds nobody chose is the thing this fixes.
  const durs = new Set([...cssCode.matchAll(/animation: spin ([\d.]+m?s)/g)].map((m) => m[1]));
  assert.equal(durs.size, 1, 'one duration, found: ' + [...durs].join(', '));
});

test('the two spinner classes share one rule', () => {
  // They were byte-identical apart from the animation name. The class names stay because
  // themes/werkstatte.css squares them by name.
  assert.match(cssCode, /\.recv-spinner,\s*\n\.ac-spinner \{/, 'they must be one rule');
  const werk = fs.readFileSync(path.join(ROOT, 'themes/werkstatte.css'), 'utf8');
  assert.match(werk, /\.ac-spinner/, 'the theme still targets it by name');
  assert.match(werk, /\.recv-spinner/);
});

test('a region that waits uses the shared row, wherever it is', () => {
  assert.match(bare, /function waitingRow\(label\)/);
  const fn = bare.slice(bare.indexOf('function waitingRow('));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  assert.match(body, /className: 'recv-waiting'/);
  assert.match(body, /className: 'recv-spinner'/);

  // Surfaces that had diverged, now on the same row. Bookmarks is the one they match.
  // ("Checking your relays…" was the NIP-78 restore's spinner; that surface is now
  // the Lazarus screen, whose scanning row composes its label per kind.)
  for (const label of ['Looking for your polls…', 'Counting votes…', 'Fetching the poll…',
                       'Waiting for payment…', 'Loading price history…']) {
    // Translated or not yet: the label may be wrapped in t() / tSec().
    const lit = "'" + label + "'";
    assert.ok([lit, 't(' + lit + ')', 'tSec(' + lit + ')'].some((a) => bare.includes('waitingRow(' + a + ')')), label + ' is not on the shared row');
  }
  assert.match(bare, /waitingRow\(label\)/, 'and the bookmarks/notifications block builds it too');
});

test('nothing builds that row by hand any more', () => {
  // Four copies of the same three lines is four places for it to drift.
  const inline = (bare.match(/className: 'recv-waiting'/g) || []).length;
  assert.equal(inline, 1, 'the row is built in exactly one place, found ' + inline);
});

test('the pulsing bar is for values waiting in place, and nothing else', () => {
  // A count inside a row has no room for a spinner beside it, which is the whole reason
  // this idiom survives. Every other use moved to the row.
  // Whole lines, not just arguments: some call sites build the element inline, so the name
  // that says what it is lives to the left of the call.
  const calls = bare.split('\n')
    .filter((l) => /setWaiting\(/.test(l) && !/function setWaiting\(/.test(l))
    .map((l) => l.trim());
  assert.ok(calls.length >= 1, 'the in-place idiom is gone entirely');
  // Everything left is a number sitting in a line of prose: a poll's vote count, and the
  // following and muted counts on the profile. None of them has room for a spinner beside
  // it, which is the whole reason this idiom survives.
  for (const c of calls) {
    assert.match(c, /poll-row-count|cell|followNum|muteNum|numEl|h\('strong'\)|waitBar|amt/,
      'setWaiting outside an in-place value: ' + c.slice(0, 60));
  }

  // And every one of them has a landing that turns it off, or a settled number pulses for
  // ever. Counted rather than named, so a new counter cannot be added without one.
  const armed = calls.filter((c) => /, true\)?$/.test(c.trim()));
  const settled = calls.filter((c) => /, false\)?$/.test(c.trim()));
  assert.ok(settled.length >= armed.length,
    'more placeholders than landings: ' + armed.length + ' armed, ' + settled.length + ' settled');
});

test('no surface claims to be loading without showing it', () => {
  // The wallet price chart said "Loading" and showed nothing moving, so a slow fetch was
  // indistinguishable from a dead one.
  assert.doesNotMatch(bare, /className: 'wallet-chart-loading', textContent: 'Loading…'/,
    'a bare word is not an indicator');
  assert.match(bare, /wallet-chart-loading' \}, \[waitingRow\(/);
});

test('EVERYTHING ON ITS WAY LOOKS THE SAME: ONE INK, ONE PULSE, NO THEME WITH ITS OWN', () => {
  // The Profile skeleton swept, the counts shimmered and the Overview pulsed.
  const shared = cssCode.match(/\.sk::before, \.wait-bar::before \{([^}]*)\}/g);
  assert.equal(shared.length, 2, 'the look, and the same shapes standing still with reduced motion');
  assert.match(shared[0], /background: color-mix\(in srgb, var\(--muted\)/);
  assert.match(shared[0], /animation: balance-pulse/);
  assert.match(shared[1], /animation: none; opacity: 0\.7/);
  assert.equal(cssCode.match(/@keyframes balance-pulse/g).length, 1, 'a second pulse');
  assert.match(css, /@import url\(waiting\.css\)/);
  assert.doesNotMatch(cssCode, /shimmer/, 'the sweep is back');
  for (const theme of fs.readdirSync(path.join(ROOT, 'themes')).filter((n) => n.endsWith('.css'))) {
    const own = fs.readFileSync(path.join(ROOT, 'themes', theme), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(own, /\.sk \{|\.wait-bar/, theme + ' draws its own');
  }
  // `.profile-stat strong` is (0,1,1), and would paint the "…" over its bar.
  assert.match(cssCode, /\.wait-bar\.wait-bar \{[^}]*color: transparent/);
});

test('A RANGE SWITCH KEEPS THE CHART ON SCREEN WHILE THE NEW ONE LOADS', () => {
  // It used to swap the whole chart (about 170px) for the loading row (about half that)
  // and back, so the wallet card shrank and regrew on every switch, and a theme drawing
  // art to the card's size (Ben Day's splash) visibly jumped. The chart that is showing
  // is dimmed instead, and the loading row is only for a first showing.
  const fn = bare.slice(bare.indexOf('async function paintChart('));
  const body = fn.slice(0, fn.indexOf('\n    }\n'));
  const keep = body.indexOf("chartSlot.querySelector('.wallet-chart')");
  const clear = body.indexOf("chartSlot.innerHTML = ''");
  assert.ok(keep !== -1, 'paintChart no longer looks for the chart already showing');
  assert.ok(keep < clear, 'the slot is cleared before checking for a chart to keep');
  assert.match(body, /shown\.classList\.add\('is-loading'\)/);
  assert.match(cssCode, /\.wallet-chart\.is-loading \.wallet-chart-plot/);
  // And the new pick is marked straight away, since the old chart is still on screen.
  assert.match(bare, /\.forEach\(\(x\) => x\.classList\.toggle\('active', x === b\)\)/);
});
