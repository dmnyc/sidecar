'use strict';

// MORE OPTIONS MENU, NIP-36 NSFW, BOXED LONG-FORM TITLE, AND COVER PICKER.
//
// Verifies the shared `•••` More options sheet/popover (NSFW, PoW, Send countdown,
// optional host scheduler hook, removable status chips),
// NIP-36 `['content-warning', '']` tagging on both composers, boxed `.lf-title` styling,
// cover picker replace/drop hooks, and docked counter suppression.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const compose = fs.readFileSync(path.join(ROOT, 'compose.js'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const longform = fs.readFileSync(path.join(ROOT, 'longform.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

test('both composers emit NIP-36 content-warning tag when draft.sensitive is active', () => {
  assert.match(compose, /\.\.\.\(draft\.sensitive \? \[\['content-warning', ''\]\] : \[\]\)/,
    'compose.js must append NIP-36 content-warning tag when draft.sensitive is true');
  assert.match(panel, /if \(draft\.sensitive\) tags\.push\(\['content-warning', ''\]\);/,
    'sidepanel.js must append NIP-36 content-warning tag when draft.sensitive is true');
});

test('both composers persist draft.sensitive across drafts and reset it on clear/publish', () => {
  assert.match(compose, /if \(draft\.sensitive\) all\[dkey\]\.sensitive = true;/,
    'compose.js must persist draft.sensitive in draft slot');
  assert.match(compose, /draft\.sensitive = !!\(saved && saved\.sensitive\);/,
    'compose.js must restore draft.sensitive when loading a draft');
  assert.match(compose, /draft\.sensitive = false;/,
    'compose.js must clear draft.sensitive after publish or clear');

  assert.match(panel, /if \(draft\.sensitive\) all\[key\]\.sensitive = true;/,
    'sidepanel.js must persist draft.sensitive in saved drafts');
  assert.match(panel, /sensitive: !!saved\.sensitive/,
    'sidepanel.js must restore draft.sensitive on resumeFrom');
  assert.match(panel, /let draft = \{ \.\.\.seedFrom\(initialText, opts && opts\.quotePost\), replyTo, poll: null, sensitive: false \};/,
    'sidepanel.js must default draft.sensitive to false');
});

test('buildMoreOptionsMenu is shared by both composers and wired to status chips', () => {
  assert.match(core, /function buildMoreOptionsMenu\(opts\)/);
  assert.match(core, /async function savePostCountdownSetting\(patch\)/);
  assert.match(compose, /moreMenu\.chips\.id = 'compose-opt-chips'/);
  assert.match(compose, /const moreMenu = SC\.buildMoreOptionsMenu\(/);
  assert.match(panel, /const moreMenu = buildMoreOptionsMenu\(/);
  assert.match(core, /role: 'switch'/);
  assert.match(core, /'aria-checked'/);
  assert.match(core, /setAttribute\('aria-haspopup', 'dialog'\)/);
});

test('host-provided scheduler row is optional and disables PoW while a post is scheduled', () => {
  assert.match(core, /const getScheduledAt = \(\) => \(opts\.scheduler && typeof opts\.scheduler\.get === 'function' \? opts\.scheduler\.get\(\) : null\);/);
  assert.match(core, /if \(getScheduledAt\(\)\) return;/, 'PoW toggle must no-op when a schedule is active');
  assert.match(core, /Unavailable while a post is scheduled/);
  assert.match(core, /if \(opts\.scheduler\) \{/, 'Schedule post row must only render when host provides a scheduler');
});

test('long-form cover picker supports Replace button, frosted cover badge, and external drop on filled cover', () => {
  assert.match(longform, /className: 'lf-drop-ico'/);
  assert.match(longform, /className: 'lf-cover-actions'/);
  assert.match(longform, /className: 'lf-cover-btn lf-cover-replace'/);
  assert.match(longform, /replaceCover\(/);
  assert.match(longform, /coverBox\.ondrop = \(e\) => \{[\s\S]*?replaceCover\(e\.dataTransfer\.files\)/);
  assert.match(longform, /Uploading cover photo/);
  assert.match(longform, /Uploading cover image/);
});

test('boxed .lf-title, docked counter hide, More options sheet/popover, and collapsible dev reply-to styles exist', () => {
  const titleRule = css.slice(css.indexOf('.lf-form .lf-title {'), css.indexOf('}', css.indexOf('.lf-form .lf-title {')) + 1);
  assert.match(titleRule, /font-size: 22px;/);
  assert.match(titleRule, /border: 1px solid var\(--border\);/);
  assert.match(titleRule, /border-radius: 10px;/);
  assert.match(css, /@media \(max-width: 520px\) \{[\s\S]*?\.lf-form \.lf-title \{[\s\S]*?font-size: 20px;/);
  assert.match(css, /\.lf-cover-chip \{[\s\S]*?backdrop-filter: blur\(6px\);/);
  assert.match(fs.readFileSync(path.join(ROOT, 'compose.html'), 'utf8'), /id="compose-saved"[^>]*><\/span>\s*<span class="compose-count" id="compose-count"/);
  assert.match(css, /\.compose-more-surface \{[\s\S]*?width: 352px;/);
  assert.match(css, /@media \(max-width: 640px\) \{[\s\S]*?\.compose-more-surface \{[\s\S]*?bottom: 0;/);
  assert.match(css, /\.compose-ios-switch \{[\s\S]*?width: 46px; height: 26px;/);
  assert.match(compose, /className: 'compose-dev-reply-details'/);
});
