'use strict';

// One function names a site, everywhere. Plain http is a site of its own, since anyone on the
// network can answer for it, and a page on this computer is the exception.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const self = {};
vm.runInContext(read('private-host.js'), vm.createContext({ self, URL }));
const { siteKey } = self.SidecarPrivateHost;

test('https keeps its host, plain http is named apart, and this computer is not', () => {
  assert.equal(siteKey('https://a.example/x?y#z'), 'a.example');
  assert.equal(siteKey('https://a.example:8443/'), 'a.example:8443');
  assert.equal(siteKey('http://a.example/'), 'http://a.example');
  assert.equal(siteKey('http://192.168.1.5:3000/'), 'http://192.168.1.5:3000');
  for (const h of ['localhost:3000', '127.0.0.1:8080', '[::1]:3000', 'app.localhost']) assert.equal(siteKey('http://' + h + '/'), h);
  for (const h of ['localhost.evil.example', 'notlocalhost', '127.0.0.1.evil.example']) assert.equal(siteKey('http://' + h + '/'), 'http://' + h);
});

test('what is not a web page has no name', () => {
  for (const u of ['', undefined, null, 'about:blank', 'about:srcdoc', 'data:text/html,x', 'file:///x', 'blob:https://a.example/1', 'chrome-extension://abc/x.html', 'nonsense']) {
    assert.equal(siteKey(u), '', String(u));
  }
});

test('no message handler works a site out for itself', () => {
  // The names have to agree: a handler reading the bare host would give plain http the https site's standing.
  assert.doesNotMatch(read('background.js'), /new URL\(\(sender && sender\.url\) \|\| ''\)\.host/);
});
