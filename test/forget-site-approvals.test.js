'use strict';

// "Forget site" is meant to be "start over, ask me again". It cleared the saved tier, the
// binding and the history, but not the short windows a site had earned: the 60-second app-data
// approve window and decrypt-burst window held in the worker's memory, and a timed Auto-sign
// window. One more sign inside a window went through with no card and quietly bound the
// forgotten site again. These run the real handlers and the real window helpers.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

function lift(decl) {
  const at = src.indexOf(decl);
  assert.ok(at !== -1, decl + ' is gone');
  let depth = 0;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced ' + decl);
}
function caseBody(name) {
  const m = src.match(new RegExp("case '" + name + "':([\\s\\S]*?)\\n\\s*break;"));
  assert.ok(m, name + ' case is gone');
  return m[1];
}

// The real window helpers over real Maps.
function windows() {
  const ctx = vm.createContext({ contentGrants: new Map(), decryptGrants: new Map(), pubkeyGrants: new Map(), COALESCE_WINDOW_MS: 60000, DECRYPT_WINDOW_MS: 60000, PUBKEY_WINDOW_MS: 20000, Date });
  vm.runInContext([
    lift('function grantKey('), lift('function hasContentGrant('), lift('function grantContent('),
    lift('function decryptGrantKey('), lift('function hasDecryptGrant('), lift('function grantDecrypt('),
    lift('function pubkeyGrantKey('), lift('function hasPubkeyGrant('), lift('function grantPubkey('),
    lift('function forgetStandingApprovals('),
    'this.api = { hasContentGrant, grantContent, hasDecryptGrant, grantDecrypt, hasPubkeyGrant, grantPubkey, forgetStandingApprovals };',
  ].join('\n'), ctx);
  return ctx;
}

test('forgetStandingApprovals ends that host\'s windows and leaves other hosts alone', () => {
  const ctx = windows();
  const { api } = ctx;
  api.grantContent('a.example', 'pk1', 30078); api.grantContent('a.example', 'pk2', 30078);
  api.grantDecrypt('a.example', 'pk1');
  api.grantPubkey('a.example', 'pk1'); api.grantPubkey('b.example', 'pk1');
  api.grantContent('b.example', 'pk1', 30078); api.grantDecrypt('b.example', 'pk1');
  assert.equal(api.hasContentGrant('a.example', 'pk1', 30078), true);
  api.forgetStandingApprovals('a.example');
  assert.equal(api.hasContentGrant('a.example', 'pk1', 30078), false, 'the app-data window outlived the forget');
  assert.equal(api.hasContentGrant('a.example', 'pk2', 30078), false, 'for every account that host had');
  assert.equal(api.hasDecryptGrant('a.example', 'pk1'), false, 'the decrypt window outlived the forget');
  assert.equal(api.hasPubkeyGrant('a.example', 'pk1'), false, 'the login-burst window outlived the forget');
  assert.equal(api.hasContentGrant('b.example', 'pk1', 30078), true, 'another site lost its window');
  assert.equal(api.hasPubkeyGrant('b.example', 'pk1'), true);
  assert.equal(api.hasDecryptGrant('b.example', 'pk1'), true);
});

test('the Forget site handler ends the windows and revokes the timed Auto-sign window', async () => {
  const ctx = windows();
  const revoked = [];
  const countsCleared = [];
  const invoicesCleared = [];
  const releasesForgotten = [];
  const body = caseBody('SIDECAR_REMOVE_HOST');
  const accountsRevoked = [];
  const handler = new Function('PERMS', 'KS', 'revokeSiteForAccount', 'clearSiteAccount', 'clearAuthorizedForHost', 'clearAlwaysActiveHost', 'clearInvoicesDisabled',
    'forgetStandingApprovals', 'clearApproveCountsForHost', 'forgetSecretReleases', 'RELAX', 'syncRelaxBadge', 'message',
    'return (async () => { let result; ' + body + '\n return result; })()');
  ctx.api.grantContent('a.example', 'pk1', 30078);
  const noop = async () => {};
  await handler(
    { getAll: async () => ({}) }, { getActivePubkey: async () => 'pk1', getState: async () => ({ accounts: [{ pubkey: 'pk1' }, { pubkey: 'pk2' }] }) },
    async (h, pk) => accountsRevoked.push([h, pk]),
    noop, noop, noop, async (h) => invoicesCleared.push(h), ctx.api.forgetStandingApprovals, async (h) => countsCleared.push(h),
    async (h, pk) => releasesForgotten.push([h, pk]),
    { revokeForHost: async (h) => revoked.push(h) }, () => {}, { host: 'a.example' });
  assert.equal(ctx.api.hasContentGrant('a.example', 'pk1', 30078), false, 'a sign right after Forget must ask again');
  assert.deepEqual(accountsRevoked, [['a.example', 'pk1'], ['a.example', 'pk2']], 'an account kept what it had allowed the site');
  assert.deepEqual(revoked, ['a.example'], 'a timed Auto-sign window outlived the forget');
  assert.deepEqual(countsCleared, ['a.example'], 'the approval tally outlived the forget');
  assert.deepEqual(invoicesCleared, ['a.example'], 'the invoices-disabled flag outlived the forget');
  assert.deepEqual(releasesForgotten, [['a.example', undefined]], 'the secrets it may read back outlived the forget, for some account');
});

test('the Forget all sites handler clears every window and the Auto-sign windows', async () => {
  const ctx = windows();
  let relaxAll = 0;
  let countsCleared = 0;
  let wrote = null;
  let activity = null;
  const body = caseBody('SIDECAR_FORGET_ALL_SITES');
  // KINDS is a stand-in the handler only touches once the standing per-kind grants (#482) exist.
  const handler = new Function('PERMS', 'KINDS', 'BUDGETS', 'ssetSession', 'WEBLN_READ_GRANT_KEY', 'sset', 'contentGrants', 'decryptGrants', 'pubkeyGrants', 'clearAllApproveCounts', 'RELAX', 'syncRelaxBadge',
    'SITE_ACCTS_KEY', 'SITE_AUTHZ_KEY', 'SITE_ALWAYS_ACTIVE_KEY', 'SITE_INVOICES_DISABLED_KEY', 'SECRET_RELEASE_KEY', 'changeActivity',
    'return (async () => { let result; ' + body + '\n return result; })()');
  ctx.api.grantContent('a.example', 'pk1', 30078); ctx.api.grantDecrypt('b.example', 'pk1');
  ctx.api.grantPubkey('c.example', 'pk1');
  const noop = async () => {};
  let budgetsCleared = 0; let session = null;
  await handler({ clearAll: noop }, { clearAll: noop }, { clearAll: async () => { budgetsCleared++; } }, async (o) => { session = o; }, 'reads', async (o) => { wrote = o; }, ctx.contentGrants, ctx.decryptGrants, ctx.pubkeyGrants,
    async () => { countsCleared++; }, { revokeAll: async () => { relaxAll++; } }, () => {}, 'a', 'b', 'c', 'inv', 'rel', async (fn) => { activity = fn([{ host: 'a.example' }]); });
  assert.equal(ctx.api.hasContentGrant('a.example', 'pk1', 30078), false);
  assert.equal(ctx.api.hasDecryptGrant('b.example', 'pk1'), false);
  assert.equal(ctx.api.hasPubkeyGrant('c.example', 'pk1'), false, 'the login-burst window survived Forget all sites');
  assert.equal(budgetsCleared, 1, 'the budgets survived Forget all sites');
  assert.deepEqual(session, { reads: {} }, 'wallet reading survived Forget all sites');
  assert.equal(relaxAll, 1, 'the timed Auto-sign windows survived Forget all sites');
  assert.equal(countsCleared, 1, 'the approval tallies survived Forget all sites');
  assert.deepEqual(wrote && wrote.inv, {}, 'the invoices-disabled map survived Forget all sites');
  assert.deepEqual(wrote && wrote.rel, {}, 'the secrets sites may read back survived Forget all sites');
  assert.equal(activity && activity.length, 0, 'Activity survived Forget all sites');
});

// The real helpers, against a stand-in for session storage: a forgotten host loses every
// account's tally for every kind, and no other host loses anything.
test('forgetting a site clears its approval tally for every account and kind, and only its own', async () => {
  const sessionStore = {};
  const chrome = { storage: { session: {
    get: (k, cb) => cb({ [k]: sessionStore[k] }),
    set: (o, cb) => { Object.assign(sessionStore, o); cb && cb(); },
  } } };
  const ctx = vm.createContext({ chrome });
  vm.runInContext([
    "const APPROVE_COUNT_KEY = 'sidecar_approve_counts';",
    lift('function sgetSession'), lift('function ssetSession'),
    lift('async function approveCountMap'),
    lift('async function clearApproveCountsForHost'), lift('async function clearAllApproveCounts'),
  ].join('\n'), ctx);
  const seed = { 'a.example|pk1|7': 3, 'a.example|pk2|1': 2, 'a.example|pk1': 4, 'b.example|pk1|7': 3 };
  sessionStore.sidecar_approve_counts = { ...seed };
  await vm.runInContext("clearApproveCountsForHost('a.example')", ctx);
  const tally = () => JSON.parse(JSON.stringify(sessionStore.sidecar_approve_counts)); // out of the vm realm
  assert.deepEqual(tally(), { 'b.example|pk1|7': 3 },
    'Forget site left a tally behind, or took another site’s');
  sessionStore.sidecar_approve_counts = { ...seed };
  await vm.runInContext('clearAllApproveCounts()', ctx);
  assert.deepEqual(tally(), {}, 'Forget all sites left a tally behind');
});
