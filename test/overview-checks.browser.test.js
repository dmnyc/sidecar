'use strict';

// ONE MARK, WHERE IT MEANS SOMETHING. In the active account's card, a confirmed Nostr address wears
// its domain's icon, or a check where the domain has none; one the domain denies wears the alert and
// never the icon. The active row, the Lightning address and a backed-up wallet have no check.
// SHOTS=<dir> also draws it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');
const { pretendWallet } = require('./helpers/wallet.js');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 150000 };
const PNG = require('node:fs').readFileSync(path.join(__dirname, '..', 'icons', 'icon32.png'));

test('one mark for a confirmed address, and none that repeats its row', opts, async (t) => {
  let me = '';
  let asked = 0;
  const web = await _internals.startRelay({ tls: _internals.localCert(), http: (req, res) => {
    if (/nostr\.json/.test(req.url)) {
      asked++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ names: { me: /denies/.test(req.headers.host) ? 'e'.repeat(64) : me } }));
    } else if (/plain/.test(req.headers.host)) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); }
  } });
  t.after(() => web.close());
  const w = pretendWallet('0a'.repeat(32));
  let x;
  const hosts = ['icon.test', 'plain.test', 'denies.test'].map((h) => `MAP ${h} 127.0.0.1:${web.port}`).join(', ');
  try { x = await startExtension({ chromeArgs: ['--host-resolver-rules=' + hosts], relayOptions: { onEvent: (e, r) => w.onEvent(e, r) } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  me = x.me;
  const uri = w.connection(x.relay.url, '0c'.repeat(32));
  await x.message({ type: 'SIDECAR_SET_NWC', pubkey: me, uri, nwc: uri, connection: uri });
  const tab = (n) => x.evaluate(`document.querySelector('.tab[data-tab="${n}"]').click()`);

  let at = Math.floor(Date.now() / 1000) - 600;
  const show = async (host) => {
    x.put({ kind: 0, created_at: ++at, tags: [], content: JSON.stringify({ name: 'Nora', nip05: 'me@' + host, lud16: 'nora@wallet.example' }) }, 'me');
    await x.reload();
    await x.front();
    await tab('accounts');
    await x.waitFor(`!!document.querySelector('.account-stats')`, 15000);
    if (await x.evaluate(`document.querySelector('.account-stats').classList.contains('collapsed')`)) await x.evaluate(`document.querySelector('.account-stats-toggle').click()`);
    await x.waitFor(`document.querySelector('.account-stat-ids').innerText.includes('${host}') && !!document.querySelector('.account-stat-ids .nip05-badge svg')`, 20000);
    await sleep(1200); // the icon, or its four refusals
    return x.evaluate(`(() => {
      const seen = (el) => !!el && el.getClientRects().length > 0;
      const rows = [...document.querySelectorAll('.account-stat-ids .account-stat-id-val')];
      const icon = rows[0].querySelector('.nip05-favicon'), badge = rows[0].querySelector('.nip05-badge');
      return { icon: seen(icon), says: icon ? icon.alt : null, badge: seen(badge), kind: badge.className,
        lightning: rows[1].querySelectorAll('svg').length, wallet: rows[2].querySelectorAll('svg').length, walletSays: rows[2].textContent,
        actions: document.querySelector('.item-active .item-actions').children.length, current: document.querySelectorAll('#account-list [aria-current="true"]').length };
    })()`);
  };

  // Backed up from the Wallet tab, as a person does it.
  await x.reload();
  await tab('wallet');
  await x.waitFor(`!!document.querySelector('.wallet-backup-nudge:not(.hidden) .explore-link')`, 25000);
  await x.evaluate(`document.querySelector('.wallet-backup-nudge .explore-link').click()`);
  await x.waitFor(`document.body.innerText.includes('Wallet backed up')`, 15000);

  const plain = await show('plain.test');
  assert.equal(plain.icon, false);
  assert.equal(plain.badge, true, 'no icon to show, so the check does');
  assert.match(plain.kind, /nip05-ok/);

  const denied = await show('denies.test');
  assert.equal(denied.icon, false, 'an address its domain denies never wears the icon');
  assert.equal(denied.badge, true);
  assert.match(denied.kind, /nip05-alarm/);

  const good = await show('icon.test');
  assert.equal(good.icon, true);
  assert.equal(good.badge, false, 'the icon stands in for the check');
  assert.equal(good.says, 'Verified');
  await x.waitFor(`document.querySelector('.wallet-status').textContent === 'Backed up to relays'`, 20000);
  for (const s of [plain, denied, good]) {
    assert.equal(s.lightning, 0);
    assert.equal(s.actions, 1, 'only the options button');
    assert.equal(s.current, 1);
  }
  assert.equal(await x.evaluate(`document.querySelectorAll('.wallet-status svg').length`), 0);

  // The icon takes the check's tap: ask the domain again.
  const before = asked;
  await x.evaluate(`document.querySelector('.account-stat-ids .nip05-favicon').click()`);
  await sleep(1500);
  assert.equal(asked, before + 1);
  assert.equal(await x.evaluate(`document.querySelectorAll('.account-stat-ids .nip05-favicon').length`), 1);

  if (process.env.SHOTS) {
    await x.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.fab,#first-post-balloon,#dev-badge,[class*=coaster],[id*=coaster]{display:none!important}</style>')`);
    for (const [th, dir] of [['borealis', 'ltr'], ['ben-day', 'ltr'], ['cast-iron', 'ltr'], ['turnstile', 'ltr'], ['nixie', 'ltr'], ['aegean', 'rtl']]) {
      await x.evaluate(`document.documentElement.setAttribute('data-theme', '${th}'); document.documentElement.dir = '${dir}'`);
      await sleep(600);
      await x.evaluate(`document.querySelector('.item-active').scrollIntoView({ block: 'start' })`);
      await x.screenshot(path.join(process.env.SHOTS, th + '.png'), { width: 360, height: 480 });
    }
  }
  assert.deepEqual(x.errors, []);
});
