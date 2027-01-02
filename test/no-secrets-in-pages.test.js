'use strict';

// Every page that runs a script calling SidecarSecretGuard loads it first, or that script stops
// at its first lines and the page with it. The reply overlay shares compose.js with the
// full-size composer and has a page of its own.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('each page loads the detector and the guard before the scripts that use it', () => {
  let pages = 0;
  for (const page of fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'))) {
    const scripts = [...read(page).matchAll(/<script src="([^"?]+)/g)].map((m) => m[1]);
    const user = scripts.findIndex((f) => f !== 'secret-guard.js' && fs.existsSync(path.join(ROOT, f)) && /SidecarSecretGuard\.watch\(/.test(read(f)));
    if (user < 0) continue;
    pages++;
    const order = ['i18n.js', 'sealed-summary.js', 'secret-guard.js'].map((f) => scripts.indexOf(f));
    assert.ok(order.every((n, i) => n >= 0 && n < user && (!i || n > order[i - 1])), page + ' loads ' + scripts[user] + ' without the guard');
    assert.match(read(page), /id="toasts"/, page + ' has nowhere to say why');
  }
  assert.equal(pages, 6);
});
