'use strict';
// A wallet that never answers, against the real extension: the Send sheet asks it what became of
// the payment and says what it could learn. About 45 seconds each, the wallet's own timeout.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME } = require('./helpers/real-extension');
const { pretendWallet, invoice } = require('./helpers/wallet');

for (const settled of [false, true]) {
  test(settled ? 'A PAYMENT WHOSE ANSWER WAS LOST IS FOUND TO BE PAID' : 'SILENCE IS SAID AS SILENCE, NOT AS A FAILED PAYMENT', { skip: CHROME ? false : 'no Chrome found', timeout: 120000 }, async (t) => {
    const w = pretendWallet('31'.repeat(32), { behave: async () => 'silent' });
    w.settled = settled;
    let x;
    try { x = await startExtension({ relayOptions: { onEvent: (ev, r) => w.onEvent(ev, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
    try {
      await x.message({ type: 'SIDECAR_SET_NWC', pubkey: x.me, connection: w.connection(x.relay.url, '32'.repeat(32)) });
      await x.reload();
      await x.evaluate(`document.querySelector('.tab[data-tab="wallet"]').click()`);
      const SEND = `[...document.querySelectorAll('#tab-wallet button')].find((b) => b.textContent.trim() === 'Send' && !b.disabled)`;
      await x.waitFor(`!!(${SEND})`, 15000);
      await x.evaluate(`(${SEND}).click()`);
      await x.waitFor(`!!document.querySelector('#modal textarea, #modal input')`, 8000);
      await x.evaluate(`(() => { const i = document.querySelector('#modal textarea, #modal input'); i.value = ${JSON.stringify(invoice(21))}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => /^Pay|^Send/.test(b.textContent.trim())).click()`);
      await x.waitFor(`document.getElementById('payment-status-line').textContent === ${JSON.stringify(settled ? 'Sent 21 sats' : 'No answer from the wallet')}`, 60000)
        .catch(async () => assert.fail('the bar reads: ' + await x.evaluate(`document.getElementById('payment-status').textContent + ' | ' + document.getElementById('modal').textContent`)));
      if (!settled) assert.match(await x.evaluate(`document.getElementById('payment-status-sub').textContent`), /may have gone through/);
      if (process.env.PAY_SHOTS) await x.screenshot(process.env.PAY_SHOTS + '/pay-' + (settled ? 'found' : 'silent') + '.png');
      assert.equal(w.paid.length, 1, 'sent more than once');
      assert.deepEqual(x.errors, []);
    } finally { x.close(); }
  });
}
