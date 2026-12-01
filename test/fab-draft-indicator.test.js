'use strict';

// Local drafts indicator on the compose FAB and "Open saved drafts" menu row.
// Counts every non-empty local draft belonging to the active account across both
// encrypted stores (notes, polls, shelved notes, replies, articles, recipes) and
// stays live as drafts are saved, deleted, posted, or switched across accounts.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const panelSrc = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const panelHtml = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

function loadCore() {
  const ctx = withI18n({ window: {}, document: {}, console });
  ctx.window = ctx;
  vm.runInNewContext(coreSrc, ctx, { filename: 'composer-core.js' });
  return ctx.window.SidecarCore;
}

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

test('countLocalDrafts returns 0 for empty stores or missing pubkey', () => {
  const { countLocalDrafts } = loadCore();
  assert.equal(countLocalDrafts(null, null, null), 0);
  assert.equal(countLocalDrafts({}, null, ME), 0);
  assert.equal(countLocalDrafts({ [ME]: { text: '   ', media: [] } }, {}, ME), 0);
});

test('countLocalDrafts counts notes, polls, shelved notes, replies, articles, and recipes for the active account only', () => {
  const { countLocalDrafts } = loadCore();
  const drafts = {
    [ME]: { text: 'Note in progress', media: [], savedAt: 10 },
    [ME + '|p']: { text: '', poll: { options: ['Yes', 'No'] }, savedAt: 20 },
    [ME + '|n:100']: { text: 'Shelved note', media: [], savedAt: 30 },
    [ME + '|r:' + 'c'.repeat(64)]: { text: 'Reply draft', media: [], savedAt: 40 },
    [ME + '|r:' + 'd'.repeat(64)]: { text: '   ', media: [], savedAt: 50 }, // empty slot ignored
    [OTHER]: { text: 'Someone else note', media: [], savedAt: 60 },
    [OTHER + '|p']: { text: '', poll: { options: ['A', 'B'] }, savedAt: 70 },
  };
  const longform = {
    article: { title: 'My essay', body: 'Hello', savedAt: 80 },
    recipe: { title: 'Tacos', ingredients: ['tortillas'], savedAt: 90 },
  };
  assert.equal(countLocalDrafts(drafts, longform, ME), 6);
  assert.equal(countLocalDrafts(drafts, null, ME), 4);
  assert.equal(countLocalDrafts(null, longform, ME), 2);
  assert.equal(countLocalDrafts(drafts, null, OTHER), 2);
});

test('countLocalDrafts counts media-only drafts as local drafts', () => {
  const { countLocalDrafts } = loadCore();
  const drafts = {
    [ME]: { text: '', media: [{ url: 'https://img.example/a.jpg' }], savedAt: 10 },
  };
  assert.equal(countLocalDrafts(drafts, null, ME), 1);
});

test('FAB badge markup, motion rules, and sidepanel live-update wiring are intact', () => {
  assert.match(panelHtml, /id="compose-fab-badge"[^>]*data-open="false"/);
  assert.match(panelHtml, /id="saved-drafts-menu-count"/);
  assert.match(css, /@keyframes t-badge-slide-in/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.t-badge,\s*\.t-badge-dot/);
  assert.match(css, /html\.reduce-balance-motion \.t-badge/);
  assert.match(panelSrc, /refreshFabDrafts\(\);/);
  assert.match(panelSrc, /'sidecar_drafts_enc' in changes \|\| 'sidecar_longform_enc' in changes/);
  assert.match(panelSrc, /clearFabDrafts\(\);/);
});
