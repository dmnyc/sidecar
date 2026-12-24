'use strict';

// The scroll wheel never changes a number you typed. A type="number" field with the focus counts
// up and down with the wheel, so Sidecar's number fields are digits-only text fields.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startWithSites, sleep } = require('./helpers/sites.js');
const { pretendWallet, invoice } = require('./helpers/wallet.js');

const PASTES = [['5,000', '5000'], ['12.50', '12'], ['12,500 sats', '12500'], ['1.000', '1000'], ['-5', '5'], ['٢٥٠', '250'], ['۲۵۰', '250'], ['२५०', '250'], ['๒๕๐', '250'], ['abc', ''], ['12500', '12500']];

test('no page Sidecar ships has a type="number" field', () => {
  const root = path.join(__dirname, '..');
  const files = fs.readdirSync(root).filter((f) => /\.(html|js)$/.test(f) && f !== 'nostr-tools.js');
  assert.ok(files.includes('prompt.html') && files.includes('memeify.js'));
  assert.deepEqual(files.filter((f) => /type\s*[=:]\s*\\?["']?number\b/.test(fs.readFileSync(path.join(root, f), 'utf8'))), []);
});

test('the daily budget, in the panel and the approval window: the wheel leaves it alone, and it takes digits only', { timeout: 90000 }, async (t) => {
  const w = pretendWallet('0a'.repeat(32));
  let x;
  try { x = await startWithSites({ relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.ok({ type: 'SIDECAR_SET_NWC', pubkey: x.me, connection: w.connection(x.relay.url, '0c'.repeat(32)) });
    const page = await x.openPage('https://one.test/');
    await x.front();
    const login = await x.ask(page, 'window.nostr.getPublicKey()');
    await x.waitFor(`document.getElementById('approval-allow').offsetParent`);
    await sleep(900);
    await x.evaluate(`document.getElementById('approval-allow').click()`);
    assert.ok((await login()).ok);
    const paid = await x.ask(page, `window.webln.enable().then(() => window.webln.sendPayment('${invoice(21)}'))`);
    await x.waitFor(`document.getElementById('approval-budget-amount').offsetParent`);

    const id = (await x.ok({ type: 'SIDECAR_GET_PENDING' })).head.id;
    await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${encodeURIComponent(id)}`);
    const target = async (url) => x.attachTarget((await x.targets()).find((g) => g.type === 'page' && g.url.includes(url)).targetId);
    for (const [url, box, field] of [['prompt.html', 'remember-budget', 'budget-amount'], ['sidepanel.html', 'approval-remember-budget', 'approval-budget-amount']]) {
      const s = await target(url);
      await s.cdp('Page.bringToFront');
      await s.waitFor(`document.getElementById('${field}').offsetParent`);
      const [cx, cy] = await s.evaluate(`(() => { document.getElementById('${box}').click(); const e = document.getElementById('${field}'); e.scrollIntoView({ block: 'center' }); e.focus(); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
      const value = () => s.evaluate(`document.getElementById('${field}').value`);
      assert.equal(await s.evaluate('document.activeElement.id'), field);
      assert.equal(await value(), '5000');
      for (const deltaY of [-120, -120, 120]) await s.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY });
      await sleep(300);
      assert.equal(await value(), '5000', url + ': the wheel changed the budget');
      for (const [put, kept] of PASTES) {
        await s.evaluate(`document.getElementById('${field}').select()`);
        await s.cdp('Input.insertText', { text: put });
        assert.equal(await value(), kept, url + ': ' + put);
      }
      if (process.env.SIDECAR_SHOT_DIR && url === 'prompt.html') fs.writeFileSync(path.join(process.env.SIDECAR_SHOT_DIR, 'budget.png'), Buffer.from((await s.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
    await x.evaluate(`document.getElementById('approval-reject').click()`);
    await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`);

    // Every other number field in the panel: Settings, a budget being edited, Receive.
    const s = await target('sidepanel.html');
    const takes = async (find, name) => {
      await s.waitFor(`!!${find}?.offsetParent`);
      for (const [put, kept] of PASTES) {
        await s.evaluate(`${find}.focus()`); await s.evaluate(`${find}.select()`);
        await s.cdp('Input.insertText', { text: put });
        assert.equal(await s.evaluate(`${find}.value`), kept, name + ': ' + put);
      }
    };
    await x.ok({ type: 'SIDECAR_SET_BUDGET', host: 'one.test', budgetSats: 900, perPaymentSats: 0 });
    await s.evaluate(`document.getElementById('settings-btn').click()`);
    await sleep(1000); // the saved settings are written into the fields as it opens
    await s.evaluate(`document.querySelector('.settings-section[data-section="wallet"] button').click()`);
    await s.waitFor(`document.getElementById('large-send-sats').offsetParent`);
    for (const f of ['large-send-sats', 'default-zap']) await takes(`document.getElementById('${f}')`, f);
    await x.reload();
    await s.evaluate(`document.getElementById('tabbtn-wallet').click()`);
    const edit = `document.querySelector('.wallet-budgets .item [aria-label="Edit budget"], .wallet-budgets .item [title="Edit budget"]')`;
    await s.waitFor('!!' + edit, 20000);
    await s.evaluate(edit + '.click()');
    await takes(`document.querySelector('#modal input')`, 'Edit budget');
    await paid().catch(() => {});
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
