'use strict';

// How deletions are counted (signing-policy.js): what one request names, and the hourly limit.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({});
ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'signing-policy.js'), 'utf8'), ctx);
const P = ctx.SidecarSigningPolicy;
const HOUR = 60 * 60 * 1000;

test('each thing named counts once, and only on a kind 5', () => {
  assert.equal(P.deletionCount({ kind: 5, tags: [['e', 'x'], ['e', 'x'], ['a', '30023:p:d'], ['k', '1'], 'junk', ['e']] }), 2);
  assert.equal(P.deletionCount({ kind: 1, tags: [['e', 'x']] }), 0);
  assert.equal(P.deletionCount({ kind: 5 }), 0);
});

test('the limit holds across requests, and passes with the hour', () => {
  let log = [];
  for (let i = 0; i < 10; i++) {
    const r = P.chargeDeletions(log, 1, 1000 + i);
    assert.equal(r.ask, false, 'number ' + (i + 1));
    log = r.log;
  }
  assert.equal(P.chargeDeletions(log, 1, 2000).ask, true);
  assert.equal(P.chargeDeletions(log, 0, 2000).ask, false, 'a deletion naming nothing');
  assert.equal(P.chargeDeletions(log, 1, 1010 + HOUR).ask, false);
  assert.equal(P.chargeDeletions([], 10, 1).ask, false);
  assert.equal(P.chargeDeletions([], 11, 1).ask, true);
});

test('what must always ask does, whatever else would let it through', () => {
  const everything = { alwaysAsk: true, status: 'allow', hostAuthorized: true, coalesced: true, relaxActive: true, kindGrantHas: true };
  assert.equal(P.evaluateAutoAllow(everything).needApproval, true);
  assert.equal(P.evaluateAutoAllow({ ...everything, alwaysAsk: false }).needApproval, false);
});
