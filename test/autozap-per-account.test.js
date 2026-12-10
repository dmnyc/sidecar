'use strict';

// AUTO ZAPS BELONG TO AN ACCOUNT. Wallets are connected per account, so turning Auto Zaps
// on for one must not let every other account's wallet pay without asking, and one
// account's zaps must not use up another's daily allowance. An update from the shared
// setting keeps it on for the account in use, and no other.
//
// The auto-zap block of background.js (limits, daily window, the update, the signing
// check) and tryZapAutopay are lifted out and run in a vm over a fake storage, the same
// pattern as test/autopay-connection.test.js. It starts from the shared setting as an
// older version saved it, so it runs against the code before this change as well.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
const between = (from, to) => {
  const a = source.indexOf(from);
  const b = source.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error('Could not find ' + from);
  return source.slice(a, b);
};
const AUTOZAP = between('const PAY_DAY_MS', '// The page-invoice card asks this');
const AUTOPAY = source.match(/async function tryZapAutopay\(invoiceRaw, host, originWindowId, tabId\) \{[\s\S]*?\n\}\n/)[0];

const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);

function harness({ active, settings, legacyWindow }) {
  const store = { sidecar_settings: settings, sidecar_active_pubkey: active };
  if (legacyWindow) store.sidecar_autozap_window = legacyWindow;
  const paid = [];
  const ctx = vm.createContext({
    Promise, Date, Number, Math, Object, Array, String, JSON, Error,
    chrome: { storage: { local: { remove: (k, cb) => { delete store[k]; cb && cb(); } } } },
    sget: async (k) => { const out = {}; for (const key of [].concat(k)) out[key] = store[key]; return out; },
    sset: async (o) => { Object.assign(store, JSON.parse(JSON.stringify(o))); },
    KS: { isLocked: () => false },
    dlog() {},
    invoiceSats: (inv) => Number(inv.split(':')[1]),
    bolt11HasDescriptionHash: () => true,
    // Each site is bound to the account named in its host.
    resolveSiteAccount: async (host) => (host.startsWith('alice') ? ALICE : BOB),
    getSiteAccount: async (host) => (host.startsWith('alice') ? ALICE : BOB),
    PERMS: { getLevel: async () => 'once' },
    ZAPREQ: { peek: async () => true },
    notifyTabAutopaying() {}, notifyTabPaid() {}, notifyTabPayFailed() {},
    payInvoiceCore: async (inv, host, who) => { paid.push(who); return {}; },
  });
  vm.runInContext(AUTOZAP + AUTOPAY + '\nthis.api = { tryZapAutopay, autoZapMaySign, recordAutoZap, autoZapWindow, autoZapLimits, migrated: typeof autoZapMigrated === "undefined" ? null : autoZapMigrated };', ctx);
  return { api: ctx.api, store, paid };
}

const zapRequest = (sats) => ({ kind: 9734, tags: [['amount', String(sats * 1000)]] });

test('Auto Zaps turned on before the update stay on for the account in use, and only that one', async () => {
  const { api, paid } = harness({
    active: ALICE,
    settings: { autoZap: true, autoZapMaxSats: 100, autoZapDailyMaxSats: 500 },
  });
  await api.migrated;

  assert.equal((await api.tryZapAutopay('lnbc:50', 'alice.example', 1, 1)).handled, true, 'Alice’s zap was not paid on her Auto Zaps');
  assert.equal((await api.tryZapAutopay('lnbc:50', 'bob.example', 1, 1)).handled, false, 'Bob’s wallet paid a zap on Alice’s Auto Zaps');
  assert.deepEqual(paid, [ALICE]);

  assert.equal(await api.autoZapMaySign(zapRequest(50), ALICE), true, 'Alice’s zap request asked');
  assert.equal(await api.autoZapMaySign(zapRequest(50), BOB), false, 'Bob’s zap request signed without asking');
});

test('one account’s zaps do not use up another’s day', async () => {
  const { api } = harness({
    active: ALICE,
    settings: {
      autoZapBy: { [ALICE]: { on: true, perZap: 100, daily: 200 }, [BOB]: { on: true, perZap: 100, daily: 200 } },
    },
  });
  await api.migrated;
  await api.recordAutoZap(ALICE, 100);
  await api.recordAutoZap(ALICE, 100);
  assert.equal(await api.autoZapMaySign(zapRequest(50), ALICE), false, 'Alice went past her day');
  assert.equal(await api.autoZapMaySign(zapRequest(50), BOB), true, 'Alice’s zaps used up Bob’s day');
  assert.equal((await api.autoZapWindow(BOB)).spent, 0);
});

test('the update carries what was spent today to the account in use', async () => {
  const { api, store } = harness({
    active: ALICE,
    settings: { autoZap: true, autoZapMaxSats: 100, autoZapDailyMaxSats: 200 },
    legacyWindow: { spent: 180, resetAt: Date.now() + 60 * 60 * 1000 },
  });
  await api.migrated;
  assert.equal((await api.autoZapWindow(ALICE)).spent, 180);
  assert.equal(await api.autoZapMaySign(zapRequest(50), ALICE), false, 'the update forgot today’s spending');
  assert.equal(store.sidecar_autozap_window, undefined, 'the shared day was left behind');
});

test('with Auto Zaps off before the update, no account has them', async () => {
  const { api, store } = harness({ active: ALICE, settings: { autoZap: false, autoZapMaxSats: 100 } });
  await api.migrated;
  assert.deepEqual(store.sidecar_settings.autoZapBy, {});
  assert.equal((await api.tryZapAutopay('lnbc:50', 'alice.example', 1, 1)).handled, false);
});
