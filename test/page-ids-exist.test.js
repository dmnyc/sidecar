'use strict';

// Every literal $('id') a page script looks up must exist in that page's HTML (or be
// created by the script with that id). A missing id is null at runtime, and the
// approval card is where that hurt: the panel's old scope row read
// $('approval-scope-relax').checked from inputs that had no ids, so the render threw
// partway through and the 30-minute and Always choices silently signed once. Nothing
// else flagged it: the free-identifier test checks names, not elements.
//
// A wiring pin, not behavior: it only proves each lookup has something to find.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PAGES = ['sidepanel', 'prompt', 'compose', 'highlight', 'watch'];
// compose.js also runs in reply-overlay.html, the Reply with Sidecar overlay, which holds the
// overlay's own controls (its Open in a tab button); an id either page provides is found.
const ALSO_LOADED_BY = { compose: ['reply-overlay'] };

for (const page of PAGES) {
  test(`every $('id') in ${page}.js names an element ${page}.html (or the script) provides`, () => {
    const js = fs.readFileSync(path.join(ROOT, page + '.js'), 'utf8');
    const html = [page, ...(ALSO_LOADED_BY[page] || [])].map((p) => fs.readFileSync(path.join(ROOT, p + '.html'), 'utf8')).join('\n');
    const inHtml = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const made = new Set([
      ...[...js.matchAll(/\bid:\s*'([^']+)'/g)].map((m) => m[1]),
      ...[...js.matchAll(/\.id\s*=\s*'([^']+)'/g)].map((m) => m[1]),
    ]);
    const refs = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
    assert.ok(refs.length > 0, `no $('id') lookups found in ${page}.js`);
    const missing = refs.filter((id) => !inHtml.has(id) && !made.has(id));
    assert.deepEqual(missing, [], `${page}.js looks up ids that nothing provides`);
  });
}

test('the graduated row has its ids on both surfaces', () => {
  // The row's buttons are wired by id; a missing one throws partway through the render
  // and the card shows without its offer (or its answer goes nowhere).
  const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
  const popup = fs.readFileSync(path.join(ROOT, 'prompt.html'), 'utf8');
  for (const id of ['graduated', 'graduated-msg', 'graduated-cap', 'graduated-yes', 'graduated-no']) {
    assert.match(panel, new RegExp(`id="approval-${id}"`), `sidepanel.html carries approval-${id}`);
    assert.match(popup, new RegExp(`id="${id}"`), `prompt.html carries ${id}`);
  }
  assert.doesNotMatch(panel, /name="approval-scope"/, 'the scope row is gone from the panel');
  assert.doesNotMatch(popup, /name="scope"/, 'the scope row is gone from the popup');
});
