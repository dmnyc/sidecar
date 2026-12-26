// payInvoiceSurely, the panel's one way to pay, and the wait between a large send's two
// presses, both run as written in sidepanel.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const panel = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
const between = (a, b) => {
  const i = panel.indexOf(a), j = panel.indexOf(b, i);
  assert.ok(i > -1 && j > i, 'could not find ' + a);
  return panel.slice(i, j);
};

// A clock that jumps to the next timer, so 12 seconds take none.
function harness({ pay, lookup, cached = true }) {
  let now = 0;
  const timers = [];
  const calls = { pay: 0, lookup: [], made: [], closed: 0 };
  const nwc = {
    payInvoice: async () => { calls.pay++; return pay(); },
    lookupInvoice: (a) => { calls.lookup.push({ at: now, arg: a, on: 'first' }); return lookup(now); },
    close() { throw new Error('the shared connection was closed'); },
  };
  const ctx = {
    t: (s) => s, tSec: (s) => s,
    nwc: cached ? nwc : null, nwcConn: cached ? 'nostr+walletconnect://x' : null,
    setTimeout: (f, ms, v) => { timers.push({ at: now + ms, f, v }); },
    window: { SidecarNWC: { makeClient: (c) => {
      calls.made.push(c);
      return { lookupInvoice: (a) => { calls.lookup.push({ at: now, arg: a, on: 'fresh' }); return lookup(now); }, close() { calls.closed++; } };
    } } },
  };
  vm.createContext(ctx);
  vm.runInContext(between('  const PAY_CHECK_FOR_MS', '  let walletRenderSeq') + '\nthis.pay = payInvoiceSurely; this.line = payFailureLine;', ctx);
  const run = async (...args) => {
    let done = false;
    const p = ctx.pay(nwc, ...args).then((v) => ({ v }), (e) => ({ e })).then((r) => { done = true; return r; });
    for (let i = 0; i < 50 && !done; i++) {
      await new Promise((r) => setImmediate(r));
      if (done || !timers.length) continue;
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      now = next.at;
      next.f(next.v);
    }
    assert.ok(done, 'never finished');
    return p;
  };
  return { run, calls, line: ctx.line, now: () => now };
}
const fail = (props) => () => { throw Object.assign(new Error('no'), props); };
const never = () => new Promise(() => {});

test('a paid invoice and a refusal are believed at once', async () => {
  let x = harness({ pay: () => ({ fees_paid: 5 }), lookup: never });
  assert.equal((await x.run('ln1')).v.fees_paid, 5);
  assert.equal(x.calls.lookup.length, 0);
  x = harness({ pay: fail({ walletDenied: true }), lookup: never });
  const { e } = await x.run('ln1');
  assert.equal(e.message, 'no');
  assert.equal(x.line(e), null, 'the bar says Payment failed');
  assert.equal(x.calls.lookup.length, 0);
});

test('A PAYMENT THAT LANDED AFTER THE ANSWER WAS LOST IS PAID', async () => {
  const x = harness({ pay: fail(), lookup: async (now) => (now < 5000 ? { state: 'pending' } : { state: 'settled', fees_paid: 7 }) });
  assert.equal((await x.run('ln1')).v.fees_paid, 7);
  assert.equal(x.calls.pay, 1, 'never sent again');
  assert.deepEqual(x.calls.lookup.map((l) => l.on), ['fresh', 'fresh', 'fresh'], 'asked over a connection of its own');
  assert.equal(x.calls.lookup[0].arg.invoice, 'ln1');
  assert.equal(x.calls.closed, 1);
});

test('a payment the wallet says failed is a failure', async () => {
  const x = harness({ pay: fail(), lookup: async () => ({ state: 'failed' }) });
  const { e } = await x.run('ln1');
  assert.equal(e.walletDenied, true);
  assert.equal(x.line(e), null);
});

test('SILENCE IS NEVER CALLED A FAILURE, AND THE WAIT ENDS', async () => {
  for (const lookup of [never, async () => { throw new Error('not found'); }, async () => ({ state: 'pending' })]) {
    const x = harness({ pay: fail({ walletSilent: true }), lookup });
    const { e } = await x.run('ln1');
    assert.equal(e.unanswered, true);
    assert.ok(!e.walletDenied);
    assert.equal(x.line(e), 'No answer from the wallet');
    assert.match(e.message, /^The payment may have gone through\./);
    assert.equal(x.now(), 12000);
    assert.equal(x.calls.pay, 1);
    assert.equal(x.calls.closed, 1);
  }
});

test('a relay that can’t be reached is still named', async () => {
  const x = harness({ pay: fail({ relayDown: true, message: 'Can’t reach the relay.' }), lookup: never });
  assert.match((await x.run('ln1')).e.message, /^Can’t reach the relay\. The payment may have gone through\./);
});

test('A DOUBLE CLICK DOES NOT CONFIRM A LARGE SEND', () => {
  let now = 1000;
  const ctx = { Date: { now: () => now }, setTimeout: () => 0, clearTimeout() {}, self: {}, tSec: (s) => s, t: (s) => s, MAX_PAY_SATS: 1e8 };
  vm.createContext(ctx);
  vm.runInContext(between('  const LARGE_SEND_SATS =', '  function clampLargeSendSats') + '\nthis.gate = largeSendGate;', Object.assign(ctx, { largeSendSats: null }));
  const button = { textContent: '', classList: { toggle() {} }, setAttribute() {} };
  const gate = ctx.gate(button, { sats: () => 20000, label: () => 'Pay', confirmLabel: 'Confirm' });
  assert.equal(gate.pass(20000), false);
  now += 200;
  assert.equal(gate.pass(20000), false, 'the second half of a double click');
  now += 500;
  assert.equal(gate.pass(20000), true, 'a deliberate press');
});
