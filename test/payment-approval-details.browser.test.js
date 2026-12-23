'use strict';

// Real-extension browser tests for payment approval card details on BOTH surfaces
// (side panel and popup window):
//   1. Plain invoice with UTF-8 description (d) + explicit payee node (n) + Show/Hide invoice
//   2. Hash-only invoice (h, no zap) -> "Hidden in invoice (hash only)"
//   3. Bare invoice (neither d nor h) -> "Not included in invoice"
//   4. Matched NIP-57 zap (kind:9734 -> h-only invoice) -> To row with recipient, no hidden-memo noise
//   5. Background-tab WebLN sendPayment -> "From a tab that isn't in view. Show tab"

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 300000 };

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bytesToWords(bytes) {
  const words = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; words.push((acc >>> bits) & 31); }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  return words;
}
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function encodeTag(tag, words) {
  return [tag, (words.length >> 5) & 31, words.length & 31, ...words];
}
function makeInvoice({ hrp = 'lnbc50u', description = '', descriptionHash = false, payeeHex = '' } = {}) {
  const data = [1, 0, 0, 0, 0, 0, 0];
  data.push(...encodeTag(1, bytesToWords(new Uint8Array(32).fill(0x5a))));
  if (description) data.push(...encodeTag(13, bytesToWords(new TextEncoder().encode(description))));
  if (descriptionHash) data.push(...encodeTag(23, bytesToWords(new Uint8Array(32).fill(0x9b))));
  if (payeeHex) data.push(...encodeTag(19, bytesToWords(hexToBytes(payeeHex))));
  for (let i = 0; i < 104 + 6; i++) data.push(0);
  return hrp + '1' + data.map((w) => CHARSET[w]).join('');
}

async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

const readCard = (root, hostTabId, payDisableId) => `(() => {
  const box = document.querySelector(${JSON.stringify(root)});
  if (!box || !box.querySelector('.pay-amount')) return null;
  const rows = [...box.querySelectorAll('.row')].map((r) => ({
    label: r.children[0] ? r.children[0].textContent.trim() : '',
    value: r.children[1] ? r.children[1].textContent.trim() : '',
    muted: r.classList.contains('muted-val'),
  }));
  const toggle = box.querySelector('.pay-invoice-toggle');
  const invBox = box.querySelector('.pay-invoice-box');
  const raw = box.querySelector('.pay-invoice-raw');
  const copy = box.querySelector('.pay-invoice-copy');
  const hostTab = document.getElementById(${JSON.stringify(hostTabId)});
  const payDisable = document.getElementById(${JSON.stringify(payDisableId)});
  const cardOverflow = box.scrollWidth > box.clientWidth + 1;
  return {
    rows,
    hasToggle: !!toggle,
    toggleText: toggle ? toggle.textContent.trim() : '',
    invHiddenBefore: invBox ? invBox.classList.contains('hidden') : null,
    rawText: raw ? raw.textContent.trim() : '',
    hasCopy: !!copy,
    hostTabVisible: !!hostTab && !hostTab.classList.contains('hidden'),
    payDisableVisible: !!payDisable && !payDisable.classList.contains('hidden'),
    cardOverflow,
  };
})()`;

async function inspectBoth(x) {
  const panel = await until(() => x.evaluate(readCard('#approval-preview', 'approval-host-tab', 'approval-pay-disable')));
  // Click Show invoice in panel and verify expand/collapse
  const panelAfterToggle = await x.evaluate(`(() => {
    const t = document.querySelector('#approval-preview .pay-invoice-toggle');
    if (!t) return null;
    t.click();
    const box = document.querySelector('#approval-preview .pay-invoice-box');
    return {
      toggleText: t.textContent.trim(),
      expanded: t.getAttribute('aria-expanded'),
      invHidden: box.classList.contains('hidden'),
      overflow: document.querySelector('#approval-preview').scrollWidth > document.querySelector('#approval-preview').clientWidth + 1,
    };
  })()`);
  const pending = (await x.message({ type: 'SIDECAR_GET_PENDING' })).result;
  const popupPage = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${pending.head.id}`);
  await popupPage.viewport({ width: 360, height: 640, scale: 1 });
  const popup = await until(() => popupPage.evaluate(readCard('#preview', 'host-tab', 'pay-disable')));
  const popupAfterToggle = await popupPage.evaluate(`(() => {
    const t = document.querySelector('#preview .pay-invoice-toggle');
    if (!t) return null;
    t.click();
    const box = document.querySelector('#preview .pay-invoice-box');
    return {
      toggleText: t.textContent.trim(),
      expanded: t.getAttribute('aria-expanded'),
      invHidden: box.classList.contains('hidden'),
      overflow: document.querySelector('#preview').scrollWidth > document.querySelector('#preview').clientWidth + 1,
    };
  })()`);
  await popupPage.close().catch(() => {});
  return { panel, panelAfterToggle, popup, popupAfterToggle };
}

async function waitForPaymentCard(x) {
  for (let i = 0; i < 5; i++) {
    await x.waitFor(`(() => { const v = document.getElementById('view-approval'); return !!v && !v.classList.contains('hidden'); })()`, 10000);
    if (await x.evaluate(`!!document.querySelector('#approval-preview .pay-amount')`)) return;
    await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
    await x.evaluate(`document.getElementById('approval-allow').click()`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('payment approval card did not appear');
}

async function withHarness(fn) {
  const site = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    r.end('<!doctype html><title>pay-lab</title><p>pay-lab</p>');
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const x = await startExtension({});
  try {
    await x.reload();
    await x.message({
      type: 'SIDECAR_SET_NWC',
      pubkey: x.me,
      connection: 'nostr+walletconnect://' + 'ab'.repeat(32) + '?relay=' + encodeURIComponent(x.relay.url) + '&secret=' + 'cd'.repeat(32),
    });
    const url = `http://127.0.0.1:${site.address().port}/`;
    const page = await x.openPage(url);
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.webln && window.nostr) { clearInterval(t); r(true); } }, 50); })');
    return await fn({ x, page, url });
  } finally {
    x.close();
    site.close();
  }
}

test('payment card shows decoded memo, payee node, and collapsible raw invoice on both surfaces', opts, async (t) => {
  const payee = '02a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff01';
  const memo = 'Primal Pro monthly renewal — order #4821';
  const inv = makeInvoice({ description: memo, payeeHex: payee });
  let r;
  try {
    r = await withHarness(async ({ x, page }) => {
      await page.evaluate(`window.webln.enable().then(() => window.webln.sendPayment(${JSON.stringify(inv)})).then(() => 0, () => 0)`, { wait: false });
      await waitForPaymentCard(x);
      const res = await inspectBoth(x);
      await x.evaluate(`document.getElementById('approval-reject').click()`);
      return { ...res, errors: x.errors.slice() };
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

  for (const [where, s, after] of [
    ['panel', r.panel, r.panelAfterToggle],
    ['popup', r.popup, r.popupAfterToggle],
  ]) {
    assert.deepEqual(s.rows, [
      { label: 'Node', value: '02a1b2c3d4…ddeeff01', muted: false },
      { label: 'Memo', value: memo, muted: false },
    ], where);
    assert.equal(s.hasToggle, true, where);
    assert.equal(s.toggleText, 'Show invoice', where);
    assert.equal(s.invHiddenBefore, true, where);
    assert.equal(s.rawText, inv, where);
    assert.equal(s.hasCopy, true, where);
    assert.equal(s.payDisableVisible, true, where);
    assert.equal(s.cardOverflow, false, where);
    assert.equal(after.toggleText, 'Hide invoice', where);
    assert.equal(after.expanded, 'true', where);
    assert.equal(after.invHidden, false, where);
    assert.equal(after.overflow, false, where);
  }
  assert.deepEqual(r.errors, []);
});

test('hash-only and bare invoices explicitly explain why Memo is missing', opts, async (t) => {
  const hashOnly = makeInvoice({ descriptionHash: true });
  const bare = makeInvoice({});
  let r;
  try {
    r = await withHarness(async ({ x, page }) => {
      await page.evaluate(`window.webln.enable().then(() => window.webln.sendPayment(${JSON.stringify(hashOnly)})).then(() => 0, () => 0)`, { wait: false });
      await waitForPaymentCard(x);
      const hashRes = await inspectBoth(x);
      await x.evaluate(`document.getElementById('approval-reject').click()`);
      await until(() => x.evaluate(`document.getElementById('view-approval').classList.contains('hidden')`));

      await page.evaluate(`window.webln.sendPayment(${JSON.stringify(bare)}).then(() => 0, () => 0)`, { wait: false });
      await waitForPaymentCard(x);
      const bareRes = await inspectBoth(x);
      await x.evaluate(`document.getElementById('approval-reject').click()`);
      return { hashRes, bareRes, errors: x.errors.slice() };
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

  for (const [where, s] of [['panel', r.hashRes.panel], ['popup', r.hashRes.popup]]) {
    assert.deepEqual(s.rows, [
      { label: 'Memo', value: 'Hidden in invoice (hash only)', muted: true },
    ], where);
  }
  for (const [where, s] of [['panel', r.bareRes.panel], ['popup', r.bareRes.popup]]) {
    assert.deepEqual(s.rows, [
      { label: 'Memo', value: 'Not included in invoice', muted: true },
    ], where);
  }
  assert.deepEqual(r.errors, []);
});

test('matched NIP-57 zap shows To recipient on both surfaces without redundant missing-memo text', opts, async (t) => {
  const recipient = '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d';
  const inv = makeInvoice({ descriptionHash: true });
  let r;
  try {
    r = await withHarness(async ({ x, page }) => {
      // Trigger kind:9734 signEvent, approve it, then send the matching 5,000-sat invoice.
      const signPromise = page.evaluate(`window.nostr.signEvent({
        kind: 9734,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', ${JSON.stringify(recipient)}], ['amount', '5000000']],
        content: ''
      })`, { wait: true });
      await x.waitFor(`(() => { const v = document.getElementById('view-approval'); return !!v && !v.classList.contains('hidden'); })()`, 10000);
      await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
      await x.evaluate(`document.getElementById('approval-allow').click()`);
      await signPromise;

      await page.evaluate(`window.webln.enable().then(() => window.webln.sendPayment(${JSON.stringify(inv)})).then(() => 0, () => 0)`, { wait: false });
      await waitForPaymentCard(x);
      const res = await inspectBoth(x);
      await x.evaluate(`document.getElementById('approval-reject').click()`);
      return { ...res, errors: x.errors.slice() };
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

  for (const [where, s] of [['panel', r.panel], ['popup', r.popup]]) {
    assert.equal(s.rows.length, 1, where + ': ' + JSON.stringify(s.rows));
    assert.equal(s.rows[0].label, 'To', where);
    assert.match(s.rows[0].value, /npub1/, where);
  }
  assert.deepEqual(r.errors, []);
});

test('background-tab webln.sendPayment surfaces the hidden-tab banner on both surfaces', opts, async (t) => {
  const inv = makeInvoice({ descriptionHash: true });
  let r;
  try {
    r = await withHarness(async ({ x, page }) => {
      // Open a second tab in the same window so the first tab is no longer active/in view.
      const otherTab = await x.openPage('about:blank');
      await page.evaluate(`window.webln.enable().then(() => window.webln.sendPayment(${JSON.stringify(inv)})).then(() => 0, () => 0)`, { wait: false });
      await waitForPaymentCard(x);
      const res = await inspectBoth(x);
      await x.evaluate(`document.getElementById('approval-reject').click()`);
      await otherTab.close().catch(() => {});
      return { ...res, errors: x.errors.slice() };
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

  assert.equal(r.panel.hostTabVisible, true, 'panel should show hidden-tab banner');
  assert.equal(r.popup.hostTabVisible, true, 'popup should show hidden-tab banner');
  assert.deepEqual(r.errors, []);
});

test('Disable invoices on this site silences WebLN, keeps Nostr signing working, and re-enables from Activity', opts, async (t) => {
  const inv = makeInvoice({ descriptionHash: true });
  let r;
  try {
    r = await withHarness(async ({ x, page }) => {
      // 1. Trigger a payment prompt and click "Disable invoices on this site."
      const firstErrPromise = page.evaluate(`window.webln.enable().then(() => window.webln.sendPayment(${JSON.stringify(inv)})).then(() => 'paid', (e) => String(e && e.message || e))`, { wait: true });
      await waitForPaymentCard(x);
      await x.evaluate(`document.getElementById('approval-pay-disable-btn').click()`);
      const firstErr = await firstErrPromise;
      await until(() => x.evaluate(`document.getElementById('view-approval').classList.contains('hidden')`));

      // 2. Subsequent WebLN payment is blocked immediately without opening an approval card.
      const secondErr = await page.evaluate(`window.webln.sendPayment(${JSON.stringify(inv)}).then(() => 'paid', (e) => String(e && e.message || e))`, { wait: true });
      const pendingAfterBlock = (await x.message({ type: 'SIDECAR_GET_PENDING' })).result;

      // 3. window.nostr.signEvent still works (and does NOT show the disable-invoices link).
      const signPromise = page.evaluate(`window.nostr.signEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'still signing' })`, { wait: true });
      await x.waitFor(`(() => { const v = document.getElementById('view-approval'); return !!v && !v.classList.contains('hidden'); })()`, 10000);
      const payDisableOnSign = await x.evaluate(`!document.getElementById('approval-pay-disable').classList.contains('hidden')`);
      await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
      await x.evaluate(`document.getElementById('approval-allow').click()`);
      const signed = await signPromise;
      await until(() => x.evaluate(`document.getElementById('view-approval').classList.contains('hidden')`));

      // 4. Activity -> Connected sites shows "Invoices disabled" + Re-enable button; clicking it restores prompts.
      await x.evaluate(`document.querySelector('[data-tab="activity"]').click()`);
      const siteBadge = await until(() => x.evaluate(`(() => {
        const el = document.querySelector('#sites-list .site-invoices-off');
        if (!el) return null;
        return { text: el.textContent.trim(), hasBtn: !!el.querySelector('.site-invoices-enable') };
      })()`));
      await x.evaluate(`document.querySelector('#sites-list .site-invoices-enable').click()`);
      await until(() => x.evaluate(`!document.querySelector('#sites-list .site-invoices-off')`));

      // 5. After re-enabling, webln.sendPayment prompts normally again.
      await page.evaluate(`window.webln.sendPayment(${JSON.stringify(inv)}).then(() => 0, () => 0)`, { wait: false });
      await waitForPaymentCard(x);
      const reenabledPrompted = await x.evaluate(`!!document.querySelector('#approval-preview .pay-amount')`);
      await x.evaluate(`document.getElementById('approval-reject').click()`);
      return {
        firstErr,
        secondErr,
        pendingCountAfterBlock: (pendingAfterBlock && pendingAfterBlock.count) || 0,
        payDisableOnSign,
        signedKind: signed && signed.kind,
        siteBadge,
        reenabledPrompted,
        errors: x.errors.slice(),
      };
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

  assert.match(r.firstErr, /disabled/i);
  assert.match(r.secondErr, /disabled/i);
  assert.equal(r.pendingCountAfterBlock, 0);
  assert.equal(r.payDisableOnSign, false);
  assert.equal(r.signedKind, 1);
  assert.equal(r.siteBadge.hasBtn, true);
  assert.match(r.siteBadge.text, /Invoices disabled/);
  assert.equal(r.reenabledPrompted, true);
  assert.deepEqual(r.errors, []);
});

test('Double-confirm payments setting defaults to 5,000 and updates both approval surfaces', opts, async (t) => {
  const inv6000 = makeInvoice({ hrp: 'lnbc60u', description: 'Six thousand sats' });
  const inv1500 = makeInvoice({ hrp: 'lnbc15u', description: 'Fifteen hundred sats' });
  let r;
  try {
    r = await withHarness(async ({ x, page }) => {
      async function readAllowOnBoth(invoice) {
        await page.evaluate(`window.webln.sendPayment(${JSON.stringify(invoice)}).then(() => 0, () => 0)`, { wait: false });
        await waitForPaymentCard(x);
        const panel = await x.evaluate(`(() => {
          const b = document.getElementById('approval-allow');
          return { text: b.textContent.trim(), primary: b.classList.contains('primary'), secondary: b.classList.contains('secondary') };
        })()`);
        const pending = (await x.message({ type: 'SIDECAR_GET_PENDING' })).result;
        const id = pending.head.id;
        const popupPage = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${encodeURIComponent(id)}`);
        const popup = await until(() => popupPage.evaluate(`(() => {
          const b = document.getElementById('allow');
          if (!b || !document.querySelector('#preview .pay-amount')) return null;
          return { text: b.textContent.trim(), primary: b.classList.contains('primary'), secondary: b.classList.contains('secondary') };
        })()`));
        await popupPage.close().catch(() => {});
        await x.evaluate(`document.getElementById('approval-reject').click()`);
        await until(() => x.evaluate(`document.getElementById('view-approval').classList.contains('hidden')`));
        return { panel, popup };
      }

      async function setCutoffInSettings(val) {
        await x.evaluate(`document.getElementById('large-send-sats').value = ''`);
        await x.evaluate(`document.getElementById('settings-btn').click()`);
        const before = await until(() => x.evaluate(`(() => {
          const v = document.getElementById('view-settings');
          if (!v || v.classList.contains('hidden')) return '';
          return document.getElementById('large-send-sats').value;
        })()`));
        if (val != null) {
          await x.evaluate(`(() => {
            const el = document.getElementById('large-send-sats');
            el.value = ${JSON.stringify(String(val))};
            el.dispatchEvent(new Event('change', { bubbles: true }));
          })()`);
          await until(async () => {
            const st = await x.message({ type: 'SIDECAR_GET_SETTINGS' });
            return st && st.result && st.result.largeSendSats === val;
          });
        }
        const after = await x.evaluate(`document.getElementById('large-send-sats').value`);
        await x.evaluate(`document.getElementById('settings-close').click()`);
        await until(() => x.evaluate(`document.getElementById('view-settings').classList.contains('hidden')`));
        return { before, after };
      }

      // Enable WebLN once so subsequent sendPayment calls go straight to the payment card.
      await page.evaluate(`window.webln.enable()`);

      // 1. Default setting is 5000, so 6,000 sats requires double-confirm on both surfaces.
      const defaultField = await setCutoffInSettings(null);
      const atDefault6000 = await readAllowOnBoth(inv6000);

      // 2. Raising to 10,000 lets 6,000 sats pay in a single press.
      const raisedField = await setCutoffInSettings(10000);
      const atRaised6000 = await readAllowOnBoth(inv6000);

      // 3. Lowering to 1,000 makes 1,500 sats require double-confirm.
      const loweredField = await setCutoffInSettings(1000);
      const atLowered1500 = await readAllowOnBoth(inv1500);

      return {
        defaultField,
        atDefault6000,
        raisedField,
        atRaised6000,
        loweredField,
        atLowered1500,
        errors: x.errors.slice(),
      };
    });
  } catch (e) { if (e.skip) return t.skip(e.message); throw e; }

  assert.equal(r.defaultField.before, '5000');
  for (const s of [r.atDefault6000.panel, r.atDefault6000.popup]) {
    assert.equal(s.text, 'Confirm amount above');
    assert.equal(s.secondary, true);
    assert.equal(s.primary, false);
  }
  assert.equal(r.raisedField.after, '10000');
  for (const s of [r.atRaised6000.panel, r.atRaised6000.popup]) {
    assert.equal(s.text, 'Pay 6,000 sats');
    assert.equal(s.primary, true);
    assert.equal(s.secondary, false);
  }
  assert.equal(r.loweredField.after, '1000');
  for (const s of [r.atLowered1500.panel, r.atLowered1500.popup]) {
    assert.equal(s.text, 'Confirm amount above');
    assert.equal(s.secondary, true);
    assert.equal(s.primary, false);
  }
  assert.deepEqual(r.errors, []);
});
