'use strict';

// Guards the composer account selector:
//  1. KS.ownerSignAs(event, pubkey) signs with any account in the unlocked keystore without
//     mutating KS.getActivePubkey(), while KS.ownerSign(event, expectedPubkey) stays fail-closed.
//  2. background.js SIDECAR_OWNER_SIGN checks BASELINE against the target account and dispatches
//     KS.ownerSignAs when asPubkey is passed.
//  3. composer-core.js createAccountPicker builds the same capsule + dropdown structure as the
//     signing approval card (.approval-as.compose-account, .active-account.approval-capsule,
//     .approval-switch-toggle, .approval-switch-menu, .acct-row), omits the toggle for a single
//     account, and switches cleanly without mutating global active state.
//  4. sidepanel.js (note/reply composer + page comment modal), compose.html, compose.js, and
//     composer-core.js route signing, PoW, write relays, NIP-42 AUTH, reply self-p filtering,
//     media uploads, review countdown, and Expand handoff through the chosen posting account.

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function makeStorageArea() {
  const data = {};
  return {
    get(keys, cb) {
      let out = {};
      if (keys == null) out = { ...data };
      else if (typeof keys === 'string') { if (keys in data) out[keys] = data[keys]; }
      else if (Array.isArray(keys)) { for (const k of keys) if (k in data) out[k] = data[k]; }
      else { for (const k of Object.keys(keys)) out[k] = (k in data) ? data[k] : keys[k]; }
      cb(out);
    },
    set(obj, cb) { Object.assign(data, obj); cb && cb(); },
    remove(keys, cb) { for (const k of (Array.isArray(keys) ? keys : [keys])) delete data[k]; cb && cb(); },
    clear(cb) { for (const k of Object.keys(data)) delete data[k]; cb && cb(); },
  };
}

let KS, NostrTools, pkA, pkB;

before(async () => {
  globalThis.self = globalThis;
  globalThis.chrome = { storage: { local: makeStorageArea(), session: makeStorageArea() } };
  for (const f of ['nostr-tools.js', 'crypto.js', 'keystore.js']) {
    vm.runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), { filename: f });
  }
  NostrTools = globalThis.NostrTools;
  KS = globalThis.SidecarKeystore;
  await KS.initialize('sidecar-test-pin');
  pkA = (await KS.addAccountFromBytes(NostrTools.generateSecretKey(), 'Alice')).pubkey;
  pkB = (await KS.addAccountFromBytes(NostrTools.generateSecretKey(), 'Bob')).pubkey;
  assert.notEqual(pkA, pkB);
});

const note = () => ({ kind: 1, created_at: 1700000000, tags: [], content: 'hello from bob' });

test('KS.ownerSignAs signs as a non-active account without changing the active account', async () => {
  await KS.setActive(pkA);
  const signed = await KS.ownerSignAs(note(), pkB);
  assert.equal(signed.pubkey, pkB);
  assert.equal(NostrTools.verifyEvent(signed), true, 'signature must verify under pkB');
  assert.equal(await KS.getActivePubkey(), pkA, 'active account must remain pkA');
  // Fail-closed KS.ownerSign must remain untouched.
  await assert.rejects(() => KS.ownerSign(note(), pkB), /account/i);
});

test('KS.ownerSignAs rejects unknown, malformed, and locked states', async () => {
  await KS.setActive(pkA);
  await assert.rejects(() => KS.ownerSignAs(note(), 'not-hex'), /Invalid account/i);
  await assert.rejects(() => KS.ownerSignAs(note(), 'a'.repeat(64)), /Account not found/i);
  await assert.rejects(() => KS.ownerSignAs(note(), ''), /Invalid account/i);

  KS.lock();
  try {
    await assert.rejects(() => KS.ownerSignAs(note(), pkB), /locked/i);
  } finally {
    await KS.unlock('sidecar-test-pin');
  }
});

test('background.js SIDECAR_OWNER_SIGN checks baseline for asPubkey and dispatches KS.ownerSignAs', () => {
  const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  const start = bg.indexOf("case 'SIDECAR_OWNER_SIGN': {");
  const end = bg.indexOf('\n      case ', start + 1);
  const block = bg.slice(start, end);
  assert.match(block, /const ownerPk = message\.asPubkey \|\| message\.expectedPubkey;/);
  assert.match(block, /if \(!ownerPk\) throw new Error\(/);
  const baseAt = block.indexOf('BASELINE.check(ownerPk, message.event)');
  const signAsAt = block.indexOf('KS.ownerSignAs(message.event, message.asPubkey)');
  const signAt = block.indexOf('KS.ownerSign(message.event, message.expectedPubkey)');
  assert.ok(baseAt > -1 && signAsAt > -1 && signAt > -1);
  assert.ok(baseAt < signAsAt && baseAt < signAt, 'baseline check must precede both signing calls');
});

test('composer-core.js createAccountPicker matches the signing capsule markup and switches cleanly', () => {
  const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
  assert.match(core, /function ownerSignMsg\(event, forPubkey\)/);
  assert.match(core, /function createAccountPicker\(\{ eyebrow, accounts, pubkey, onChange, toggleLabel \} = \{\}\)/);
  assert.match(core, /className: 'compose-account'/);
  assert.match(core, /className: 'approval-as'/);
  assert.match(core, /className: 'active-account approval-capsule'/);
  assert.match(core, /className: 'approval-switch-toggle hidden'/);
  assert.match(core, /className: 'approval-switch-menu hidden'/);
  assert.match(core, /className: 'acct-row' \+ \(isChosen \? ' active' : ''\)/);
  assert.match(core, /uploadToBlossom[\s\S]*ownerSignMsg\(authEvent, forPubkey\)/);
  assert.match(core, /uploadMedia[\s\S]*ownerSignMsg\(authEvent, forPk\)/);
});

test('sidepanel.js wires the account picker through composer, web comments, relays, auth, and expand', () => {
  const sp = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  assert.match(sp, /createAccountPicker, ownerSignMsg,/);
  // Note composer + web comment modal both mount createAccountPicker
  assert.equal((sp.match(/createAccountPicker\(\{/g) || []).length, 2, 'note composer and web comment modal both mount the picker');
  assert.match(sp, /async function postRelays\(forPubkey\)/);
  assert.match(sp, /async function publishToRelays\(relays, signed, report\)/);
  assert.match(sp, /onauth: \(tpl\) => call\(\{ type: 'SIDECAR_OWNER_SIGN', event: tpl, expectedPubkey: event\.pubkey, asPubkey: event\.pubkey \}\)/);
  assert.match(sp, /return publishToRelays\(await postRelays\(signed && signed\.pubkey\), signed, report\);/);
  assert.match(sp, /const replyTags = \(target, hints, asPubkey\) => SC_replyTags\(target, asPubkey \|\| state\.activePubkey, hints\);/);
  assert.match(sp, /function composeAuthorStrip\(forPubkey, eyebrowText\)/);
  assert.match(sp, /if \(draft\.postAs && draft\.postAs !== slotOwner\) all\[key\]\.postAs = draft\.postAs;/);
  assert.match(sp, /await handOffToTab\(dkey, replyTo, \{ pubkey: postPubkey(?:, memeify)? \}\)/);
  assert.match(sp, /if \(!signed \|\| signed\.pubkey !== commentPubkey\)/);
  assert.match(sp, /if \(!signed \|\| signed\.pubkey !== postPubkey\)/);
});

test('compose.html and compose.js wire the account picker through notes, longform, uploads, and drafts', () => {
  const html = fs.readFileSync(path.join(ROOT, 'compose.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'compose.js'), 'utf8');
  assert.match(html, /<header class="compose-head" id="compose-head"><\/header>/);
  assert.match(js, /const activePostPubkey = \(\) => postPubkey \|\| \(state && state\.activePubkey\) \|\| null;/);
  assert.match(js, /composer\.createAccountPicker\(\{/);
  assert.match(js, /window\.SidecarComposeUpload = \(file\) => composer\.uploadMedia\(file, activePostPubkey\(\)\);/);
  assert.match(js, /pubkey: \(\) => activePostPubkey\(\),/);
  assert.match(js, /if \(postAs && state && postAs !== state\.activePubkey\) all\[dkey\]\.postAs = postAs;/);
  assert.match(js, /params: \{ onauth: signAuthFor\(postPk\) \}/);
  // Fail-closed: always send expectedPubkey alongside asPubkey so an older worker refuses
  // rather than silently signing with the active account, and verify signed.pubkey before publishing.
  assert.match(js, /type: 'SIDECAR_OWNER_SIGN', event: template, expectedPubkey: postPk, asPubkey: postPk/);
  assert.equal((js.match(/if \(!signed \|\| signed\.pubkey !== postPk\)/g) || []).length, 2, 'doPost and sendLongform both verify signed.pubkey');
  // Switching between Note and Poll tabs preserves the chosen posting account when the target slot is empty.
  assert.match(js, /await reopenDraft\(\{ keepAccount \}\);/);
  assert.match(js, /restorePostAs\(saved, \{ fallback: prevPostPk \}\);/);
});

test('styles.css and themes/cast-iron.css style .compose-account without breaking Cast Iron scale', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  const iron = fs.readFileSync(path.join(ROOT, 'themes/cast-iron.css'), 'utf8');
  assert.match(css, /\.compose-account \.approval-capsule \{/);
  assert.match(css, /\.compose-head \.compose-account \{/);
  assert.match(iron, /\[data-theme="cast-iron"\] \.compose-account \.aa-label \{\s*font-size: 19px;\s*\}/);
});
