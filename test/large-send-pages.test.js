'use strict';

// A PAGE'S LARGE PAYMENT IS NEVER MADE WITHOUT TWO PRESSES.
//
// The panel's own sends ask twice at 10,000 sats or more (largeSendGate, see
// send-invoice.test.js). A page's payment goes through an approval card instead, unless a
// budget for that site covers it, in which case it went through with no card at all,
// whatever the amount. Now no budget covers a single payment that large, and the card
// then asks the same way the panel does: "Confirm amount above" first, the payment second.
//
// The card exists twice, prompt.js and the panel's inline approval card, and both are
// held here.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withI18n } = require('./helpers/i18n.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const bg = read('background.js');
const prompt = read('prompt.js');
const panel = read('sidepanel.js');

function lift(src, decl) {
  const at = src.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = src.indexOf(') {', at) + 2;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(at, j + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

test('ONE LINE, IN ALL THREE PLACES THAT DRAW IT', () => {
  const values = [bg, prompt, panel].map((src) => Number((src.match(/const LARGE_SEND_SATS = (\d+);/) || [])[1]));
  assert.deepEqual(values, [5000, 5000, 5000]);
});

test('NO BUDGET COVERS A LARGE PAYMENT, ON EITHER PAYMENT PATH', () => {
  // The invoice path: resolves the user's configured cutoff and refuses a budget bypass at or above it.
  const inv = lift(bg, 'async function payInvoiceLocked(');
  assert.match(inv, /const largeSendSats = largeSendLimit\(settings\);/);
  assert.match(inv, /const budgetOk = unlocked && sats < largeSendSats && \(await BUDGETS\.covers\(pubkey, host, sats\)\);/);
  assert.match(inv, /largeSendSats,/);
  // The keysend path: resolves the cutoff too, so nothing is reserved against a budget at or above it.
  const ks = lift(bg, 'async function payKeysendLocked(');
  assert.match(ks, /const largeSendSats = largeSendLimit\(settings\);/);
  assert.match(ks, /let reserved = !KS\.isLocked\(\) && ks\.sats < largeSendSats && \(await BUDGETS\.reserve\(pubkey, host, ks\.sats\)\);/);
  assert.match(ks, /largeSendSats,/);
});

test('background largeSendLimit defaults to 5000 and clamps user values', () => {
  // eslint-disable-next-line no-new-func
  const largeSendLimit = new Function(`
    const LARGE_SEND_SATS = 5000;
    const KEYSEND_MAX_SATS = 99999999;
    ${lift(bg, 'function largeSendLimit(')}
    return largeSendLimit;`)();
  assert.equal(largeSendLimit({}), 5000);
  assert.equal(largeSendLimit(null), 5000);
  assert.equal(largeSendLimit({ largeSendSats: 0 }), 5000);
  assert.equal(largeSendLimit({ largeSendSats: -10 }), 5000);
  assert.equal(largeSendLimit({ largeSendSats: 'abc' }), 5000);
  assert.equal(largeSendLimit({ largeSendSats: 1000 }), 1000);
  assert.equal(largeSendLimit({ largeSendSats: 25000.9 }), 25000);
  assert.equal(largeSendLimit({ largeSendSats: 999999999 }), 99999999);
});

test('auto-zap cannot reach the default line on its own', () => {
  const cap = Number(bg.match(/const AUTOZAP_ABS_MAX = (\d+);/)[1]);
  assert.ok(cap < 5000, 'a per-zap cap of ' + cap + ' would let an auto-zap pay a large amount with no card');
});

// ---- prompt.js -----------------------------------------------------------------------

function promptPaint(amountSats, armed, customLimit) {
  const allow = { textContent: '', cls: new Set(['primary']) };
  allow.classList = { toggle: (c, on) => (on ? allow.cls.add(c) : allow.cls.delete(c)) };
  const data = customLimit === undefined ? { amountSats } : { amountSats, largeSendSats: customLimit };
  // eslint-disable-next-line no-new-func
  const paintPay = new Function('els', 'data', 'fmtSats', 'isPayment', 'largeArmed', 'tSec', `
    const LARGE_SEND_SATS = 5000;
    const largeSendLimit = () => (data && Number.isFinite(data.largeSendSats) && data.largeSendSats >= 1 ? data.largeSendSats : LARGE_SEND_SATS);
    const isLargePayment = () => isPayment && data.amountSats != null && data.amountSats >= largeSendLimit();
    ${lift(prompt, 'function paintPay(')}
    return paintPay;`)({ allow }, data, (n) => String(n), true, armed, withI18n({}).tSec);
  paintPay();
  return allow;
}

test('THE PAGE CARD (prompt.js) OPENS ON "CONFIRM AMOUNT ABOVE" FOR A LARGE PAYMENT', () => {
  const a = promptPaint(25000, false);
  assert.equal(a.textContent, 'Confirm amount above');
  assert.ok(a.cls.has('secondary') && !a.cls.has('primary'));
  const b = promptPaint(25000, true);
  assert.equal(b.textContent, 'Pay 25000 sats', 'and becomes the payment once pressed');
  assert.ok(b.cls.has('primary') && !b.cls.has('secondary'));
  assert.equal(promptPaint(5000, false).textContent, 'Confirm amount above', 'at 5,000 sats the default gate engages');
  assert.equal(promptPaint(4999, false).textContent, 'Pay 4999 sats', 'a small one is just the payment');
  assert.equal(promptPaint(null, false).textContent, 'Pay', 'an amountless one has nothing to size');
  // User-configured thresholds override the 5,000 sat default in either direction.
  assert.equal(promptPaint(1000, false, 1000).textContent, 'Confirm amount above', 'lower custom cutoff engages at 1,000');
  assert.equal(promptPaint(999, false, 1000).textContent, 'Pay 999 sats', 'under lower custom cutoff pays directly');
  assert.equal(promptPaint(8000, false, 10000).textContent, 'Pay 8000 sats', 'higher custom cutoff allows 8,000 directly');
  assert.equal(promptPaint(10000, false, 10000).textContent, 'Confirm amount above', 'higher custom cutoff engages at 10,000');
});

test('prompt.js: the first press only confirms, before any PIN is asked for', () => {
  const decide = lift(prompt, 'async function decide(');
  const gate = decide.indexOf('isLargePayment() && !largeArmed');
  const unlock = decide.indexOf('data.needUnlock');
  assert.ok(gate !== -1 && unlock !== -1 && gate < unlock, 'the gate comes before the unlock');
  assert.match(decide, /largeArmed = true;[\s\S]{0,200}paintPay\(\);\s*settle\(\);\s*return;/);
});

// ---- the panel's approval card --------------------------------------------------------

test('THE PANEL\'S APPROVAL CARD ASKS THE SAME WAY, ARMED PER APPROVAL', () => {
  const decide = lift(panel, 'async function decideApproval(');
  const gate = decide.indexOf('isLargeApproval(data)');
  const unlock = decide.indexOf('data.needUnlock');
  assert.ok(gate !== -1 && gate < unlock, 'the gate comes before the unlock');
  // Keyed to this approval's id, so a confirmation cannot carry over to the next card.
  assert.match(decide, /approvalLargeArmed\.id === id/);
  assert.match(decide, /approvalLargeArmed = \{\s*id,/);
  const paint = lift(panel, 'function paintApprovalPay(');
  assert.match(paint, /'Confirm amount above'/);
  assert.match(paint, /classList\.toggle\('secondary', ask\)/);
});

test('every card starts from the primary style, whatever the last one left', () => {
  // One Allow button serves every card; a large payment leaves it in "Confirm" style.
  const at = panel.indexOf("paintApprovalPay(pendingApproval && pendingApproval.id, data);");
  const before = panel.slice(at - 400, at);
  assert.match(before, /allow\.classList\.add\('primary'\);\s*allow\.classList\.remove\('secondary'\);/);
});

test('sidepanel clampLargeSendSats and largeSendGate honor the user setting', () => {
  // eslint-disable-next-line no-new-func
  const env = new Function(`
    const LARGE_SEND_SATS = 5000;
    const LARGE_SEND_WINDOW_MS = 15000;
    const LARGE_SEND_SOONEST_MS = 0;
    const MAX_PAY_SATS = 99999999;
    const overPayLimitText = () => 'over';
    let largeSendSats = null;
    ${lift(panel, 'function largeSendGate(')}
    ${lift(panel, 'function clampLargeSendSats(')}
    ${lift(panel, 'function resolveLargeSendSats(')}
    return {
      clampLargeSendSats,
      resolveLargeSendSats,
      largeSendGate,
      setLimit: (v) => { largeSendSats = v; },
    };`)();

  assert.equal(env.clampLargeSendSats(''), 5000);
  assert.equal(env.clampLargeSendSats('0'), 5000);
  assert.equal(env.clampLargeSendSats('-250'), 5000);
  assert.equal(env.clampLargeSendSats('abc'), 5000);
  assert.equal(env.clampLargeSendSats('10,000'), 10000);
  assert.equal(env.clampLargeSendSats('1 500'), 1500);
  assert.equal(env.clampLargeSendSats('999999999'), 99999999);
  assert.equal(env.resolveLargeSendSats({}), 5000);
  assert.equal(env.resolveLargeSendSats({ largeSendSats: 2500 }), 2500);

  let amount = 3000;
  const btn = {
    disabled: false,
    textContent: '',
    cls: new Set(['primary']),
    setAttribute() {},
  };
  btn.classList = { toggle: (c, on) => (on ? btn.cls.add(c) : btn.cls.delete(c)) };
  const gate = env.largeSendGate(btn, {
    sats: () => amount,
    label: (n) => 'Pay ' + n,
    confirmLabel: 'Confirm',
  });

  // Default 5,000: 3,000 pays in one click.
  gate.paint();
  assert.equal(btn.textContent, 'Pay 3000');
  assert.equal(gate.pass(3000), true);

  // Lower user threshold to 2,000: 3,000 now requires a confirm press.
  env.setLimit(2000);
  gate.paint();
  assert.equal(btn.textContent, 'Confirm');
  assert.equal(gate.pass(3000), false);
  assert.equal(btn.textContent, 'Pay 3000');
  assert.equal(gate.pass(3000), true);

  // Raise user threshold to 20,000: 12,000 pays in one click.
  env.setLimit(20000);
  amount = 12000;
  gate.paint();
  assert.equal(btn.textContent, 'Pay 12000');
  assert.equal(gate.pass(12000), true);
});
