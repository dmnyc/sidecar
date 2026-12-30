'use strict';

// BOLT11 invoice amount verification before NWC payment:
// A compromised LNURL endpoint or CLINK responder could return an invoice for more
// sats than requested (or an amountless invoice). sidepanel.js must decode the
// returned BOLT11 amount and refuse to pay unless it matches the exact requested msats.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');

function lift(src, decl) {
  const at = src.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = src.indexOf('{', src.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}

function loadInvoiceHelpers() {
  const ctx = {
    t: (s) => s,
    // As i18n.js does in English: the plural form by count, the count grouped.
    tn: (one, other, n) => (n === 1 ? one : other).replace('{{count}}', Number(n).toLocaleString('en-US')),
    tSec: (s, vars) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : '')),
    fmtSats: (n) => Number(n).toLocaleString('en-US'),
  };
  vm.createContext(ctx);
  vm.runInContext([
    'const BOLT11_MSAT = { m: 1e8, u: 1e5, n: 1e2, p: 1e-1 };',
    lift(panel, 'function msatsFromBolt11('),
    lift(panel, 'function zapAmountText('),
    lift(panel, 'function verifyInvoiceAmountMsat('),
    'this.api = { msatsFromBolt11, verifyInvoiceAmountMsat };',
  ].join('\n'), ctx);
  return ctx.api;
}

test('msatsFromBolt11 parses all BOLT11 multipliers, prefixes, and amountless invoices accurately', () => {
  const { msatsFromBolt11 } = loadInvoiceHelpers();
  assert.equal(msatsFromBolt11('lnbc210n1mock'), 21000);            // 21 sats
  assert.equal(msatsFromBolt11('LNBC210N1MOCK'), 21000);            // uppercase
  assert.equal(msatsFromBolt11('lightning:lnbc210n1mock'), 21000);  // URI prefix
  assert.equal(msatsFromBolt11('  lightning:lnbc10u1mock '), 1000000); // 1,000 sats
  assert.equal(msatsFromBolt11('lnbc1m1mock'), 100000000);          // 100,000 sats
  assert.equal(msatsFromBolt11('lnbc11mock'), 100000000000);        // 1 BTC (whole BTC, separator is last '1')
  assert.equal(msatsFromBolt11('lnbc210000p1mock'), 21000);         // 21 sats in pico-BTC
  assert.equal(msatsFromBolt11('lnbc30p1mock'), 3);                 // 3 msats (no float drift)
  assert.equal(msatsFromBolt11('lnbc1mock'), 0);                    // amountless
  assert.equal(msatsFromBolt11(''), 0);
  assert.equal(msatsFromBolt11('not-an-invoice'), 0);
});

test('verifyInvoiceAmountMsat accepts exact matches and rejects inflated, deflated, or amountless invoices', () => {
  const { verifyInvoiceAmountMsat } = loadInvoiceHelpers();

  // Exact match passes silently.
  assert.doesNotThrow(() => verifyInvoiceAmountMsat('lnbc210n1mock', 21000));
  assert.doesNotThrow(() => verifyInvoiceAmountMsat('lightning:lnbc210000p1mock', 21000));
  assert.doesNotThrow(() => verifyInvoiceAmountMsat('lnbc10u1mock', 1000000));

  // Inflated invoice (e.g. asked for 21 sats, malicious server returned 21,000 sats).
  assert.throws(
    () => verifyInvoiceAmountMsat('lnbc210u1mock', 21000),
    /21,000 sats.*21 sats.*not paid/
  );

  // Deflated invoice (asked for 100 sats, server returned 10 sats).
  assert.throws(
    () => verifyInvoiceAmountMsat('lnbc100n1mock', 100000),
    /10 sats.*100 sats.*not paid/
  );

  // Amountless invoice returned when an explicit amount was requested.
  assert.throws(
    () => verifyInvoiceAmountMsat('lnbc1mock', 21000),
    /no amount.*not paid/
  );

  // Garbage / non-BOLT11 string.
  assert.throws(
    () => verifyInvoiceAmountMsat('garbage', 21000),
    /no amount.*not paid/
  );
});

test('zapInvoice, lnAddressToInvoice, and CLINK payment all verify invoice amount before paying', () => {
  const zapFn = lift(panel, 'async function zapInvoice(');
  assert.match(zapFn, /verifyInvoiceAmountMsat\(body\.pr, msats\);/);

  const lnFn = lift(panel, 'async function lnAddressToInvoice(');
  assert.match(lnFn, /verifyInvoiceAmountMsat\(res\.pr, msats\);/);

  const clinkAt = panel.indexOf('const { bolt11 } = await clink.requestInvoice(');
  assert.ok(clinkAt > -1, 'CLINK requestInvoice call site not found');
  const clinkBlock = panel.slice(clinkAt, panel.indexOf('await payInvoiceSurely(client, bolt11);', clinkAt) + 40);
  const checkAt = clinkBlock.indexOf('verifyInvoiceAmountMsat(bolt11, paying * 1000)');
  const payAt = clinkBlock.indexOf('payInvoiceSurely(client, bolt11)');
  assert.ok(checkAt > -1 && payAt > checkAt, 'CLINK invoice amount must be verified before client.payInvoice');
});
