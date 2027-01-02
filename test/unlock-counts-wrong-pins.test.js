'use strict';
// Twenty-one wrong PINs erase everything, so nothing but a wrong PIN may count as one. Runs the
// SIDECAR_UNLOCK handler, lifted from background.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
const at = src.indexOf("case 'SIDECAR_UNLOCK': {");
const body = src.slice(at, src.indexOf("case 'SIDECAR_LOCK':", at));

async function unlock(message, fails = 0) {
  const saved = [];
  let wiped = false;
  const ctx = {
    MAX_UNLOCK_FAILS: 21, AWAY_SINCE_KEY: 'a', UPDATED_UNLOCK_KEY: 'u', message: { type: 'SIDECAR_UNLOCK', pin: '1' },
    loadUnlockGuard: async () => ({ fails, lastAt: 0 }), saveUnlockGuard: async (g) => { saved.push(g.fails); }, clearUnlockGuard: async () => {},
    unlockDelayMs: () => 0, lockKeystore: async () => {}, forgetRecentPeople: async () => {}, bumpAutoLock() {}, Date, Promise,
    KS: { unlock: async () => { throw new Error(message); } },
    chrome: { storage: { session: { remove: async () => {} }, local: { remove: async () => {}, clear: (cb) => { wiped = true; cb(); } } } },
  };
  vm.createContext(ctx);
  const result = await vm.runInContext('(async () => { let result; switch (message.type) { ' + body + ' } return result; })()', ctx);
  return { result, saved, wiped };
}

test('a wrong PIN counts, and the last one erases', async () => {
  let r = await unlock('Incorrect PIN');
  assert.equal(r.result.status, 'bad');
  assert.deepEqual(r.saved, [1]);
  r = await unlock('Incorrect PIN', 20);
  assert.equal(r.result.status, 'wiped');
  assert.equal(r.wiped, true);
});

test('AN ACCOUNT THAT CANNOT BE READ IS NOT A WRONG PIN, AND NEVER ERASES ANYTHING', async () => {
  for (const said of ['The operation failed for an operation-specific reason', '', 'QuotaExceededError', 'Keystore not initialized']) {
    const r = await unlock(said, 20);
    assert.equal(r.result.status, 'error', said);
    assert.equal(r.result.error, said);
    assert.deepEqual(r.saved, []);
    assert.equal(r.wiped, false);
  }
});
