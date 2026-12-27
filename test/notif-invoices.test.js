'use strict';

// PAYABLE LIGHTNING INVOICES IN THE NOTIFICATION BELL.
//
// When a reply, mention, or target note in the bell carries a valid BOLT11 invoice,
// Sidecar strips the raw bech32 from the text snippet and draws a live payable
// Lightning invoice card right on the row — with every Sidecar payment safety rule:
// click-stop inside the <a> row, already-paid lock (paidHere), expiry check at tap time,
// MAX_PAY_SATS cap, largeSendGate double-confirm, amountless sats input, payment flight
// bar, paymeta persistence, and inline error recovery.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createInvoice } = require('../scripts/store-screenshots/wallet-sim.js');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const panelSrc = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function createAmountlessInvoice({ description = 'Tip jar', expirySeconds = 3600, now = Math.floor(Date.now() / 1000) } = {}) {
  const hrp = 'lnbc';
  const toWords = (bytes) => {
    const out = [];
    let acc = 0, bits = 0;
    for (const b of bytes) {
      acc = (acc << 8) | b;
      bits += 8;
      while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); }
    }
    if (bits > 0) out.push((acc << (5 - bits)) & 31);
    return out;
  };
  const wordsOf = (n, len) => {
    const out = new Array(len).fill(0);
    for (let i = len - 1; i >= 0; i--) { out[i] = n & 31; n = Math.floor(n / 32); }
    return out;
  };
  const field = (type, words) => [type, Math.floor(words.length / 32), words.length % 32, ...words];
  const hash = Array.from({ length: 32 }, (_, i) => (i * 11 + 3) & 255);
  const data = [
    ...wordsOf(now, 7),
    ...field(1, toWords(hash)),
    ...field(13, toWords(Buffer.from(description, 'utf8'))),
    ...field(6, wordsOf(expirySeconds, 3)),
    ...new Array(104).fill(0),
  ];
  const hrpExpand = [];
  for (const c of hrp) hrpExpand.push(c.charCodeAt(0) >> 5);
  hrpExpand.push(0);
  for (const c of hrp) hrpExpand.push(c.charCodeAt(0) & 31);
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of [...hrpExpand, ...data, 0, 0, 0, 0, 0, 0]) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  const mod = chk ^ 1;
  const check = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...check].map((w) => CHARSET[w]).join('');
}

function makeFakeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.attrs = {};
      this.listeners = {};
      this.style = {};
      this.disabled = false;
      this.value = '';
      this._text = '';
      this._cls = new Set();
      this.classList = {
        add: (...cs) => cs.forEach((c) => { if (c) this._cls.add(c); }),
        remove: (...cs) => cs.forEach((c) => this._cls.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !this._cls.has(c) : !!force;
          if (on) this._cls.add(c); else this._cls.delete(c);
          return on;
        },
        contains: (c) => this._cls.has(c),
      };
    }
    get className() { return [...this._cls].join(' '); }
    set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur._root) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join('');
      return this._text;
    }
    set textContent(v) { this.children = []; this._text = String(v == null ? '' : v); }
    get firstChild() { return this.children[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    set innerHTML(v) {
      this.children = [];
      this._text = '';
      if (v) {
        const child = new FakeEl('svg');
        child.parentNode = this;
        this.children.push(child);
      }
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') this.children.push({ nodeType: 3, textContent: n });
        else if (n) { n.parentNode = this; this.children.push(n); }
      }
    }
    appendChild(n) { this.append(n); return n; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    async fire(type, extra = {}) {
      let stopped = false;
      let prevented = false;
      const ev = Object.assign({
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
      }, extra);
      for (const fn of this.listeners[type] || []) await fn(ev);
      return { stopped, prevented };
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.startsWith('#') && cur.id === sel.slice(1)) return cur;
        if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (node) => {
        for (const c of node.children || []) {
          if (cls && c.classList && c.classList.contains(cls)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  return {
    FakeEl,
    document: {
      createElement: (tag) => new FakeEl(tag),
      createElementNS: (_ns, tag) => new FakeEl(tag),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    },
  };
}

function liftBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, 'Missing start marker: ' + startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, 'Missing end marker: ' + endMarker);
  return src.slice(start, end);
}

function buildHarness(opts = {}) {
  const { FakeEl, document } = makeFakeDom();
  const paidStore = new Map(Object.entries(opts.paidMeta || {}));
  const flights = [];
  const payCalls = [];
  const saveMetaCalls = [];
  const failures = [];
  const zapInvoiceCalls = [];
  const zapMarkCalls = [];
  let strikes = 0;
  let walletRenders = 0;
  let cardChecks = 0;
  let nowMs = opts.nowMs || Date.now();
  const RealDate = Date;
  class FakeDate extends RealDate {
    static now() { return nowMs; }
  }

  const client = opts.wallet === null ? null : {
    payInvoice: async (inv, amountMsat) => {
      payCalls.push({ inv, amountMsat });
      if (typeof opts.onPayInvoice === 'function') return opts.onPayInvoice(inv, amountMsat, payCalls.length);
      if (opts.payError) throw opts.payError;
      return opts.payResult || { fees_paid: 1000 };
    },
  };

  const t = (s, vars) => (vars ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k])) : s);
  const tn = (a, b, n) => (n === 1 ? a : b).replace('{{count}}', Number(n).toLocaleString('en-US'));
  const ctx = {
    window: {},
    document,
    Node: { TEXT_NODE: 3 },
    TextDecoder, URL, URLSearchParams, Uint8Array, Set, Map, Math, Number, String, Array, Object, JSON, Promise, Error, RegExp,
    Date: FakeDate,
    encodeURIComponent, decodeURIComponent,
    setTimeout: opts.setTimeout || ((fn) => { return fn; }),
    clearTimeout: () => {},
    SidecarI18n: {
      t,
      tSec: t,
      tn,
      fmtNum: (n) => Number(n).toLocaleString('en-US'),
    },
    t,
    tSec: t,
    tn,
    fmtSats: (n) => Number(n).toLocaleString('en-US'),
    fmtFeeMsat: (m) => `${Math.round(m / 1000)} sat`,
    MAX_SATS: 99999999,
    MAX_PAY_SATS: 21000000,
    largeSendSats: opts.largeSendSats != null ? opts.largeSendSats : 5000,
    overPayLimitText: () => 'Over Sidecar limit.',
    state: { activePubkey: opts.activePubkey || 'me'.repeat(32) },
    zapSender: (ev) => ev && ev.pubkey,
    zapRecipientProfile: opts.zapRecipientProfile || (async () => ({ profile: { lud16: 'alice@getalby.com' }, answered: true })),
    lnAddressParams: opts.lnAddressParams || (async () => ({ zappable: true, minSats: 1, maxSats: 1000000 })),
    zapAmountRefusal: opts.zapAmountRefusal || ((sats, p) => (p && sats < p.minSats ? 'Too small' : '')),
    zapInvoice: opts.zapInvoice || (async (args) => {
      zapInvoiceCalls.push(args);
      return opts.generatedZapInv || 'lnbc690n1zapgenerated';
    }),
    markNoteZap: (id, phase, from, invoice, sats) => {
      zapMarkCalls.push({ id, phase, from, invoice, sats });
    },
    paidHere: async (inv) => paidStore.get(inv.toLowerCase()) || null,
    savePayMeta: async (inv, meta) => {
      saveMetaCalls.push({ inv, meta });
      paidStore.set(inv.toLowerCase(), meta);
    },
    // The real one is driven in pay-surely.test.js.
    payInvoiceSurely: async (c, inv, msat) => { try { return await (msat === undefined ? c.payInvoice(inv) : c.payInvoice(inv, msat)); } catch (e) { if (!e.walletDenied) e.unanswered = true; throw e; } },
    payFailureLine: (e) => (e.unanswered ? 'No answer from the wallet' : null),
    ensureNwc: async () => client,
    beginPaymentFlight: (label) => {
      const f = { label, settled: null, settle: (ok, msg, err) => { f.settled = { ok, msg, err }; } };
      flights.push(f);
      return f;
    },
    surfacePaymentFailure: (reason) => failures.push(reason),
    lightningStrike: () => { strikes++; },
    renderWallet: () => { walletRenders++; },
    accountWallet: { check: () => { cardChecks++; }, paint() {} },
    IMG_RE: /never-img/g,
    AV_RE: /never-av/g,
    NT: { nip19: { decode: () => { throw new Error('unused'); } } },
    notifProfileName: () => null,
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;

  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx);
  ctx.h = ctx.window.SidecarCore.h;

  // Lift satsInput, largeSendGate, cleanSnippet, and bell invoice builders from sidepanel.js.
  const satsInputSrc = liftBetween(panelSrc, '  function satsInput(', '  const isLnInvoice');
  const gateSrc = liftBetween(panelSrc, '  const LARGE_SEND_SATS =', '  function clampLargeSendSats')
    // These press twice at once; the wait between presses has its own test (pay-surely.test.js).
    .replace(/LARGE_SEND_SOONEST_MS = \d+/, 'LARGE_SEND_SOONEST_MS = 0');
  const cleanSrc = liftBetween(panelSrc, '  function cleanSnippet(', '  // ---- mute matching');
  const bellInvSrc = liftBetween(panelSrc, '    function isAlreadyPaidError(', '    openModal((modal) => {');
  vm.runInContext(satsInputSrc + '\n' + gateSrc + '\n' + cleanSrc + '\n' + bellInvSrc, ctx);

  const modal = new FakeEl('div');
  modal.id = 'modal';
  modal._root = true;

  return {
    ctx,
    modal,
    SC: ctx.window.SidecarCore,
    payCalls,
    saveMetaCalls,
    flights,
    failures,
    zapInvoiceCalls,
    zapMarkCalls,
    getStats: () => ({ strikes, walletRenders, cardChecks }),
    setNowMs: (ms) => { nowMs = ms; },
    markPaidExternally: (inv) => { paidStore.set(inv.toLowerCase(), { paid: true }); },
  };
}

const NOW_SEC = Math.floor(Date.now() / 1000);
const SMALL_INV = createInvoice({ sats: 69, description: 'Invoices are still cool', expirySeconds: 3600, now: NOW_SEC });
const LARGE_INV = createInvoice({ sats: 10000, description: 'Big zap', expirySeconds: 3600, now: NOW_SEC, seed: 2 });
const OVER_LIMIT_INV = createInvoice({ sats: 25000000, description: 'Huge', expirySeconds: 3600, now: NOW_SEC, seed: 3 });
const EXPIRED_INV = createInvoice({ sats: 69, description: 'Stale', expirySeconds: 60, now: NOW_SEC - 3600, seed: 4 });
const AMOUNTLESS_INV = createAmountlessInvoice({ description: 'Any tip', expirySeconds: 3600, now: NOW_SEC });
const CORRUPT_INV = SMALL_INV.slice(0, -1) + (SMALL_INV.endsWith('q') ? 'p' : 'q');

test('extractBolt11Invoices & stripBolt11Invoices honor URL/code precedence, dedupe, and leave corrupt strings untouched', () => {
  const { SC } = buildHarness();
  const note = [
    'Invoices are still cool 👌',
    SMALL_INV,
    'lightning:' + SMALL_INV.toUpperCase(),
    '`' + LARGE_INV + '`',
    '```\n' + LARGE_INV + '\n```',
    'https://pay.example/' + LARGE_INV,
    CORRUPT_INV,
  ].join('\n');

  const extracted = SC.extractBolt11Invoices(note);
  assert.equal(extracted.length, 1, 'dedupes bare + lightning: copy and ignores code/URL/corrupt');
  assert.equal(extracted[0].invoice, SMALL_INV);
  assert.equal(extracted[0].decoded.sats, 69);

  const stripped = SC.stripBolt11Invoices(note);
  assert.ok(stripped.includes('Invoices are still cool 👌'));
  assert.ok(!stripped.includes(SMALL_INV));
  assert.ok(!stripped.includes('lightning:' + SMALL_INV.toUpperCase()));
  assert.ok(stripped.includes('`' + LARGE_INV + '`'), 'inline code untouched');
  assert.ok(stripped.includes('https://pay.example/' + LARGE_INV), 'URL untouched');
  assert.ok(stripped.includes(CORRUPT_INV), 'corrupt invoice text preserved');
});

test('cleanSnippet strips valid BOLT11 invoices so the bell row shows clean prose above the card', () => {
  const { ctx } = buildHarness();
  const cleaned = ctx.cleanSnippet('Invoices are still cool 👌\n' + SMALL_INV);
  assert.equal(cleaned, 'Invoices are still cool 👌');
  assert.equal(ctx.cleanSnippet(SMALL_INV), '');
  assert.equal(ctx.cleanSnippet('Broken ' + CORRUPT_INV), 'Broken ' + CORRUPT_INV);
});

test('bell invoice strip stops clicks from bubbling to the parent notification anchor', async () => {
  const { ctx, modal } = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices('Pay me\n' + SMALL_INV, stop);
  modal.appendChild(wrap);
  assert.equal(wrap.className, 'notif-invoices');
  const res = await wrap.fire('click');
  assert.equal(res.stopped, true);
  assert.equal(res.prevented, true);
});

test('small fixed-amount bell invoice pays in one tap, records paymeta, settles flight, and marks duplicates paid', async () => {
  const { ctx, modal, payCalls, saveMetaCalls, flights, getStats } = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const w1 = ctx.buildNotifInvoices('First row\n' + SMALL_INV, stop);
  const w2 = ctx.buildNotifInvoices('Duplicate row\n' + SMALL_INV, stop);
  modal.append(w1, w2);

  const card1 = w1.querySelector('.ln-card');
  const card2 = w2.querySelector('.ln-card');
  const payBtn = card1.querySelector('.ln-pay-btn');
  assert.equal(payBtn.textContent, 'Pay');
  assert.ok(payBtn.classList.contains('primary'));

  await payBtn.fire('click');

  assert.equal(payCalls.length, 1);
  assert.equal(payCalls[0].inv, SMALL_INV);
  assert.equal(payCalls[0].amountMsat, undefined);
  assert.equal(saveMetaCalls.length, 1);
  assert.equal(saveMetaCalls[0].meta.paid, true);
  assert.equal(saveMetaCalls[0].meta.comment, 'Invoices are still cool');
  assert.equal(saveMetaCalls[0].meta.feeMsat, 1000);
  assert.equal(flights.length, 1);
  assert.equal(flights[0].settled.ok, true);
  assert.match(flights[0].settled.msg, /Sent 69 sats/);
  assert.match(flights[0].settled.msg, /fee 1 sat/);
  assert.deepEqual(getStats(), { strikes: 1, walletRenders: 1, cardChecks: 1 });

  // Both copies of the same invoice inside the bell sheet are marked paid.
  for (const c of [card1, card2]) {
    const b = c.querySelector('.ln-pay-btn');
    assert.equal(b.disabled, true);
    assert.match(b.textContent, /Paid/);
    assert.equal(c.querySelector('.ln-badge').textContent, 'Paid ✓');
  }
});

test('large bell invoice (>= 5,000 sats) requires Confirm before Pay via largeSendGate', async () => {
  const { ctx, modal, payCalls } = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(LARGE_INV, stop);
  modal.appendChild(wrap);

  const payBtn = wrap.querySelector('.ln-pay-btn');
  assert.equal(payBtn.textContent, 'Confirm');
  assert.ok(payBtn.classList.contains('secondary'));

  // First click arms without touching the wallet.
  await payBtn.fire('click');
  assert.equal(payCalls.length, 0);
  assert.equal(payBtn.textContent, 'Pay');
  assert.ok(payBtn.classList.contains('primary'));

  // Second click pays.
  await payBtn.fire('click');
  assert.equal(payCalls.length, 1);
  assert.equal(payCalls[0].inv, LARGE_INV);
});

test('invoice over MAX_PAY_SATS shows refusal and never reaches the wallet', async () => {
  const { ctx, modal, payCalls } = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(OVER_LIMIT_INV, stop);
  modal.appendChild(wrap);

  const payBtn = wrap.querySelector('.ln-pay-btn');
  const errEl = wrap.querySelector('.ln-error');
  assert.equal(payBtn.getAttribute('aria-disabled'), 'true');
  assert.equal(errEl.textContent, 'Over Sidecar limit.');

  await payBtn.fire('click');
  assert.equal(payCalls.length, 0);
});

test('invoice already paid here locks on sight and refuses duplicate payment', async () => {
  const { ctx, modal, payCalls } = buildHarness({ paidMeta: { [SMALL_INV.toLowerCase()]: { paid: true } } });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(SMALL_INV, stop);
  modal.appendChild(wrap);
  await Promise.resolve();
  await Promise.resolve();

  const payBtn = wrap.querySelector('.ln-pay-btn');
  assert.equal(payBtn.disabled, true);
  assert.match(payBtn.textContent, /Paid/);
  assert.equal(wrap.querySelector('.ln-badge').textContent, 'Paid ✓');

  await payBtn.fire('click');
  assert.equal(payCalls.length, 0);
});

test('invoice paid elsewhere while the bell was open is caught on click and marked paid', async () => {
  const { ctx, modal, payCalls, markPaidExternally } = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(SMALL_INV, stop);
  modal.appendChild(wrap);
  await Promise.resolve();

  markPaidExternally(SMALL_INV);
  const payBtn = wrap.querySelector('.ln-pay-btn');
  await payBtn.fire('click');
  assert.equal(payCalls.length, 0);
  assert.equal(payBtn.disabled, true);
  assert.match(payBtn.textContent, /Paid/);
});

test('expired invoice renders disabled, and an invoice expiring while open is refused at tap time', async () => {
  const h1 = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wExp = h1.ctx.buildNotifInvoices(EXPIRED_INV, stop);
  h1.modal.appendChild(wExp);
  assert.equal(wExp.querySelector('.ln-pay-btn').disabled, true);
  assert.match(wExp.querySelector('.ln-badge').textContent, /Expired/);

  // Valid at build time, expires before click.
  const h2 = buildHarness({ nowMs: NOW_SEC * 1000 });
  const wLive = h2.ctx.buildNotifInvoices(SMALL_INV, stop);
  h2.modal.appendChild(wLive);
  h2.setNowMs((NOW_SEC + 4000) * 1000);
  const payBtn = wLive.querySelector('.ln-pay-btn');
  await payBtn.fire('click');
  assert.equal(h2.payCalls.length, 0);
  assert.equal(payBtn.disabled, true);
  assert.ok(wLive.querySelector('.ln-card').classList.contains('ln-expired'));
  assert.match(wLive.querySelector('.ln-error').textContent, /expired/i);
});

test('amountless bell invoice asks for sats, engages largeSendGate on input, and passes msats to wallet', async () => {
  const { ctx, modal, payCalls } = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(AMOUNTLESS_INV, stop);
  modal.appendChild(wrap);

  const input = wrap.querySelector('.ln-amount-input');
  const payBtn = wrap.querySelector('.ln-pay-btn');
  const errEl = wrap.querySelector('.ln-error');
  assert.ok(input, 'amountless invoice renders a sats input');

  // Empty amount is refused.
  await payBtn.fire('click');
  assert.equal(payCalls.length, 0);
  assert.match(errEl.textContent, /no amount/i);

  // Typing 6000 engages Confirm gate.
  input.value = '6000';
  await input.fire('input');
  assert.equal(payBtn.textContent, 'Confirm');
  assert.ok(payBtn.classList.contains('secondary'));

  // First click arms; second click pays 6,000,000 msats.
  await payBtn.fire('click');
  assert.equal(payCalls.length, 0);
  assert.equal(payBtn.textContent, 'Pay');
  await payBtn.fire('click');
  assert.equal(payCalls.length, 1);
  assert.equal(payCalls[0].inv, AMOUNTLESS_INV);
  assert.equal(payCalls[0].amountMsat, 6000000);
  assert.ok(input.classList.contains('hidden'), 'input hides once paid');
});

test('wallet unavailable shows inline error without starting a payment flight and leaves card retryable', async () => {
  const { ctx, modal, flights, failures } = buildHarness({ wallet: null });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(SMALL_INV, stop);
  modal.appendChild(wrap);

  const payBtn = wrap.querySelector('.ln-pay-btn');
  await payBtn.fire('click');
  assert.equal(flights.length, 0, 'no payment flight started without a wallet');
  assert.match(wrap.querySelector('.ln-error').textContent, /Wallet unavailable/);
  assert.equal(failures.length, 1);
  assert.equal(payBtn.disabled, false);
  assert.equal(payBtn.textContent, 'Pay');
});

test('wallet refusal on amountless invoice explains why and restores Confirm on large retries', async () => {
  const err = new Error('NO_AMOUNT');
  err.walletDenied = true;
  const { ctx, modal, flights } = buildHarness({ payError: err });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(AMOUNTLESS_INV, stop);
  modal.appendChild(wrap);

  const input = wrap.querySelector('.ln-amount-input');
  const payBtn = wrap.querySelector('.ln-pay-btn');
  input.value = '5000';
  await input.fire('input');
  await payBtn.fire('click'); // arm
  await payBtn.fire('click'); // pay -> fails

  assert.equal(flights.length, 1);
  assert.equal(flights[0].settled.ok, false);
  assert.match(wrap.querySelector('.ln-error').textContent, /invoice without an amount/);
  assert.match(wrap.querySelector('.ln-error').textContent, /NO_AMOUNT/);
  assert.equal(payBtn.disabled, false);
  assert.equal(payBtn.textContent, 'Confirm', 'large amount re-arms Confirm after failure');
});

test('card renders Expires in countdown, Testnet/Regtest badge, and Pay before Copy/QR', () => {
  const { SC } = buildHarness();
  const makeNetInv = (hrp) => {
    const wordsOf = (n, len) => {
      const out = new Array(len).fill(0);
      for (let i = len - 1; i >= 0; i--) { out[i] = n & 31; n = Math.floor(n / 32); }
      return out;
    };
    const data = [...wordsOf(NOW_SEC, 7), ...new Array(104).fill(0)];
    const hrpExpand = [];
    for (const c of hrp) hrpExpand.push(c.charCodeAt(0) >> 5);
    hrpExpand.push(0);
    for (const c of hrp) hrpExpand.push(c.charCodeAt(0) & 31);
    const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    let chk = 1;
    for (const v of [...hrpExpand, ...data, 0, 0, 0, 0, 0, 0]) {
      const top = chk >>> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
    }
    const mod = chk ^ 1;
    const check = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
    return hrp + '1' + [...data, ...check].map((w) => CHARSET[w]).join('');
  };

  const mainnetCard = SC.lightningInvoiceEl(SMALL_INV, SMALL_INV, { now: NOW_SEC });
  assert.equal(mainnetCard.querySelector('.ln-net-badge'), null);
  assert.equal(mainnetCard.querySelector('.ln-badge--expiry').textContent, 'Expires in 1 h');
  const actions = mainnetCard.querySelector('.ln-actions').children;
  assert.equal(actions.length, 3);
  assert.ok(actions[0].classList.contains('ln-pay-btn'), 'Pay button comes first');
  assert.ok(actions[1].classList.contains('ln-icon-btn'), 'Copy button comes second');
  assert.ok(actions[2].classList.contains('ln-icon-btn'), 'QR button comes third');

  const tbInv = makeNetInv('lntb100n');
  const tbCard = SC.lightningInvoiceEl(tbInv, tbInv, { now: NOW_SEC });
  assert.equal(tbCard.querySelector('.ln-net-badge').textContent, 'Testnet');

  const rtInv = makeNetInv('lnbcrt100n');
  const rtCard = SC.lightningInvoiceEl(rtInv, rtInv, { now: NOW_SEC });
  assert.equal(rtCard.querySelector('.ln-net-badge').textContent, 'Regtest');
});

test('already-paid bell invoice offers Zap N sats instead and zaps the note the invoice was attached to', async () => {
  const noteEv = { id: 'ev'.repeat(32), pubkey: 'aa'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const err = new Error('Invoice already paid or canceled.');
  err.walletDenied = true;
  const { ctx, modal, payCalls, saveMetaCalls, flights, zapInvoiceCalls, zapMarkCalls, getStats } = buildHarness({
    onPayInvoice: async (inv, _msat, callNum) => {
      if (callNum === 1) throw err;
      return { fees_paid: 2000 };
    },
  });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  modal.appendChild(wrap);

  const fallback = wrap.querySelector('.ln-fallback');
  const zapBtn = wrap.querySelector('.ln-zap-fallback');
  assert.ok(fallback.classList.contains('hidden'), 'fallback starts hidden');

  await wrap.querySelector('.ln-pay-btn').fire('click');

  assert.equal(wrap.querySelector('.ln-error').textContent, 'Invoice already paid or canceled.');
  assert.equal(fallback.classList.contains('hidden'), false, 'fallback appears on already-paid error');
  assert.equal(zapBtn.textContent, 'Zap 69 sats instead');
  assert.ok(zapBtn.classList.contains('primary'));

  // One tap zaps the note for 69 sats.
  await zapBtn.fire('click');

  assert.equal(zapInvoiceCalls.length, 1);
  assert.equal(zapInvoiceCalls[0].addr, 'alice@getalby.com');
  assert.equal(zapInvoiceCalls[0].msats, 69000);
  assert.equal(zapInvoiceCalls[0].comment, '');
  assert.equal(zapInvoiceCalls[0].recipientPubkey, noteEv.pubkey);
  assert.equal(zapInvoiceCalls[0].event, noteEv);
  assert.equal(payCalls.length, 2);
  assert.equal(payCalls[1].inv, 'lnbc690n1zapgenerated');
  assert.equal(saveMetaCalls.length, 2, 'the zap, then a note on the paid invoice that it was zapped instead');
  assert.equal(saveMetaCalls[1].inv, SMALL_INV);
  assert.equal(saveMetaCalls[1].meta.zappedInstead, 'lnbc690n1zapgenerated');
  assert.equal(saveMetaCalls[0].meta.zapEvent, noteEv.id);
  assert.equal(saveMetaCalls[0].meta.zapPubkey, noteEv.pubkey);
  assert.equal(saveMetaCalls[0].meta.address, 'alice@getalby.com');
  assert.equal(saveMetaCalls[0].meta.feeMsat, 2000);
  assert.deepEqual(zapMarkCalls.map((m) => m.phase), ['start', 'ok']);
  assert.equal(zapMarkCalls[1].id, noteEv.id);
  assert.equal(zapMarkCalls[1].sats, 69);
  assert.equal(flights.length, 2);
  assert.equal(flights[1].settled.ok, true);
  assert.match(flights[1].settled.msg, /Zapped 69 sats/);
  assert.equal(fallback.classList.contains('hidden'), true, 'fallback hides after zap succeeds');
  assert.equal(wrap.querySelector('.ln-error').textContent, '');
  assert.equal(wrap.querySelector('.ln-badge').textContent, 'Zapped ✓');
  assert.equal(wrap.querySelector('.ln-pay-btn').disabled, true);
  assert.match(wrap.querySelector('.ln-pay-btn').textContent, /Zapped/);
  assert.deepEqual(getStats(), { strikes: 1, walletRenders: 1, cardChecks: 1 });
});

test('large already-paid invoice (>= 5,000 sats) requires double-confirm before zapping instead', async () => {
  const noteEv = { id: 'ef'.repeat(32), pubkey: 'bb'.repeat(32), kind: 1, content: LARGE_INV, tags: [] };
  const err = Object.assign(new Error('Already paid.'), { walletDenied: true, code: 'ALREADY_PAID' });
  const { ctx, modal, payCalls, zapInvoiceCalls } = buildHarness({
    onPayInvoice: async (_inv, _msat, callNum) => {
      if (callNum === 1) throw err;
      return { fees_paid: 0 };
    },
  });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(LARGE_INV, stop, noteEv);
  modal.appendChild(wrap);

  const payBtn = wrap.querySelector('.ln-pay-btn');
  await payBtn.fire('click'); // arm invoice pay
  await payBtn.fire('click'); // fails with ALREADY_PAID

  const zapBtn = wrap.querySelector('.ln-zap-fallback');
  assert.equal(wrap.querySelector('.ln-fallback').classList.contains('hidden'), false);
  assert.equal(zapBtn.textContent, 'Zap 10,000 sats instead');
  assert.ok(zapBtn.classList.contains('secondary'), 'large zap fallback starts secondary');

  // First click arms without creating a zap invoice or touching the wallet.
  await zapBtn.fire('click');
  assert.equal(zapInvoiceCalls.length, 0);
  assert.equal(payCalls.length, 1);
  assert.equal(zapBtn.textContent, 'Send zap');
  assert.ok(zapBtn.classList.contains('primary'));

  // Second click zaps the note for 10,000 sats.
  await zapBtn.fire('click');
  assert.equal(zapInvoiceCalls.length, 1);
  assert.equal(zapInvoiceCalls[0].msats, 10000000);
  assert.equal(zapInvoiceCalls[0].event, noteEv);
  assert.equal(payCalls.length, 2);
});

test('Zap instead fallback stays hidden for own notes, target notes without noteEv, non-already-paid errors, and indeterminate failures', async () => {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const alreadyPaidErr = Object.assign(new Error('Invoice already paid or canceled.'), { walletDenied: true });

  // 1. Own note: do not offer to zap yourself.
  const ownEv = { id: '11'.repeat(32), pubkey: 'me'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const hOwn = buildHarness({ payError: alreadyPaidErr, activePubkey: ownEv.pubkey });
  const wOwn = hOwn.ctx.buildNotifInvoices(SMALL_INV, stop, ownEv);
  hOwn.modal.appendChild(wOwn);
  await wOwn.querySelector('.ln-pay-btn').fire('click');
  assert.ok(wOwn.querySelector('.ln-fallback').classList.contains('hidden'));

  // 2. Omitted noteEv (notif-target): no fallback.
  const hTarget = buildHarness({ payError: alreadyPaidErr });
  const wTarget = hTarget.ctx.buildNotifInvoices(SMALL_INV, stop);
  hTarget.modal.appendChild(wTarget);
  await wTarget.querySelector('.ln-pay-btn').fire('click');
  assert.ok(wTarget.querySelector('.ln-fallback').classList.contains('hidden'));

  // 3. Insufficient balance (not already paid): no fallback.
  const otherEv = { id: '22'.repeat(32), pubkey: 'cc'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const hBal = buildHarness({ payError: Object.assign(new Error('Insufficient balance.'), { walletDenied: true }) });
  const wBal = hBal.ctx.buildNotifInvoices(SMALL_INV, stop, otherEv);
  hBal.modal.appendChild(wBal);
  await wBal.querySelector('.ln-pay-btn').fire('click');
  assert.ok(wBal.querySelector('.ln-fallback').classList.contains('hidden'));

  // 4. Indeterminate failure (walletDenied absent): never encourage double-spend.
  const hIndet = buildHarness({ payError: new Error('Invoice already paid or canceled.') });
  const wIndet = hIndet.ctx.buildNotifInvoices(SMALL_INV, stop, otherEv);
  hIndet.modal.appendChild(wIndet);
  await wIndet.querySelector('.ln-pay-btn').fire('click');
  assert.ok(wIndet.querySelector('.ln-fallback').classList.contains('hidden'));
});

test('Zap instead fallback surfaces clean error and hides when author has no lightning address', async () => {
  const noteEv = { id: '33'.repeat(32), pubkey: 'dd'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const err = Object.assign(new Error('Invoice already paid or canceled.'), { walletDenied: true });
  const { ctx, modal, flights, zapInvoiceCalls } = buildHarness({
    payError: err,
    zapRecipientProfile: async () => ({ profile: { name: 'NoZap' }, answered: true }),
  });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  modal.appendChild(wrap);

  await wrap.querySelector('.ln-pay-btn').fire('click');
  assert.equal(wrap.querySelector('.ln-fallback').classList.contains('hidden'), false);

  await wrap.querySelector('.ln-zap-fallback').fire('click');
  assert.equal(zapInvoiceCalls.length, 0);
  assert.equal(flights.length, 1, 'no second payment flight started when author has no lightning address');
  assert.equal(wrap.querySelector('.ln-error').textContent, 'They have no lightning address.');
  assert.equal(wrap.querySelector('.ln-fallback').classList.contains('hidden'), true);
});


const tick = () => new Promise((r) => setImmediate(r));
const EXPIRED_AMOUNTLESS_INV = createAmountlessInvoice({ description: 'Old tip', expirySeconds: 60, now: NOW_SEC - 3600 });

test('expired bell invoice offers Zap instead as soon as it is drawn, keeps Pay off, and records the zap', async () => {
  const noteEv = { id: '44'.repeat(32), pubkey: 'ee'.repeat(32), kind: 1, content: EXPIRED_INV, tags: [] };
  const h1 = buildHarness();
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = h1.ctx.buildNotifInvoices(EXPIRED_INV, stop, noteEv);
  h1.modal.appendChild(wrap);
  await tick();

  const payBtn = wrap.querySelector('.ln-pay-btn');
  const zapBtn = wrap.querySelector('.ln-zap-fallback');
  assert.equal(payBtn.disabled, true);
  assert.match(wrap.querySelector('.ln-badge').textContent, /Expired/);
  assert.equal(wrap.querySelector('.ln-fallback').classList.contains('hidden'), false, 'pill shows on an expired card');
  assert.equal(zapBtn.textContent, 'Zap 69 sats instead');

  await zapBtn.fire('click');
  assert.equal(h1.zapInvoiceCalls.length, 1);
  assert.equal(h1.zapInvoiceCalls[0].msats, 69000);
  assert.equal(h1.zapInvoiceCalls[0].event, noteEv);
  assert.equal(h1.payCalls.length, 1, 'only the zap was paid, never the expired invoice');
  assert.equal(wrap.querySelector('.ln-badge').textContent, 'Zapped ✓');
  assert.equal(wrap.querySelector('.ln-fallback').classList.contains('hidden'), true);
  const recorded = h1.saveMetaCalls.find((c) => c.inv === EXPIRED_INV);
  assert.ok(recorded && recorded.meta.zappedInstead, 'the zap is recorded against the expired invoice');

  // The bell opens again: the card says Zapped and offers nothing.
  const h2 = buildHarness({ paidMeta: { [EXPIRED_INV.toLowerCase()]: { zappedInstead: 'lnbc690n1zapgenerated' } } });
  const again = h2.ctx.buildNotifInvoices(EXPIRED_INV, stop, noteEv);
  h2.modal.appendChild(again);
  await tick();
  assert.equal(again.querySelector('.ln-badge').textContent, 'Zapped ✓');
  assert.equal(again.querySelector('.ln-fallback').classList.contains('hidden'), true);
});

test('expired card offers nothing for an amountless invoice, the viewer’s own note, or a row without its note', async () => {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const other = { id: '55'.repeat(32), pubkey: 'ff'.repeat(32), kind: 1, content: '', tags: [] };

  const hAmt = buildHarness();
  const wAmt = hAmt.ctx.buildNotifInvoices(EXPIRED_AMOUNTLESS_INV, stop, other);
  hAmt.modal.appendChild(wAmt);
  await tick();
  assert.ok(wAmt.querySelector('.ln-fallback').classList.contains('hidden'), 'amountless: no amount to repeat');

  const own = { ...other, pubkey: 'me'.repeat(32) };
  const hOwn = buildHarness({ activePubkey: own.pubkey });
  const wOwn = hOwn.ctx.buildNotifInvoices(EXPIRED_INV, stop, own);
  hOwn.modal.appendChild(wOwn);
  await tick();
  assert.ok(wOwn.querySelector('.ln-fallback').classList.contains('hidden'), 'own note');

  const hNone = buildHarness();
  const wNone = hNone.ctx.buildNotifInvoices(EXPIRED_INV, stop);
  hNone.modal.appendChild(wNone);
  await tick();
  assert.ok(wNone.querySelector('.ln-fallback').classList.contains('hidden'), 'no note');
});

test('an invoice that expires while the bell is open offers Zap instead at tap time', async () => {
  const noteEv = { id: '66'.repeat(32), pubkey: 'ab'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const hx = buildHarness({ nowMs: NOW_SEC * 1000 });
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const wrap = hx.ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  hx.modal.appendChild(wrap);
  await tick();
  assert.ok(wrap.querySelector('.ln-fallback').classList.contains('hidden'));
  hx.setNowMs((NOW_SEC + 4000) * 1000);
  await wrap.querySelector('.ln-pay-btn').fire('click');
  assert.equal(hx.payCalls.length, 0);
  assert.match(wrap.querySelector('.ln-error').textContent, /expired/i);
  assert.equal(wrap.querySelector('.ln-fallback').classList.contains('hidden'), false);
});

test('a wallet refusing the invoice as expired offers Zap instead; a payment timeout does not', async () => {
  const noteEv = { id: '77'.repeat(32), pubkey: 'ac'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };

  const hExp = buildHarness({ payError: Object.assign(new Error('Invoice expired.'), { walletDenied: true }) });
  const wExp = hExp.ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  hExp.modal.appendChild(wExp);
  await wExp.querySelector('.ln-pay-btn').fire('click');
  assert.equal(wExp.querySelector('.ln-error').textContent, 'Invoice expired.');
  assert.ok(wExp.querySelector('.ln-card').classList.contains('ln-expired'));
  assert.equal(wExp.querySelector('.ln-pay-btn').disabled, true);
  assert.equal(wExp.querySelector('.ln-fallback').classList.contains('hidden'), false);

  const hTo = buildHarness({ payError: Object.assign(new Error('Payment timed out.'), { walletDenied: true }) });
  const wTo = hTo.ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  hTo.modal.appendChild(wTo);
  await wTo.querySelector('.ln-pay-btn').fire('click');
  assert.equal(wTo.querySelector('.ln-card').classList.contains('ln-expired'), false);
  assert.ok(wTo.querySelector('.ln-fallback').classList.contains('hidden'));
});

test('a Zap instead with no definite answer is never offered again; a definite refusal can be retried', async () => {
  const noteEv = { id: '88'.repeat(32), pubkey: 'ad'.repeat(32), kind: 1, content: SMALL_INV, tags: [] };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const alreadyPaid = Object.assign(new Error('Invoice already paid or canceled.'), { walletDenied: true });

  // Sent, then silence: the zap may have landed.
  const hInd = buildHarness({
    onPayInvoice: async (_inv, _m, n) => { if (n === 1) throw alreadyPaid; throw new Error('Wallet did not respond.'); },
  });
  const wInd = hInd.ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  hInd.modal.appendChild(wInd);
  await wInd.querySelector('.ln-pay-btn').fire('click');
  await wInd.querySelector('.ln-zap-fallback').fire('click');
  assert.equal(hInd.payCalls.length, 2);
  assert.ok(wInd.querySelector('.ln-fallback').classList.contains('hidden'), 'pill gone after an unknown outcome');
  assert.match(wInd.querySelector('.ln-error').textContent, /^Wallet did not respond\./);

  // The wallet said no: nothing moved, so the pill stays for another try.
  const hDen = buildHarness({
    onPayInvoice: async (_inv, _m, n) => {
      if (n === 1) throw alreadyPaid;
      throw Object.assign(new Error('Insufficient balance.'), { walletDenied: true });
    },
  });
  const wDen = hDen.ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  hDen.modal.appendChild(wDen);
  await wDen.querySelector('.ln-pay-btn').fire('click');
  await wDen.querySelector('.ln-zap-fallback').fire('click');
  assert.equal(wDen.querySelector('.ln-fallback').classList.contains('hidden'), false);
  assert.equal(wDen.querySelector('.ln-zap-fallback').disabled, false);
  assert.equal(wDen.querySelector('.ln-error').textContent, 'Insufficient balance.');

  // A failure before anything was sent (the address lookup) also stays retryable.
  const hPre = buildHarness({
    payError: alreadyPaid,
    zapInvoice: async () => { throw new Error('Could not reach their lightning address.'); },
  });
  const wPre = hPre.ctx.buildNotifInvoices(SMALL_INV, stop, noteEv);
  hPre.modal.appendChild(wPre);
  await wPre.querySelector('.ln-pay-btn').fire('click');
  await wPre.querySelector('.ln-zap-fallback').fire('click');
  assert.equal(hPre.payCalls.length, 1);
  assert.equal(wPre.querySelector('.ln-fallback').classList.contains('hidden'), false);
});
