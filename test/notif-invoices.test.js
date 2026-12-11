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
  let strikes = 0;
  let walletRenders = 0;
  let barRenders = 0;
  let nowMs = opts.nowMs || Date.now();
  const RealDate = Date;
  class FakeDate extends RealDate {
    static now() { return nowMs; }
  }

  const client = opts.wallet === null ? null : {
    payInvoice: async (inv, amountMsat) => {
      payCalls.push({ inv, amountMsat });
      if (opts.payError) throw opts.payError;
      return opts.payResult || { fees_paid: 1000 };
    },
  };

  const t = (s, vars) => (vars ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k])) : s);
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
      tn: (a, b, n) => (n === 1 ? a : b).replace('{{count}}', String(n)),
      fmtNum: (n) => Number(n).toLocaleString('en-US'),
    },
    t,
    tSec: t,
    fmtSats: (n) => Number(n).toLocaleString('en-US'),
    fmtFeeMsat: (m) => `${Math.round(m / 1000)} sat`,
    MAX_SATS: 99999999,
    MAX_PAY_SATS: 21000000,
    largeSendSats: opts.largeSendSats != null ? opts.largeSendSats : 5000,
    overPayLimitText: () => 'Over Sidecar limit.',
    paidHere: async (inv) => paidStore.get(inv.toLowerCase()) || null,
    savePayMeta: async (inv, meta) => {
      saveMetaCalls.push({ inv, meta });
      paidStore.set(inv.toLowerCase(), meta);
    },
    ensureNwc: async () => client,
    beginPaymentFlight: (label) => {
      const f = { label, settled: null, settle: (ok, msg, err) => { f.settled = { ok, msg, err }; } };
      flights.push(f);
      return f;
    },
    surfacePaymentFailure: (reason) => failures.push(reason),
    lightningStrike: () => { strikes++; },
    renderWallet: () => { walletRenders++; },
    renderPinnedBalanceBar: () => { barRenders++; },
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
  const gateSrc = liftBetween(panelSrc, '  const LARGE_SEND_SATS =', '  function clampLargeSendSats');
  const cleanSrc = liftBetween(panelSrc, '  function cleanSnippet(', '  // ---- mute matching');
  const bellInvSrc = liftBetween(panelSrc, '    // Wire a single bell invoice card', '    openModal((modal) => {');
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
    getStats: () => ({ strikes, walletRenders, barRenders }),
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
  assert.deepEqual(getStats(), { strikes: 1, walletRenders: 1, barRenders: 1 });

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
