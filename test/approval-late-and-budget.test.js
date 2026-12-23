'use strict';

// A yes that comes too late is not a yes, and a budget taken away stays away. These run the
// real settlePrompt, the real payment entry check and the real budget store.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const bg = read('background.js');
function lift(decl) {
  const at = bg.indexOf(decl);
  assert.ok(at !== -1, decl + ' is gone');
  let depth = 0;
  for (let i = bg.indexOf(') {', at) + 2; i < bg.length; i++) {
    if (bg[i] === '{') depth++;
    else if (bg[i] === '}' && --depth === 0) return bg.slice(at, i + 1);
  }
  throw new Error('unbalanced ' + decl);
}

function settling(deadline) {
  const said = [];
  const ctx = vm.createContext({
    Date, Error, Object, Set, String, Array, setTimeout() {}, dlog() {}, qPersist() {}, broadcastQueue() {}, stopKeepaliveIfIdle() {}, driveDisplay() {},
    DECRYPT_METHODS: new Set(), queue: [{ id: 'r', method: 'sendPayment', host: 'a.example', deadline, data: {} }],
    callbacks: new Map([['r', { settled: false, resolve: (d) => said.push(d) }]]),
  });
  vm.runInContext(lift('function expireEntry(') + '\n' + lift('function settlePrompt('), ctx);
  return { ctx, said };
}

test('every way of saying yes after the deadline settles as a timeout', () => {
  for (const action of ['once', 'trust', 'relax', 'budget']) {
    const { ctx, said } = settling(Date.now() - 1);
    ctx.settlePrompt('r', action, { budgetSats: 1000 });
    assert.equal(said.length, 1);
    assert.equal(said[0].action, 'reject', action + ' went through after the page was told it timed out');
    assert.equal(said[0].reason, 'timeout');
    assert.equal(ctx.queue.length, 0);
  }
});

test('in time it is a yes, and a late no is still a no', () => {
  const ok = settling(Date.now() + 5000);
  ok.ctx.settlePrompt('r', 'once');
  assert.equal(ok.said[0].action, 'once');
  const no = settling(Date.now() - 1);
  no.ctx.settlePrompt('r', 'reject');
  assert.equal(no.said[0].action, 'reject');
  assert.equal(no.said[0].reason, undefined);
});

test('a payment counts from when the page asked, not from when its turn came', async () => {
  let now = 1000;
  const locked = [];
  const ctx = vm.createContext({
    Error, Date: { now: () => now }, withPayInFlight: (f) => f(),
    withPayLock: async (pk, f) => { now += 176000; return f(); }, // another card held the lock
    payInvoiceLocked: async (...a) => { ctx.assertStillWaiting(a[7]); locked.push('paid'); },
    payKeysendLocked: async (...a) => { ctx.assertStillWaiting(a[5]); locked.push('paid'); },
  });
  vm.runInContext('const REQUEST_TTL = 175000;\n' + ['function rejectionError(', 'function assertStillWaiting(', 'function payInvoiceCore(', 'function payKeysendCore('].map(lift).join('\n'), ctx);
  await assert.rejects(() => ctx.payInvoiceCore('ln', 'a.example', 'pk'), /timed out/);
  await assert.rejects(() => ctx.payKeysendCore({}, 'a.example', 'pk'), /timed out/);
  assert.deepEqual(locked, []);
  for (const decl of ['async function payInvoiceLocked(', 'async function payKeysendLocked(']) {
    assert.match(lift(decl), /^[^\n]*askedAt\) \{\n  assertStillWaiting\(askedAt\);/, decl + ' must check before any budget is spent');
  }
});

function budgets() {
  const store = {};
  const later = (f) => setTimeout(f, 1);
  const self = {};
  const ctx = vm.createContext({
    self, setTimeout, Date, Promise, Number, Object, Math,
    chrome: { storage: { local: {
      get: (k, cb) => { const v = JSON.parse(JSON.stringify(store)); later(() => cb(v)); },
      set: (o, cb) => { const v = JSON.parse(JSON.stringify(o)); later(() => { Object.assign(store, v); cb && cb(); }); },
    } } },
  });
  vm.runInContext(read('wallet-budgets.js'), ctx);
  return { B: self.SidecarBudgets, ctx };
}

test('a debit already under way cannot bring back a budget being taken away', async () => {
  for (const take of [(B) => B.revoke('pk', 'a.example'), (B) => B.clearAccount('pk'), (B) => B.clearAll()]) {
    const { B } = budgets();
    await B.setBudget('pk', 'a.example', { budgetSats: 1000, perPaymentSats: 0 });
    await Promise.all([B.consume('pk', 'a.example', 10), take(B)]);
    assert.equal(await B.covers('pk', 'a.example', 1), false, 'the budget came back');
  }
});

test('once, budgets of sites already forgotten are cleared, and no other', async () => {
  const { B } = budgets();
  for (const host of ['forgotten', 'bound', 'signedin', 'tiered']) await B.setBudget('pk', host, { budgetSats: 1000, perPaymentSats: 0 });
  const flags = {};
  const ctx = vm.createContext({
    Object, BUDGETS: B, BUDGET_SWEEP_KEY: 'swept', sget: async () => flags, sset: async (o) => Object.assign(flags, o),
    getAllSiteAccounts: async () => ({ bound: 'pk' }), getAllAuthorized: async () => ({ signedin: ['pk'], forgotten: [] }),
    KS: { getState: async () => ({ accounts: [{ pubkey: 'pk' }] }) }, PERMS: { getAll: async () => ({ tiered: 'trusted' }) },
  });
  vm.runInContext(lift('async function clearForgottenBudgets('), ctx);
  await ctx.clearForgottenBudgets();
  assert.deepEqual(Object.keys(await B.getAll('pk')).sort(), ['bound', 'signedin', 'tiered']);
  await B.setBudget('pk', 'forgotten', { budgetSats: 1000, perPaymentSats: 0 });
  await ctx.clearForgottenBudgets();
  assert.equal(await B.covers('pk', 'forgotten', 1), true, 'it ran a second time');
});
