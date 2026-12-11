'use strict';

// A misconfigured Lightning service or wallet can dump a daemon crash, CLI usage screen,
// gRPC trace, or raw store ID into its error string. Short human refusals ("Amount too low",
// "Insufficient balance") stay intact; technical dumps fall back to Sidecar's own plain,
// translated sentences so the user sees what happened without reading server stderr.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { englishI18n } = require('./helpers/i18n');

const ROOT = path.join(__dirname, '..');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const background = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const nwc = fs.readFileSync(path.join(ROOT, 'nwc-client.js'), 'utf8');
const clinkSrc = fs.readFileSync(path.join(ROOT, 'clink.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

function lift(src, decl) {
  const at = src.indexOf(decl);
  assert.ok(at !== -1, decl + ' is gone');
  let depth = 0;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced ' + decl);
}

const HUGE_WAVED_ERROR =
  'Lightning node could not generate invoice: waved for store ' +
  '85Dpto1mzir2GXJWBPbW4xsQsvJirPpjfz7T3nSDKv67 ' +
  'exited during startup with code 1:\n\nError: invalid config: running on mainnet requires ' +
  '--allow-mainnet flag or allow-mainnet=true in config | Usage: | waved [flags] | Flags: | ' +
  '--allow-insecure-mainnet permit rpc.notls '.repeat(25);

const TECHNICAL_SAMPLES = [
  HUGE_WAVED_ERROR,
  'waved for store 85Dpto1mzir2GXJWBPbW4xsQsvJirPpjfz7T3nSDKv67 exited with code 1',
  'rpc error: code = Unavailable desc = connection refused',
  'Error: ECONNREFUSED 127.0.0.1:10009',
  '<html><body>502 Bad Gateway</body></html>',
  'Failed: upstream: backend: timeout',
  'TypeError: Cannot read properties of undefined (reading \'pr\')',
  'A very long error message from a server that goes on and on without saying anything useful to the person trying to send a small zap right now in Sidecar',
];

const HUMAN_SAMPLES = [
  'Invoice amount too low',
  'Amount must be between 1 and 100000 sats',
  'Comment is too long',
  'User not found',
  'Payment failed: no route found',
  'Invoice expired at 12:30:00',
];

test('lnurlInvoiceBody drops technical server dumps and keeps short human refusals', async () => {
  let payload = {};
  const warned = [];
  const ctx = vm.createContext({
    LNURL_TIMEOUT_MS: 15000,
    AbortSignal: { timeout: () => undefined },
    t: (s) => s,
    console: { warn: (...args) => warned.push(args.join(' ')) },
    fetch: async () => ({ json: async () => payload }),
  });
  vm.runInContext(lift(panel, 'async function lnurlInvoiceBody(') + '\nthis.f = lnurlInvoiceBody;', ctx);
  const cb = new URL('https://wallet.example/lnurlp/callback');

  for (const sample of TECHNICAL_SAMPLES) {
    payload = { status: 'ERROR', reason: sample };
    const res = await ctx.f(cb);
    assert.equal(res.reason, '', 'technical error should fall back to translated copy: ' + sample);
  }
  assert.equal(warned.length, TECHNICAL_SAMPLES.length, 'raw server reasons are still logged to console.warn');

  for (const sample of HUMAN_SAMPLES) {
    payload = { status: 'ERROR', reason: sample };
    const res = await ctx.f(cb);
    assert.equal(res.reason, sample, 'human refusal should pass through: ' + sample);
  }

  payload = { status: 'ERROR', reason: '   \n\t  ' };
  assert.equal((await ctx.f(cb)).reason, '');

  payload = { status: 'ERROR', reason: { nested: true } };
  assert.equal((await ctx.f(cb)).reason, '');
});

test('NWC asSentence replaces technical wallet dumps with a plain sentence and keeps normal errors', () => {
  const ctx = vm.createContext({ String, RegExp });
  vm.runInContext(lift(nwc, 'function asSentence(') + '\nthis.f = asSentence;', ctx);

  for (const sample of TECHNICAL_SAMPLES) {
    assert.equal(ctx.f(sample), 'The wallet could not complete the request.', sample);
  }

  assert.equal(ctx.f('insufficient balance'), 'Insufficient balance.');
  assert.equal(ctx.f('already paid.'), 'Already paid.');
  assert.equal(ctx.f('The transaction requested was not found.'), 'The transaction requested was not found.');

  assert.equal(
    ctx.f('Received payment failed event: RecipientRejected.'),
    'The recipient rejected this payment — the invoice may have already been paid or canceled.'
  );
  assert.equal(
    ctx.f('FAILURE_REASON_INCORRECT_PAYMENT_DETAILS'),
    'The recipient rejected this payment — the invoice may have already been paid or canceled.'
  );
  assert.equal(ctx.f('Received payment failed event: RouteNotFound.'), 'No payment route found to this recipient.');
  assert.equal(ctx.f('Received payment failed event: RetriesExhausted.'), 'Payment failed after trying available routes.');
  assert.equal(ctx.f('Received payment failed event: PaymentExpired.'), 'Payment timed out before reaching the recipient.');
  assert.equal(ctx.f('FAILURE_REASON_INSUFFICIENT_BALANCE'), 'Insufficient balance.');
  assert.equal(ctx.f('Received payment failed event: SendingFailed.'), 'The wallet could not complete the payment.');
});

test('CLINK offer refusal falls back to plain wording on technical dumps and keeps short human reasons', async () => {
  const ctx = {
    window: {}, console, TextDecoder, TextEncoder, setTimeout, clearTimeout,
    Date, Promise, JSON, Math, Array, Uint8Array, Error, String,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(clinkSrc, ctx);

  const offer = {
    pubkey: 'ee'.repeat(32),
    relay: 'wss://relay.example.com',
    offerId: 'tip',
    pricingType: 'spontaneous',
  };
  let nextErr = '';
  let deliver;
  ctx.window.SidecarCLINK.install({
    mePubkey: async () => '11'.repeat(32),
    encrypt: async (_pk, s) => s,
    decrypt: async (_pk, s) => s,
    sign: async (ev) => ({ ...ev, id: 'aa'.repeat(32), pubkey: '11'.repeat(32), sig: 'bb'.repeat(64) }),
    subscribe: (_relay, _filter, onEvent) => { deliver = onEvent; return { close() {} }; },
    publish: async () => {
      deliver({ pubkey: offer.pubkey, content: JSON.stringify({ code: 1, error: nextErr }) });
    },
  });

  nextErr = HUGE_WAVED_ERROR;
  await assert.rejects(
    () => ctx.window.SidecarCLINK.requestInvoice(offer, { amountSats: 21 }),
    (err) => err.message === 'The offer refused the request',
  );

  nextErr = 'Amount must be at least 100 sats';
  await assert.rejects(
    () => ctx.window.SidecarCLINK.requestInvoice(offer, { amountSats: 21 }),
    (err) => err.message === 'Amount must be at least 100 sats',
  );
});

test('notifyPaymentFailure falls back to Payment failed for technical dumps without mutating the Error', async () => {
  const I18N = englishI18n();
  await I18N.ready;
  const messages = [];
  const payment = background.slice(
    background.indexOf('async function notifyPaymentSent('),
    background.indexOf('// Tell a tab a page invoice was paid'),
  );
  const ctx = vm.createContext({ self: { SidecarI18n: I18N }, notify: (m) => messages.push(m) });
  vm.runInContext(payment, ctx);

  const err = new Error(HUGE_WAVED_ERROR);
  await ctx.notifyPaymentFailure(err);
  assert.equal(err.message, HUGE_WAVED_ERROR, 'underlying Error.message stays untouched');
  assert.deepEqual(messages, ['Payment failed']);

  await ctx.notifyPaymentFailure(new Error('Insufficient balance'));
  assert.deepEqual(messages, ['Payment failed', 'Payment failed: Insufficient balance']);
});

test('inline .error and failed payment bar sub-line wrap unbroken tokens', () => {
  const strip = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const errRule = strip.match(/^\.error\s*\{[^}]*\}/m);
  assert.ok(errRule, '.error rule is gone');
  assert.match(errRule[0], /overflow-wrap:\s*anywhere/);

  const failedBar = strip.match(/\.payment-status\.is-failed \.payment-status-sub\s*\{[^}]*\}/);
  assert.ok(failedBar, '.payment-status.is-failed .payment-status-sub rule is gone');
  assert.match(failedBar[0], /overflow-wrap:\s*anywhere/);
});
