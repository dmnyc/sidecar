'use strict';

// THE HARNESS HANDS BACK A PAGE THAT HAS LOADED. A new tab starts blank and is then sent to its
// address, and a script run in between landed in the blank page: under the full suite's load a test
// failed now and then with "Execution context was destroyed". A server that answers slowly makes that
// gap long enough to hit every time.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

test('openPage waits for the page to load before the first script runs', opts, async (t) => {
  const server = await new Promise((r) => {
    const s = http.createServer((q, res) => setTimeout(() => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>slow</title><p id="here">loaded'); }, 1500));
    s.listen(0, '127.0.0.1', () => r(s));
  });
  let x;
  try { x = await startExtension(); } catch (e) { server.close(); if (e.skip) return t.skip(e.message); throw e; }
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const page = await x.openPage(url);
    assert.deepEqual(await page.evaluate(`[location.href, document.readyState, document.getElementById('here') && document.getElementById('here').textContent]`), [url, 'complete', 'loaded']);
  } finally { x.close(); server.close(); }
});
