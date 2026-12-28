'use strict';
// Captures the panel scenes for the store screenshots from the real extension.
//
// What runs: the unpacked extension in a throwaway Chrome profile, its real service worker,
// its real side panel page. Chrome is told to send the panel's default relay hostnames, a
// pretend wallet's relay and the pictures' host to one local TLS server, so the panel runs with
// its own default settings and nothing leaves the machine. The server holds the people's profile events,
// answers as a wallet, and serves the pictures from a fixtures folder.
//
// KEYS. With --vault, the demo vault's export password is asked for once at a hidden prompt;
// the vault is decrypted in memory, its accounts go into the throwaway profile, and nothing is
// written to disk. Without it, they get fixed test keys: fine for a layout, but
// the panel will show a different public key than the real demo account has.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const { startExtension } = require(path.join(ROOT, 'test', 'helpers', 'real-extension.js'));
const imageCore = require(path.join(ROOT, 'scripts', 'image-publish-core.js'));
const { createWallet, createInvoice } = require('./wallet-sim.js');
const { personasFor, historyFor, avatarSvg, AVATAR_HOST } = require('./personas.js');
const { manifest } = require('./layout.js');

const PIN = 'demo2026';
const PANEL = manifest.panel;
const DEFAULT_RELAY_HOSTS = ['relay.primal.net', 'relay.ditto.pub', 'relay.nostr.net', 'nostr.data.haus', 'relay.nos.social'];
const WALLET_HOST = 'wallet-relay.example';
const SITE = 'jumble.social';   // the site the approval cards name, the same one as in Coaster's images; answered here, never by the real one
const NOTE = 'A small party tonight. The orchestra has arrived, the lights are lit, and everyone is invited.';
const fixturesDir = () => process.env.SIDECAR_STORE_FIXTURES || path.join(os.homedir(), '.local', 'share', 'sidecar-images', 'fixtures');

function loadGlobals() {
  imageCore.loadCrypto();   // NostrTools
  if (!globalThis.SidecarCrypto) {
    globalThis.self = globalThis.self || globalThis;
    vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'crypto.js'), 'utf8'), { filename: 'crypto.js' });
  }
  return globalThis.NostrTools;
}

// The vault's accounts, or throws with the reason in plain words.
async function openVault(file, password) {
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!v.kdf || !v.iv || !v.ct) throw new Error('That is not a Sidecar vault file');
  const key = await globalThis.SidecarCrypto.deriveKey(password, v.kdf);
  let payload;
  try { payload = await globalThis.SidecarCrypto.decryptString(key, { iv: v.iv, ct: v.ct }); }
  catch (_) { throw new Error('Incorrect password, or a corrupted vault'); }
  const accounts = (JSON.parse(payload).accounts || []).map((a) => ({ name: a.name, nsec: a.nsec }));   // a wallet connection in the vault is left behind on purpose
  if (!accounts.length) throw new Error('That vault has no accounts');
  return accounts;
}

function makeCert(dir) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
}

function fixtureFile(name) {
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    const f = path.join(fixturesDir(), `${name}.${ext}`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

// Everyone's picture: a fixture file when there is one, else a colored initial. Anything else, such
// as a relay being asked for its info document, gets a plain 404, so the panel draws what it draws
// for a relay that has no icon.
function servePicture(personas, req, res) {
  const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  const id = path.basename(req.url.split('?')[0], '.svg');
  const seed = Object.keys(personas).indexOf(id);
  if ((req.headers.host || '').split(':')[0] !== AVATAR_HOST || seed < 0) { res.writeHead(404, cors); return res.end(); }
  const file = fixtureFile(id + '-avatar');
  res.writeHead(200, { 'content-type': file ? MIME[path.extname(file)] : 'image/svg+xml', ...cors });
  res.end(file ? fs.readFileSync(file) : avatarSvg(personas[id].name, seed));
}

// THE SAME "ON THIS DAY" IN EVERY SET. The card follows the date the capture runs on, so
// each release's gallery showed a different line, and a day with no entry would have shown
// no card at all. The panel's own list is pointed at one entry for today, and the card is
// redrawn through its own switch, so the panel draws it the way it draws any day's. The
// words come from on-this-day.js; the run stops if that entry has gone from it. It is pinned
// before every panel shot, so every panel shows the same day.
const PINNED_ON_THIS_DAY = { date: '11-28', year: 1520 }; // Magellan reaches the Pacific
const PIN_ON_THIS_DAY = `(() => {
  const list = window.SIDECAR_ON_THIS_DAY;
  const entry = list && (list[${JSON.stringify(PINNED_ON_THIS_DAY.date)}] || []).find((e) => e.year === ${PINNED_ON_THIS_DAY.year});
  if (!entry) return false;
  const now = new Date();
  list[String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')] = [entry];
  const toggle = document.getElementById('otd-toggle');
  if (toggle) { toggle.checked = true; toggle.dispatchEvent(new Event('change')); }
  return true;
})()`;

// The build string on the first-run and lock screens ("Version 1.17.2 (abc1234)") is a footnote that
// fades out four seconds after the screen loads (styles.css, .pre-version-row), so a person soon
// sees the screen without it. A photograph is taken sooner than that, and it put a version number in
// the gallery that was out of date with every release. This puts the chip in the same faded state
// before each photograph, so the gallery never carries a build string. The chip stays in the page,
// faded, exactly as the product leaves it. The fade is a 700ms transition, so callers wait it out.
const FADE_VERSION = `(() => { for (const c of document.querySelectorAll('.pre-version-row .version-chip')) c.classList.add('faded'); })()`;
const FADE_VERSION_MS = 900;

async function tab(x, name) {
  await x.evaluate(`[...document.querySelectorAll('[data-tab]')].find((e) => e.dataset.tab === ${JSON.stringify(name)}).click()`);
  await x.sleep(2500);
}

// Runs every panel scene and returns { name: file }.
async function capturePanels({ outDir, vaultAccounts, log = () => {} }) {
  const NT = loadGlobals();
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-shots-'));
  const personas = personasFor({ NT, vaultAccounts });
  const now = Math.floor(Date.now() / 1000);
  const { rows, payMeta } = historyFor({ NT, personas, now });
  // Each person's wallet connection has its own key, and its own balance.
  const balances = Object.fromEntries(Object.values(personas).filter((p) => p.sats).map((p) => [NT.getPublicKey(Uint8Array.from(Buffer.from(p.walletSecretHex, 'hex'))), p.sats]));
  const wallet = createWallet({ NT, secretKeyHex: 'a1'.repeat(32), balanceSats: personas.scott.sats, balances, transactions: rows });
  const hosts = [...DEFAULT_RELAY_HOSTS, WALLET_HOST, SITE, AVATAR_HOST];
  const shots = {};
  const x = await startExtension({
    bare: true,
    settings: { devIndicator: false, seasonalOffers: false, literaryQuotes: true },
    relayOptions: { tls: makeCert(tmp), http: (req, res) => { if ((req.headers.host || '').split(':')[0] === SITE) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><meta charset="utf-8"><title>' + SITE + '</title>'); } return servePicture(personas, req, res); }, onEvent: (ev, api) => wallet.handle(ev, api) },
    chromeArgsFor: (relay) => ['--ignore-certificate-errors', '--host-resolver-rules=' + hosts.map((h) => `MAP ${h} 127.0.0.1:${relay.port}`).join(', ')],
  });
  // The network bar at the foot of the panel says a build finished, for five seconds: true then,
  // and noise in a photograph of something else. Waited out, so the panel is as it then stands.
  const networkBarGone = () => x.waitFor(`(() => { const n = document.getElementById('network-status'); return !n || n.classList.contains('hidden'); })()`, 15000).then(() => x.sleep(600)).catch(() => {});
  const shot = async (name) => {
    if (!(await x.evaluate(PIN_ON_THIS_DAY))) throw new Error(`The pinned On this day entry (${PINNED_ON_THIS_DAY.date}, ${PINNED_ON_THIS_DAY.year}) is not in on-this-day.js`);
    await networkBarGone();
    // The first-post hint is said once, to a new account, and is about none of these pictures.
    await x.evaluate(`(() => { const b = document.getElementById('first-post-balloon'); if (b) b.classList.add('hidden'); if (document.activeElement) document.activeElement.blur(); })()`);
    // Coaster's card is news to someone once, and these pictures are about Sidecar.
    await x.evaluate(`(async () => { await chrome.storage.local.set({ coasterCardSeen: true }); const c = document.getElementById('coaster-card'); if (c) c.remove(); })()`);
    // Par Avion's map starts somewhere else at every load. Held over Europe, so two runs match.
    await x.evaluate(`document.documentElement.style.setProperty('--map-leg', '61%')`);
    await x.evaluate(FADE_VERSION);
    await x.sleep(FADE_VERSION_MS);
    const f = path.join(outDir, name + '.png');
    await x.screenshot(f, PANEL);
    shots[name] = f;
    log('captured ' + name);
  };
  const must = async (message) => { const r = await x.message(message); if (!r || !r.ok) throw new Error(message.type + ' failed: ' + JSON.stringify(r)); return r; };
  try {
    // 1. The keystore, Scott and Zelda, everyone's profiles on the relay, and the pretend wallet,
    // with the record of whom Scott's zaps went to.
    await must({ type: 'SIDECAR_INIT', pin: PIN });
    await must({ type: 'SIDECAR_UPDATE_SETTINGS_SYNC', noticeShown: true });   // the one-time notice about syncing settings
    for (const p of [personas.scott, personas.zelda]) await must({ type: 'SIDECAR_ADD_ACCOUNT', secret: p.secretHex, name: p.name });
    await must({ type: 'SIDECAR_SET_ACTIVE', pubkey: personas.scott.pubkey });
    const put = (template, who) => x.relay.events.push(NT.finalizeEvent(template, who.sk));
    for (const p of Object.values(personas)) {
      put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: p.name, display_name: p.name, picture: p.picture, ...(p.lud16 ? { lud16: p.lud16 } : {}) }) }, p);
    }
    for (const p of Object.values(personas)) {
      if (p.following) put({ kind: 3, created_at: now - 4000, tags: Array.from({ length: p.following }, (_, i) => ['p', (i + 1).toString(16).padStart(64, '0')]), content: '' }, p);
    }
    x.relay.events.push(wallet.infoEvent());
    await must({ type: 'SIDECAR_SECRET_SET', store: 'paymeta', value: payMeta });

    // 2. The wallet, backed up with its own button (to the local relay), and its other one-time offer
    // dismissed as a person would, with its ×.
    const connectWallet = async (p) => {
      await must({ type: 'SIDECAR_SET_ACTIVE', pubkey: p.pubkey });
      await must({ type: 'SIDECAR_SET_NWC', pubkey: p.pubkey, connection: wallet.connectionString('wss://' + WALLET_HOST, p.walletSecretHex) });
      await x.reload();
      await tab(x, 'wallet');
      await x.waitFor(`document.body.innerText.includes('${p.sats.toLocaleString('en-US')}')`, 20000);
      await x.sleep(1500);
      await x.waitFor(`!!document.querySelector('.wallet-backup-nudge:not(.hidden) .explore-link')`, 15000);
      await x.evaluate(`document.querySelector('.wallet-backup-nudge .explore-link').click()`);
      await x.waitFor(`document.body.innerText.includes('Wallet backed up')`, 15000);
      await x.waitFor(`!document.body.innerText.includes('Wallet backed up')`, 15000);
      await x.waitFor(`document.body.innerText.includes('${p.sats.toLocaleString('en-US')}')`, 20000);
      await x.sleep(1500);
      await x.evaluate(`for (const n of document.querySelectorAll('.wallet-nudge-x')) if (n.offsetParent) n.click()`);
      await x.sleep(600);
    };
    await connectWallet(personas.scott);
    await shot('wallet');

    // 3. The accounts, with the active one's Overview, loaded when its numbers are in: the follows, and
    // the wallet's state.
    const accounts = async (name, p) => {
      await tab(x, 'accounts');
      await x.waitFor(`new RegExp('${p.following}\\\\D+\\\\d+\\\\D+\\\\d+').test((document.querySelector('.account-stat-grid') || {}).textContent || '')`, 20000);
      await x.waitFor(`/Backed up to relays/.test((document.querySelector('.wallet-status') || {}).textContent || '')`, 20000);
      await shot(name);
    };
    await accounts('accounts', personas.scott);

    // 4. The themes: each on a different person's account, through the panel's own theme per account.
    const { wearers } = manifest.images.find((im) => im.wearers);
    await must({ type: 'SIDECAR_ADD_ACCOUNT', secret: personas.langston.secretHex, name: personas.langston.name });
    await must({ type: 'SIDECAR_SET_SETTINGS', settings: { themeBy: Object.fromEntries(Object.entries(wearers).map(([scene, id]) => [personas[id].pubkey, scene.slice('theme-'.length)])) } });
    for (const [scene, id] of Object.entries(wearers)) {
      const p = personas[id];
      if (id === 'scott') { await must({ type: 'SIDECAR_SET_ACTIVE', pubkey: p.pubkey }); await x.reload(); } else await connectWallet(p);
      if (await x.evaluate('document.documentElement.dataset.theme') !== scene.slice('theme-'.length)) throw new Error('The panel did not take the theme of ' + scene);
      await accounts(scene, p);
    }
    await must({ type: 'SIDECAR_SET_ACTIVE', pubkey: personas.scott.pubkey });
    await must({ type: 'SIDECAR_SET_SETTINGS', settings: { theme: 'speakeasy', themeBy: {} } });
    await x.reload();

    // 5. The composer, with its suggested first post typed over.
    await x.evaluate(`document.getElementById('compose-fab').click()`);
    await x.sleep(500);
    await x.evaluate(`document.getElementById('compose-note-btn').click()`);
    await x.waitFor(`!!document.querySelector('.compose-editor')`, 10000);
    await x.sleep(800);
    await x.evaluate(`(() => { const e = document.querySelector('.compose-editor'); e.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, ${JSON.stringify(NOTE)}); })()`);
    if (!(await x.evaluate(`document.querySelector('.compose-editor').innerText.trim() === ${JSON.stringify(NOTE)}`))) throw new Error('The composer does not hold the note alone');
    await x.sleep(2500);
    await shot('composer');
    await x.reload();

    // 6. A site asking, through the same window.nostr and window.webln any site uses: a real tab at the
    // site's address with the extension's content scripts in it, and the panel's own cards. Each is
    // answered with Reject, so nothing is signed or paid and the next starts clean.
    const site = await x.openPage('https://' + SITE + '/');
    if (!(await site.evaluate('new Promise((r) => { let n = 0; const t = setInterval(() => { if (window.nostr || ++n > 100) { clearInterval(t); r(!!window.nostr); } }, 100); })'))) throw new Error('window.nostr never appeared on the page');
    const card = async (name, about, ask) => {
      await site.evaluate(`window.__ask = (async () => ${ask})().catch(() => null); 1`, { wait: false });
      await x.waitFor(`!document.getElementById('view-approval').classList.contains('hidden') && document.getElementById('approval-host').textContent.includes(${JSON.stringify(SITE)}) && ${about}.test(document.getElementById('approval-ask').textContent)`, 20000);
      // In the side panel the site is in view beside it. Here the panel is a tab of its own, in front of the site's, so that line is taken out.
      await x.evaluate(`document.getElementById('approval-host-tab')?.classList.add('hidden')`);
      await x.sleep(900);
      await shot(name);
      await x.evaluate(`[...document.querySelectorAll('#view-approval button')].find((b) => /^reject$/i.test(b.textContent.trim())).click()`);
      await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 10000);
    };
    await card('approve-login', '/public key/i', 'window.nostr.getPublicKey()');
    await card('approve-note', '/sign/i', `window.nostr.signEvent({ kind: 1, created_at: ${now}, tags: [], content: ${JSON.stringify(NOTE)} })`);
    const invoice = createInvoice({ sats: 21, description: 'Zap', seed: 3 });
    await card('approve-pay', '/lightning payment/i', `{ await window.webln.enable(); return window.webln.sendPayment(${JSON.stringify(invoice)}); }`);
    if (x.errors.length) log('panel errors: ' + JSON.stringify(x.errors));
  } finally {
    x.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
  const people = Object.values(personas);
  return { shots, usedVault: [personas.scott, personas.zelda, personas.langston].every((p) => p.fromVault), fromVault: people.filter((p) => p.fromVault).map((p) => p.name), fixtureKeys: people.filter((p) => !p.fromVault).map((p) => p.name), mismatched: people.filter((p) => !p.keyMatches).map((p) => p.name) };
}

module.exports = { capturePanels, openVault, loadGlobals, PANEL, PIN, FADE_VERSION };
