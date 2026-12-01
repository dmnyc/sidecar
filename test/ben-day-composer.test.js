'use strict';

// Guard Ben Day's composer & confirmation polish:
// - .mini / .mini.ghost use the same 2px inset keyline (no 4px double stroke from border + shadow)
// - Cancel in .compose-countdown stays a plain text link, not a bordered box
// - "Your note is live." headlines use Ben Day's display face (Bangers) in both places
// - .post-banner is a clean inked white panel with inked action buttons, not a solid yellow box

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'themes', 'ben-day.css'), 'utf8');

test('Ben Day .mini and .mini.ghost use border: none + 2px inset shadow so strokes never double to 4px', () => {
  const m = css.match(/\[data-theme="ben-day"\] \.mini,\s*\[data-theme="ben-day"\] \.mini\.ghost \{([^}]+)\}/);
  assert.ok(m, 'expected combined .mini / .mini.ghost rule');
  assert.match(m[1], /border:\s*none;/);
  assert.match(m[1], /box-shadow:\s*inset 0 0 0 2px #111111;/);
});

test('Ben Day keeps .compose-countdown Cancel as a plain text link without a border box', () => {
  const m = css.match(/\[data-theme="ben-day"\] \.compose-countdown \.actions \.ghost \{([^}]+)\}/);
  assert.ok(m, 'expected .compose-countdown .actions .ghost rule');
  assert.match(m[1], /background:\s*none;/);
  assert.match(m[1], /box-shadow:\s*none;/);
  assert.match(m[1], /font-family:\s*var\(--font-ui\);/);
});

test('Ben Day sets both receipt and banner "Your note is live." headlines in --font-display', () => {
  const receipt = css.match(/\[data-theme="ben-day"\] \.compose-done-title \{([^}]+)\}/);
  assert.ok(receipt, 'expected .compose-done-title rule');
  assert.match(receipt[1], /font-family:\s*var\(--font-display\);/);

  const bannerMsg = css.match(/\[data-theme="ben-day"\] \.post-banner-msg \{([^}]+)\}/);
  assert.ok(bannerMsg, 'expected .post-banner-msg rule');
  assert.match(bannerMsg[1], /font-family:\s*var\(--font-display\);/);
});

test('Ben Day styles .post-banner as an inked white comic panel with red primary + white secondary buttons', () => {
  const banner = css.match(/\[data-theme="ben-day"\] \.post-banner \{([^}]+)\}/);
  assert.ok(banner, 'expected .post-banner rule');
  assert.match(banner[1], /background:\s*#FFFFFF;/i);
  assert.doesNotMatch(banner[1], /#FFD400/i);

  const actionBtn = css.match(/\[data-theme="ben-day"\] \.post-banner-actions \.post-banner-link \{([^}]+)\}/);
  assert.ok(actionBtn, 'expected .post-banner-actions .post-banner-link rule');
  assert.match(actionBtn[1], /box-shadow:\s*inset 0 0 0 2px #111111;/);
  assert.match(actionBtn[1], /font-family:\s*var\(--font-display\);/);

  const primaryAction = css.match(/\[data-theme="ben-day"\] \.post-banner-actions a\.post-banner-link \{([^}]+)\}/);
  assert.ok(primaryAction, 'expected red primary rule for Open in <client>');
  assert.match(primaryAction[1], /background:\s*#C8102E;/i);
});
