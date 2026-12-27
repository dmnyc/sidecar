'use strict';

// Real Chromium test for Lightning invoice cards rendered in composer & note previews:
// active invoice (amount + memo), amountless invoice, expired invoice, invalid checksum
// fallback, code-fence precedence, Copy button feedback, inline QR toggle via SidecarQR,
// live onPay flow, and zero horizontal overflow at 320px (dark, light wabi-sabi, and RTL).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInvoice } = require('../scripts/store-screenshots/wallet-sim.js');

const ROOT = path.join(__dirname, '..');
const CHROME = require('./helpers/chrome-path').findChrome();

const FUTURE_NOW = Math.floor(Date.now() / 1000) + 300;
const ACTIVE_INV = createInvoice({ sats: 21000, description: 'Sourdough pizza night', expirySeconds: 3600, now: FUTURE_NOW });
const EXPIRED_INV = createInvoice({ sats: 500, description: 'Old coffee tab', expirySeconds: 60, now: 1600000000 });
const AMOUNTLESS_EXPIRED = 'lnbc1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq8rkx3yf5tcsyz3d73gafnh3cax9rn449d9p5uxz9ezhhypd0elx87sjle52x86fux2ypatgddc6k63n7erqz25le42c4u4ecky03ylcqca784w';
const CORRUPT_INV = ACTIVE_INV.slice(0, -1) + (ACTIVE_INV.endsWith('q') ? 'p' : 'q');

function buildPage() {
  const fixtures = JSON.stringify({ ACTIVE_INV, EXPIRED_INV, AMOUNTLESS_EXPIRED, CORRUPT_INV, FUTURE_NOW });
  return `<!doctype html>
<html data-theme="speakeasy">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css">
<link rel="stylesheet" href="file://${ROOT}/themes/speakeasy.css">
<link rel="stylesheet" href="file://${ROOT}/themes/wabi-sabi.css">
<style>
  body { width: 320px; margin: 0; padding: 12px; box-sizing: border-box; background: var(--bg); color: var(--text); }
</style>
</head>
<body>
<div id="preview" class="compose-preview"></div>
<div id="reply" class="reply-target-body"></div>
<div id="live"></div>
<script src="file://${ROOT}/i18n.js"></script>
<script src="file://${ROOT}/qrcode-generator.js"></script>
<script src="file://${ROOT}/qr.js"></script>
<script src="file://${ROOT}/composer-core.js"></script>
<script>
(async () => {
  const F = ${fixtures};
  const out = {};
  const copied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (txt) => { copied.push(txt); return Promise.resolve(); } },
  });

  const composer = window.SidecarCore.installComposer({
    NT: { nip19: { decode: () => null } },
    call: () => Promise.resolve({}),
    query: () => Promise.resolve({ events: [] }),
    relaysFor: () => [],
    profileFor: () => null,
    putProfile: () => {},
  });

  // 1. Composer preview with active invoice, expired invoice, corrupt fallback, and fenced invoice.
  const preview = document.getElementById('preview');
  const note = [
    'Chip in for dinner:',
    '',
    'lightning:' + F.ACTIVE_INV,
    '',
    F.EXPIRED_INV,
    '',
    'Corrupt: ' + F.CORRUPT_INV,
    '',
    '\`\`\`',
    F.ACTIVE_INV,
    '\`\`\`',
  ].join('\\n');
  composer.renderNotePreview(preview, note);

  const cards = [...preview.querySelectorAll('.ln-card')];
  out.cardCount = cards.length;
  out.codeBlocks = preview.querySelectorAll('pre.note-code').length;
  out.invalidCount = preview.querySelectorAll('.ln-invalid').length;
  out.invalidText = preview.querySelector('.ln-invalid')?.textContent || '';

  const active = cards[0];
  const expired = cards[1];
  out.active = {
    expiredClass: active.classList.contains('ln-expired'),
    title: active.querySelector('.ln-title')?.textContent.trim(),
    badge: active.querySelector('.ln-badge')?.textContent || null,
    expiryBadgeClass: active.querySelector('.ln-badge')?.classList.contains('ln-badge--expiry') || false,
    actionClasses: [...active.querySelectorAll('.ln-actions > button')].map((b) => b.classList[0]),
    amount: active.querySelector('.ln-amount')?.textContent.trim(),
    description: active.querySelector('.ln-description')?.textContent.trim(),
    payText: active.querySelector('.ln-pay-btn')?.textContent.trim(),
    payDisabled: active.querySelector('.ln-pay-btn')?.disabled,
    payPreviewClass: active.querySelector('.ln-pay-btn')?.classList.contains('ln-pay-btn--preview'),
  };
  out.expired = {
    expiredClass: expired.classList.contains('ln-expired'),
    badge: expired.querySelector('.ln-badge--expired')?.textContent.trim(),
    amount: expired.querySelector('.ln-amount')?.textContent.trim(),
    amountDimmed: expired.querySelector('.ln-amount')?.classList.contains('ln-amount--expired'),
    payText: expired.querySelector('.ln-pay-btn')?.textContent.trim(),
    payDisabled: expired.querySelector('.ln-pay-btn')?.disabled,
    payDisabledClass: expired.querySelector('.ln-pay-btn')?.classList.contains('ln-pay-btn--disabled'),
  };

  // 2. Copy button copies bare invoice (without lightning: prefix) and flips to check.
  const copyBtn = active.querySelectorAll('.ln-icon-btn')[0];
  copyBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  out.copied = copied.slice();
  out.copyOk = copyBtn.classList.contains('ok');

  // 3. QR button toggles inline QR and draws real black+white modules onto the 192x192 canvas.
  const qrBtn = active.querySelectorAll('.ln-icon-btn')[1];
  const qrInline = active.querySelector('.ln-qr-inline');
  out.qrHiddenInitially = qrInline.classList.contains('hidden');
  qrBtn.click();
  out.qrOpenAfterClick = !qrInline.classList.contains('hidden');
  out.qrBtnActive = qrBtn.classList.contains('ln-icon-btn--active');
  const canvas = active.querySelector('.ln-qr-canvas');
  const ctx = canvas.getContext('2d');
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let dark = 0, light = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] < 32) dark++;
    else if (pixels[i] > 220) light++;
  }
  out.qrPixels = { width: canvas.width, height: canvas.height, dark, light };

  // 4. Layout overflow check across dark (speakeasy), light (wabi-sabi), and RTL at 320px width.
  const checkOverflow = () => {
    const r = active.getBoundingClientRect();
    const pr = preview.getBoundingClientRect();
    return document.body.scrollWidth <= 320 && r.right <= pr.right + 1 && r.left >= pr.left - 1;
  };
  out.overflowDark = !checkOverflow();
  document.documentElement.setAttribute('data-theme', 'wabi-sabi');
  out.overflowLight = !checkOverflow();
  document.documentElement.setAttribute('dir', 'rtl');
  out.overflowRtl = !checkOverflow();
  document.documentElement.removeAttribute('dir');
  document.documentElement.setAttribute('data-theme', 'speakeasy');

  // Toggle QR back closed.
  qrBtn.click();
  out.qrClosedAfterSecondClick = qrInline.classList.contains('hidden');

  // 5. renderNoteText (reply target / quoted note) renders amountless invoice card without maxLen eating it.
  const reply = document.getElementById('reply');
  composer.renderNoteText(reply, 'Donate:\\n' + F.AMOUNTLESS_EXPIRED, 240);
  out.replyAmount = reply.querySelector('.ln-amount')?.textContent.trim();
  out.replyDesc = reply.querySelector('.ln-description')?.textContent.trim();

  // 6. Live onPay callback transition: Pay -> Paying… -> ✓ Paid + Paid ✓ badge.
  const live = document.getElementById('live');
  let resolvePay;
  const liveCard = window.SidecarCore.lightningInvoiceEl(F.ACTIVE_INV, F.ACTIVE_INV, {
    now: F.FUTURE_NOW,
    onPay: () => new Promise((r) => { resolvePay = r; }),
  });
  live.append(liveCard);
  const livePayBtn = liveCard.querySelector('.ln-pay-btn');
  out.liveBefore = { disabled: livePayBtn.disabled, text: livePayBtn.textContent.trim() };
  livePayBtn.click();
  out.livePaying = { disabled: livePayBtn.disabled, text: livePayBtn.textContent.trim(), spinner: !!livePayBtn.querySelector('.ln-spinner') };
  resolvePay({ success: true });
  await new Promise((r) => setTimeout(r, 20));
  out.livePaid = {
    disabled: livePayBtn.disabled,
    text: livePayBtn.textContent.trim(),
    badge: liveCard.querySelector('.ln-badge--paid')?.textContent.trim(),
  };

  const pre = document.createElement('pre');
  pre.id = 'result';
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
})();
</script>
</body>
</html>`;
}

test('Lightning invoice preview cards render, copy, toggle QR, handle onPay, and fit 320px dark/light/RTL in Chromium', { skip: !CHROME && 'Chrome/Chromium not found' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-ln-preview-'));
  const htmlPath = path.join(dir, 'test.html');
  fs.writeFileSync(htmlPath, buildPage());
  try {
    const res = spawnSync(CHROME, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--window-size=320,900',
      '--virtual-time-budget=2000',
      '--dump-dom',
      'file://' + htmlPath,
    ], { encoding: 'utf8', timeout: 20000 });
    assert.equal(res.status, 0, res.stderr || 'Chrome exited non-zero');
    const m = res.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/);
    assert.ok(m, 'result payload missing from DOM dump');
    const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));

    assert.equal(out.cardCount, 2, 'active + expired invoices render as cards');
    assert.equal(out.codeBlocks, 1, 'fenced invoice stays a code block');
    assert.equal(out.invalidCount, 1, 'corrupt invoice renders raw fallback');
    assert.equal(out.invalidText, CORRUPT_INV);

    assert.equal(out.active.expiredClass, false);
    assert.equal(out.active.title, 'Lightning Invoice');
    assert.equal(out.active.expiryBadgeClass, true);
    assert.equal(out.active.badge, 'Expires in 1 h');
    assert.deepEqual(out.active.actionClasses, ['ln-pay-btn', 'ln-icon-btn', 'ln-icon-btn']);
    assert.equal(out.active.amount, '21,000 sats');
    assert.equal(out.active.description, 'Sourdough pizza night');
    assert.equal(out.active.payText, 'Pay');
    assert.equal(out.active.payDisabled, true);
    assert.equal(out.active.payPreviewClass, true);

    assert.equal(out.expired.expiredClass, true);
    assert.equal(out.expired.badge, 'Expired');
    assert.equal(out.expired.amount, '500 sats');
    assert.equal(out.expired.amountDimmed, true);
    assert.equal(out.expired.payText, 'Expired');
    assert.equal(out.expired.payDisabled, true);
    assert.equal(out.expired.payDisabledClass, true);

    assert.deepEqual(out.copied, [ACTIVE_INV], 'Copy copies bare invoice without lightning: prefix');
    assert.equal(out.copyOk, true);

    assert.equal(out.qrHiddenInitially, true);
    assert.equal(out.qrOpenAfterClick, true);
    assert.equal(out.qrBtnActive, true);
    assert.equal(out.qrPixels.width, 192);
    assert.equal(out.qrPixels.height, 192);
    assert.ok(out.qrPixels.dark > 2000 && out.qrPixels.light > 2000, 'QR canvas contains real dark and light modules');
    assert.equal(out.qrClosedAfterSecondClick, true);

    assert.equal(out.overflowDark, false, 'zero horizontal overflow at 320px dark');
    assert.equal(out.overflowLight, false, 'zero horizontal overflow at 320px light (wabi-sabi)');
    assert.equal(out.overflowRtl, false, 'zero horizontal overflow at 320px RTL');

    assert.equal(out.replyAmount, 'Any amount');
    assert.equal(out.replyDesc, 'Please consider supporting this project');

    assert.equal(out.liveBefore.disabled, false);
    assert.equal(out.liveBefore.text, 'Pay');
    assert.equal(out.livePaying.disabled, true);
    assert.equal(out.livePaying.text, 'Paying…');
    assert.equal(out.livePaying.spinner, true);
    assert.equal(out.livePaid.disabled, true);
    assert.equal(out.livePaid.text, '✓ Paid');
    assert.equal(out.livePaid.badge, 'Paid ✓');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function liftBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, 'Missing start marker: ' + startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, 'Missing end marker: ' + endMarker);
  return src.slice(start, end);
}

function buildBellPage() {
  const panelSrc = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const lifted = [
    liftBetween(panelSrc, '  function satsInput(', '  const isLnInvoice'),
    liftBetween(panelSrc, '  const LARGE_SEND_SATS =', '  function clampLargeSendSats'),
    liftBetween(panelSrc, '  const PAY_CHECK_FOR_MS =', '  let walletRenderSeq'),
    liftBetween(panelSrc, '  function cleanSnippet(', '  // ---- mute matching'),
    liftBetween(panelSrc, '    function isAlreadyPaidError(', '    openModal((modal) => {'),
  ].join('\n');
  const SMALL_INV = createInvoice({ sats: 69, description: 'Invoices are still cool', expirySeconds: 3600, now: FUTURE_NOW, seed: 7 });
  const LARGE_INV = createInvoice({ sats: 10000, description: 'Big bell zap', expirySeconds: 3600, now: FUTURE_NOW, seed: 8 });
  const PAID_ELSEWHERE_INV = createInvoice({ sats: 69, description: 'Already settled', expirySeconds: 3600, now: FUTURE_NOW, seed: 9 });
  const fixtures = JSON.stringify({ SMALL_INV, LARGE_INV, PAID_ELSEWHERE_INV });

  return `<!doctype html>
<html data-theme="speakeasy">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/styles.css">
<link rel="stylesheet" href="file://${ROOT}/themes/speakeasy.css">
<link rel="stylesheet" href="file://${ROOT}/themes/wabi-sabi.css">
<link rel="stylesheet" href="file://${ROOT}/themes/werkstatte.css">
<style>
  body { width: 320px; margin: 0; padding: 0; box-sizing: border-box; background: var(--bg); color: var(--text); }
  #modal { width: 320px; padding: 12px; box-sizing: border-box; }
</style>
</head>
<body>
<div id="modal"></div>
<script src="file://${ROOT}/i18n.js"></script>
<script src="file://${ROOT}/qrcode-generator.js"></script>
<script src="file://${ROOT}/qr.js"></script>
<script src="file://${ROOT}/composer-core.js"></script>
<script>
(async () => {
  const F = ${fixtures};
  const h = window.SidecarCore.h;
  const t = (s, vars) => (vars ? s.replace(/\\{\\{(\\w+)\\}\\}/g, (_, k) => String(vars[k])) : s);
  const tSec = t;
  const tn = (a, b, n) => (n === 1 ? a : b).replace('{{count}}', Number(n).toLocaleString('en-US'));
  const fmtSats = (n) => Number(n).toLocaleString('en-US');
  const fmtFeeMsat = (m) => Math.round(m / 1000) + ' sat';
  const MAX_SATS = 99999999;
  const MAX_PAY_SATS = 21000000;
  let largeSendSats = 5000;
  const overPayLimitText = () => 'Over Sidecar limit.';
  const IMG_RE = /never-img/g;
  const AV_RE = /never-av/g;
  const NT = { nip19: { decode: () => { throw new Error('unused'); } } };
  const notifProfileName = () => null;
  const state = { activePubkey: 'me'.repeat(32) };
  const zapSender = (ev) => ev && ev.pubkey;
  const zapRecipientProfile = async () => ({ profile: { lud16: 'alice@getalby.com' }, answered: true });
  const lnAddressParams = async () => ({ zappable: true, minSats: 1, maxSats: 1000000 });
  const zapAmountRefusal = () => '';
  const zapRequests = [];
  const zapInvoice = async (args) => { zapRequests.push({ eventId: args.event && args.event.id, msats: args.msats }); return 'lnbc690n1browserzap'; };
  const markNoteZap = () => {};

  const nwc = null, nwcConn = null; // the stand-in wallet is not the panel's own connection
  const paidStore = new Map();
  const paidCalls = [];
  const flights = [];
  const paidHere = async (inv) => paidStore.get(inv.toLowerCase()) || null;
  const savePayMeta = async (inv, meta) => { paidStore.set(inv.toLowerCase(), meta); };
  const ensureNwc = async () => ({
    payInvoice: async (inv, amountMsat) => {
      paidCalls.push({ inv, amountMsat: amountMsat ?? null });
      if (inv === F.PAID_ELSEWHERE_INV) {
        throw Object.assign(new Error('Invoice already paid or canceled.'), { walletDenied: true });
      }
      return { fees_paid: 1000 };
    },
  });
  const beginPaymentFlight = (label) => {
    const f = { label, settled: null, settle: (ok, msg, err) => { f.settled = { ok, msg, err }; } };
    flights.push(f);
    return f;
  };
  const surfacePaymentFailure = () => {};
  const lightningStrike = () => {};
  const renderWallet = () => {};
  const accountWallet = { check() {}, paint() {} };

  ${lifted}

  const modal = document.getElementById('modal');
  let anchorClicks = 0;
  const makeRow = (noteContent, noteEv) => {
    const row = h('a', { className: 'notif-item notif-clickable', href: '#note' });
    row.addEventListener('click', (e) => { e.preventDefault(); anchorClicks++; });
    const cleaned = cleanSnippet(noteContent);
    if (cleaned) row.append(h('p', { className: 'notif-content', textContent: cleaned }));
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    const wrap = buildNotifInvoices(noteContent, stop, noteEv);
    if (wrap) row.append(wrap);
    modal.append(row);
    return row;
  };

  const smallRow = makeRow('Invoices are still cool 👌\\n' + F.SMALL_INV);
  const largeRow = makeRow('Big one\\n' + F.LARGE_INV);
  const fallbackEv = { id: 'fb'.repeat(32), pubkey: 'aa'.repeat(32), kind: 1, content: F.PAID_ELSEWHERE_INV, tags: [] };
  const fallbackRow = makeRow('Try paying this\\n' + F.PAID_ELSEWHERE_INV, fallbackEv);

  const out = {};
  out.smallSnippet = smallRow.querySelector('.notif-content').textContent;
  out.smallAmount = smallRow.querySelector('.ln-amount').textContent.trim();

  // Check overflow across dark, light, RTL, and Werkstätte square theme at 320px.
  const measureOverflow = () => {
    const mb = modal.getBoundingClientRect();
    if (document.body.scrollWidth > 320 || modal.scrollWidth > 320) return true;
    for (const card of modal.querySelectorAll('.ln-card')) {
      const cb = card.getBoundingClientRect();
      if (card.scrollWidth > card.clientWidth + 1 || cb.left < mb.left - 1 || cb.right > mb.right + 1) return true;
    }
    return false;
  };
  out.overflowDark = measureOverflow();
  document.documentElement.setAttribute('data-theme', 'wabi-sabi');
  out.overflowLight = measureOverflow();
  document.documentElement.setAttribute('dir', 'rtl');
  out.overflowRtl = measureOverflow();
  document.documentElement.setAttribute('dir', 'ltr');
  document.documentElement.setAttribute('data-theme', 'werkstatte');
  out.overflowWerkstatte = measureOverflow();
  document.documentElement.setAttribute('data-theme', 'speakeasy');

  // Clicking the card body, amount, QR button, and Pay button must NEVER trigger the parent <a> row.
  smallRow.querySelector('.ln-card').click();
  smallRow.querySelector('.ln-amount').click();
  smallRow.querySelector('.ln-actions .ln-icon-btn:last-child').click();
  out.smallQrOpen = !smallRow.querySelector('.ln-qr-inline').classList.contains('hidden');
  smallRow.querySelector('.ln-pay-btn').click();
  await new Promise((r) => setTimeout(r, 30));

  out.smallPaid = {
    disabled: smallRow.querySelector('.ln-pay-btn').disabled,
    text: smallRow.querySelector('.ln-pay-btn').textContent.trim(),
    badge: smallRow.querySelector('.ln-badge--paid')?.textContent.trim(),
  };

  // Large invoice starts on Confirm (secondary), arms on first click, pays on second.
  const largeBtn = largeRow.querySelector('.ln-pay-btn');
  out.largeBefore = { text: largeBtn.textContent.trim(), secondary: largeBtn.classList.contains('secondary') };
  largeBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  out.largeArmed = { text: largeBtn.textContent.trim(), primary: largeBtn.classList.contains('primary'), paidCount: paidCalls.length };
  await new Promise((r) => setTimeout(r, LARGE_SEND_SOONEST_MS)); // sooner is a double click, which pays nothing
  largeBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  out.largePaid = {
    disabled: largeBtn.disabled,
    text: largeBtn.textContent.trim(),
    badge: largeRow.querySelector('.ln-badge--paid')?.textContent.trim(),
    paidCount: paidCalls.length,
  };

  // Already-paid invoice shows short error + Zap 69 sats instead button with zero overflow, then zaps the note.
  fallbackRow.querySelector('.ln-pay-btn').click();
  await new Promise((r) => setTimeout(r, 30));
  const zapFallbackBtn = fallbackRow.querySelector('.ln-zap-fallback');
  out.fallbackShown = {
    error: fallbackRow.querySelector('.ln-error').textContent.trim(),
    visible: !fallbackRow.querySelector('.ln-fallback').classList.contains('hidden'),
    btnText: zapFallbackBtn.textContent.trim(),
    overflow: measureOverflow(),
  };
  zapFallbackBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  out.fallbackZapped = {
    hidden: fallbackRow.querySelector('.ln-fallback').classList.contains('hidden'),
    badge: fallbackRow.querySelector('.ln-badge--paid')?.textContent.trim(),
    payText: fallbackRow.querySelector('.ln-pay-btn').textContent.trim(),
    zapRequests,
  };

  out.anchorClicks = anchorClicks;
  out.flightCount = flights.length;

  const pre = document.createElement('pre');
  pre.id = 'result';
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
})();
</script>
</body>
</html>`;
}

test('Notification bell invoice cards pay cleanly in Chromium without triggering row anchor or overflowing 320px', { skip: !CHROME && 'Chrome/Chromium not found' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-ln-bell-'));
  const htmlPath = path.join(dir, 'test.html');
  fs.writeFileSync(htmlPath, buildBellPage());
  try {
    const res = spawnSync(CHROME, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--window-size=320,900',
      '--virtual-time-budget=2000',
      '--dump-dom',
      'file://' + htmlPath,
    ], { encoding: 'utf8', timeout: 20000 });
    assert.equal(res.status, 0, res.stderr || 'Chrome exited non-zero');
    const m = res.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/);
    assert.ok(m, 'result payload missing from DOM dump');
    const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));

    assert.equal(out.smallSnippet, 'Invoices are still cool 👌');
    assert.equal(out.smallAmount, '69 sats');
    assert.equal(out.smallQrOpen, true);
    assert.equal(out.smallPaid.disabled, true);
    assert.equal(out.smallPaid.text, '✓ Paid');
    assert.equal(out.smallPaid.badge, 'Paid ✓');

    assert.equal(out.largeBefore.text, 'Confirm');
    assert.equal(out.largeBefore.secondary, true);
    assert.equal(out.largeArmed.text, 'Pay');
    assert.equal(out.largeArmed.primary, true);
    assert.equal(out.largeArmed.paidCount, 1);
    assert.equal(out.largePaid.disabled, true);
    assert.equal(out.largePaid.text, '✓ Paid');
    assert.equal(out.largePaid.badge, 'Paid ✓');
    assert.equal(out.largePaid.paidCount, 2);

    assert.equal(out.fallbackShown.error, 'Invoice already paid or canceled.');
    assert.equal(out.fallbackShown.visible, true);
    assert.equal(out.fallbackShown.btnText, 'Zap 69 sats instead');
    assert.equal(out.fallbackShown.overflow, false, 'zero overflow with Zap instead button visible at 320px');
    assert.equal(out.fallbackZapped.hidden, true);
    assert.equal(out.fallbackZapped.badge, 'Zapped ✓');
    assert.equal(out.fallbackZapped.payText, '✓ Zapped');
    assert.deepEqual(out.fallbackZapped.zapRequests, [{ eventId: 'fb'.repeat(32), msats: 69000 }]);

    assert.equal(out.anchorClicks, 0, 'no click inside the invoice card ever bubbled to the parent <a> row');
    assert.equal(out.flightCount, 4);
    assert.equal(out.overflowDark, false, 'zero overflow at 320px dark');
    assert.equal(out.overflowLight, false, 'zero overflow at 320px light');
    assert.equal(out.overflowRtl, false, 'zero overflow at 320px RTL');
    assert.equal(out.overflowWerkstatte, false, 'zero overflow at 320px Werkstätte');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
