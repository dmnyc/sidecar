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

const sharedCss = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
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

test('Both receipt and banner "Your note is live." headlines use --font-display across all themes', () => {
  const sharedReceipt = sharedCss.match(/\.compose-done-title \{([^}]+)\}/);
  assert.ok(sharedReceipt, 'expected shared .compose-done-title rule');
  assert.match(sharedReceipt[1], /font-family:\s*var\(--font-display\);/);
  assert.match(sharedReceipt[1], /--display-scale/);

  const sharedBanner = sharedCss.match(/\.post-banner-msg \{([^}]+)\}/);
  assert.ok(sharedBanner, 'expected shared .post-banner-msg rule');
  assert.match(sharedBanner[1], /font-family:\s*var\(--font-display\);/);
  assert.match(sharedBanner[1], /18px \* var\(--display-scale, 1\)/);

  const receipt = css.match(/\[data-theme="ben-day"\] \.compose-done-title \{([^}]+)\}/);
  assert.ok(receipt, 'expected Ben Day .compose-done-title rule');
  assert.match(receipt[1], /font-weight:\s*400;/);

  const bannerMsg = css.match(/\[data-theme="ben-day"\] \.post-banner-msg \{([^}]+)\}/);
  assert.ok(bannerMsg, 'expected Ben Day .post-banner-msg rule');
  assert.match(bannerMsg[1], /font-weight:\s*400;/);
  assert.doesNotMatch(bannerMsg[1], /font-size:/);

  const castIronCss = fs.readFileSync(path.join(__dirname, '..', 'themes', 'cast-iron.css'), 'utf8');
  const ironBanner = castIronCss.match(/\[data-theme="cast-iron"\] \.post-banner-msg \{([^}]+)\}/);
  assert.ok(ironBanner, 'expected Cast Iron .post-banner-msg size bump');
  assert.match(ironBanner[1], /font-size:\s*22px;/);
  const ironReceipt = castIronCss.match(/\[data-theme="cast-iron"\] \.compose-done-title \{([^}]+)\}/);
  assert.ok(ironReceipt, 'expected Cast Iron .compose-done-title size bump');
  assert.match(ironReceipt[1], /font-size:\s*24px;/);
});

test('Ben Day styles .post-banner as an inked muted-yellow caption box with red primary + white secondary buttons', () => {
  const banner = css.match(/\[data-theme="ben-day"\] \.post-banner \{([^}]+)\}/);
  assert.ok(banner, 'expected .post-banner rule');
  assert.match(banner[1], /background:\s*#FFF4C2;/i);
  assert.doesNotMatch(banner[1], /#FFD400/i);

  const actionBtn = css.match(/\[data-theme="ben-day"\] \.post-banner-actions \.post-banner-link \{([^}]+)\}/);
  assert.ok(actionBtn, 'expected .post-banner-actions .post-banner-link rule');
  assert.match(actionBtn[1], /box-shadow:\s*inset 0 0 0 2px #111111;/);
  assert.match(actionBtn[1], /font-family:\s*var\(--font-display\);/);

  const primaryAction = css.match(/\[data-theme="ben-day"\] \.post-banner-actions a\.post-banner-link \{([^}]+)\}/);
  assert.ok(primaryAction, 'expected red primary rule for Open in <client>');
  assert.match(primaryAction[1], /background:\s*#C8102E;/i);
});
