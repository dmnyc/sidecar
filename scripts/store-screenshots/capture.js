'use strict';
// Captures the panel scenes for the store screenshots from the real extension.
//
// What runs: the unpacked extension in a throwaway Chrome profile, its real service worker,
// its real side panel page. Chrome is told to send the panel's default relay hostnames, a
// pretend wallet's relay and the hosts Gatsby's pictures live on to one local TLS server, so
// the panel runs with its own default settings and the profile keeps its real picture
// addresses, and nothing leaves the machine. The server holds the people's profile events,
// answers as a wallet, and serves the pictures from a fixtures folder.
//
// KEYS. With --vault, the demo vault's export password is asked for once at a hidden prompt;
// the vault is decrypted in memory, its accounts go into the throwaway profile, and nothing is
// written to disk. Without it, Gatsby and Amelia get fixed test keys: fine for a layout, but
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
const { runSteps } = require('./recipes.js');

const PIN = 'demo2026';
const PANEL = { width: 360, height: 913 };   // the proportions of the panel in the store images
// The page beside the panel is drawn in a wider window than it is shown at: 1280 wide, shown 994 wide,
// which is how the pages in the store images show four columns of apps at a readable size.
const PAGE = { width: 1280, height: 910 };
const DEFAULT_RELAY_HOSTS = ['relay.primal.net', 'relay.ditto.pub', 'relay.nostr.net', 'nostr.data.haus', 'relay.nos.social'];
const WALLET_HOST = 'wallet-relay.example';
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
  const accounts = (JSON.parse(payload).accounts || []).map((a) => ({ name: a.name, nsec: a.nsec, picture: a.picture }));   // a wallet connection in the vault is left behind on purpose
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
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

// Pictures: a fixture file when there is one, else a colored initial.
function pictureServer(personas) {
  const hostOf = (u) => { try { return new URL(u).hostname; } catch (_) { return null; } };
  const keyOf = (u) => { try { const x = new URL(u); return x.hostname + x.pathname; } catch (_) { return null; } };
  // Several pictures can live on one host (every profile picture here is on the same one), so a
  // picture is found by host and path, and only then by host alone.
  const byUrl = {};
  const byHost = {};
  const seeds = {};
  const hosts = new Set([AVATAR_HOST]);
  byUrl[keyOf(personas.gatsby.banner)] = () => fixtureFile('gatsby-banner');
  hosts.add(hostOf(personas.gatsby.banner));
  Object.values(personas).forEach((p, i) => {
    seeds[p.id] = i;
    const h = hostOf(p.picture);
    if (!h) return;
    hosts.add(h);
    if (h !== AVATAR_HOST) byUrl[keyOf(p.picture)] = () => fixtureFile(p.id + '-avatar');
  });
  const handler = (req, res) => {
    const host = (req.headers.host || '').split(':')[0];
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    let file = byUrl[host + req.url.split('?')[0]] && byUrl[host + req.url.split('?')[0]]();
    if (!file && host === AVATAR_HOST) {
      const id = path.basename(req.url, '.svg');
      file = fixtureFile(id + '-avatar');
      if (!file && personas[id]) { res.writeHead(200, { 'content-type': 'image/svg+xml', ...cors }); return res.end(avatarSvg(personas[id].name, seeds[id])); }
    }
    if (!file) {
      // Only a person's picture host answers with a picture (a placeholder when its fixture is
      // missing). Anything else, such as a relay being asked for its info document, gets a plain
      // 404 so the panel draws what it draws for a relay that has no icon.
      const who = Object.values(personas).find((p) => keyOf(p.picture) === host + req.url.split('?')[0]);
      if (!who) { res.writeHead(404, cors); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/svg+xml', ...cors });
      return res.end(avatarSvg(who.name, 0));
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', ...cors });
    res.end(fs.readFileSync(file));
  };
  return { handler, hosts: [...hosts].filter(Boolean) };
}

// Types into the first-run form the way a person does, so the fields show their dots.
async function fillOnboarding(x, pin) {
  await x.waitFor(`!document.getElementById('view-onboarding').classList.contains('hidden')`, 15000);
  await x.evaluate(`(() => {
    const set = (id, v) => { const e = document.getElementById(id); e.focus(); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    set('ob-pin', ${JSON.stringify(pin)}); set('ob-pin2', ${JSON.stringify(pin)});
  })()`);
}

// THE SAME "ON THIS DAY" IN EVERY SET. The card follows the date the capture runs on, so
// each release's gallery showed a different line, and a day with no entry would have shown
// no card at all. The panel's own list is pointed at one entry for today, and the card is
// redrawn through its own switch, so the panel draws it the way it draws any day's. The
// words come from on-this-day.js; the run stops if that entry has gone from it. It is pinned
// before every panel shot, so the welcome and Accounts panels show the same day.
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

// One of the extension's own pages, shown in the panel's tab at the size it has in the image, then
// the panel again. It is the same Chrome, the same profile and the same hostnames.
async function pageShot(x, file, relPath) {
  await x.evaluate(`location.href = 'chrome-extension://${x.extId}/${relPath}'`);
  await x.sleep(2500);
  // A coach mark that asks to pin Sidecar: said once, and nothing the page is about.
  await x.evaluate(`[...document.querySelectorAll('button')].filter((b) => /^[×x]$/i.test(b.textContent.trim()) || /close|dismiss/i.test(b.getAttribute('aria-label') || '')).forEach((b) => b.click())`);
  await x.sleep(500);
  await x.screenshot(file, PAGE);
  await x.evaluate(`location.href = 'chrome-extension://${x.extId}/sidepanel.html'`);
  await x.sleep(2500);
}

async function tab(x, name) {
  await x.evaluate(`[...document.querySelectorAll('[data-tab]')].find((e) => e.dataset.tab === ${JSON.stringify(name)}).click()`);
  await x.sleep(2500);
}

// Runs every panel scene and returns { name: file }.
// `live` ({ url, recipe }) makes the client window a real page: the client's own site, loaded over the network in
// the capture browser, asking Sidecar for real. Without it the client is a stub page at `client`, and the images
// that show the client's page are left for a supplied screenshot.
async function capturePanels({ outDir, vaultAccounts, client = 'client.example', live = null, want = null, log = () => {} }) {
  // `want`: the scene names to photograph (a Set); null takes them all. Scenes that lead to a wanted one still run, since
  // each builds on the one before; a scene nobody wants is not photographed, and the live client is skipped when none of
  // its scenes is wanted.
  const wants = (name) => !want || want.has(name);
  if (live) client = new URL(live.url).hostname.replace(/^www\./, '');
  const NT = loadGlobals();
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-shots-'));
  const personas = personasFor({ NT, vaultAccounts });
  const now = Math.floor(Date.now() / 1000);
  const { rows, payMeta } = historyFor({ NT, personas, now });
  const wallet = createWallet({ NT, secretKeyHex: 'a1'.repeat(32), balanceSats: 206845, transactions: rows });
  const pics = pictureServer(personas);
  const hosts = [...DEFAULT_RELAY_HOSTS, WALLET_HOST, ...(live ? [] : [client]), ...pics.hosts];
  const shots = {};
  const x = await startExtension({
    bare: true,
    // A live client reads the real indexers and starter relays, so they stay on the network for it.
    liveIndexers: !!live,
    settings: { devIndicator: false, seasonalOffers: false, literaryQuotes: true },
    relayOptions: { tls: makeCert(tmp), http: (req, res) => { if ((req.headers.host || '').split(':')[0] === client) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><meta charset="utf-8"><title>' + client + '</title><body style="background:#111">'); } return pics.handler(req, res); }, onEvent: (ev, api) => wallet.handle(ev, api) },
    chromeArgsFor: (relay) => ['--ignore-certificate-errors', '--host-resolver-rules=' + hosts.map((h) => `MAP ${h} 127.0.0.1:${relay.port}`).join(', ')],
  });
  const hideBalloon = () => x.evaluate(`(() => { const b = document.getElementById('first-post-balloon'); if (b) b.classList.add('hidden'); })()`);
  // The network bar at the foot of the panel says a build finished, for five seconds: true then,
  // and noise in a photograph of something else. Waited out, so the panel is as it then stands.
  const hideNetworkBar = () => x.waitFor(`(() => { const n = document.getElementById('network-status'); return !n || n.classList.contains('hidden'); })()`, 15000).then(() => x.sleep(600)).catch(() => {});
  const shot = async (name, { balloon = false } = {}) => { if (!wants(name)) return; if (!(await x.evaluate(PIN_ON_THIS_DAY))) throw new Error(`The pinned On this day entry (${PINNED_ON_THIS_DAY.date}, ${PINNED_ON_THIS_DAY.year}) is not in on-this-day.js`); await x.sleep(300); if (!balloon) await hideBalloon(); await hideNetworkBar(); await x.evaluate(FADE_VERSION); await x.sleep(FADE_VERSION_MS); const f = path.join(outDir, name + '.png'); await x.screenshot(f, PANEL); shots[name] = f; log('captured ' + name); };
  try {
    // 1. First run: a PIN typed into both fields. Reloaded first, so the settings written
    // before the keystore existed (no dev badge) are the ones the screen was drawn with.
    await x.evaluate('location.reload()');
    await x.sleep(2500);
    await fillOnboarding(x, PIN);
    await shot('lock');
    // 2. The keystore made, and the welcome screen with its toast.
    await x.evaluate(`document.getElementById('ob-submit').click()`);
    // The PIN reminder holds the welcome screen until it is dismissed, as it does for a person.
    await x.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'OK, got it')`, 15000);
    await x.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'OK, got it').click()`);
    await x.waitFor(`document.body.innerText.includes('Keystore created')`, 15000);
    await shot('welcome');
    // The same screen once the toast has gone, for the image that sits beside a directory page.
    await x.waitFor(`!document.body.innerText.includes('Keystore created')`, 15000);
    await shot('welcome-clean');
    if (wants('apps')) {
      shots.apps = path.join(outDir, 'apps.png');
      await pageShot(x, shots.apps, 'welcome.html');
      log('captured apps');
    }

    // 3. Gatsby, on his own for now, and everyone's profiles on the relay. Amelia joins him
    // after the Accounts tab is photographed, which shows his account alone (step 4).
    const addAccount = async (p) => {
      const r = await x.message({ type: 'SIDECAR_ADD_ACCOUNT', secret: p.secretHex, name: p.name });
      if (!r || !r.ok) throw new Error('adding ' + p.name + ' failed: ' + JSON.stringify(r));
    };
    await addAccount(personas.gatsby);
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: personas.gatsby.pubkey });
    const put = (template, who) => { const e = NT.finalizeEvent(template, who.sk); x.relay.events.push(e); return e; };
    for (const p of Object.values(personas)) {
      put({ kind: 0, created_at: now - 5000, tags: [], content: JSON.stringify({ name: p.name, display_name: p.name, about: p.about || '', picture: p.picture, ...(p.banner ? { banner: p.banner } : {}), ...(p.lud16 ? { lud16: p.lud16 } : {}) }) }, p);
    }
    put({ kind: 3, created_at: now - 4000, tags: Array.from({ length: 101 }, (_, i) => ['p', (i + 1).toString(16).padStart(64, '0')]), content: '' }, personas.gatsby);
    x.relay.events.push(wallet.infoEvent());

    // Gatsby with no wallet yet: the setup screen, and the directory page that sends people to one.
    await x.reload();
    await tab(x, 'wallet');
    await shot('wallet-setup');
    if (wants('wallets')) {
      shots.wallets = path.join(outDir, 'wallets.png');
      await pageShot(x, shots.wallets, 'wallets.html');
      log('captured wallets');
    }

    const needClient = ['approve-login', 'approve-pay', 'client-login', 'client-pay'].some(wants);
    if (needClient || wants('accounts') || wants('profile') || wants('wallet')) {
      // 4. The pretend wallet, connected to Gatsby, and the record of whom his zaps went to.
      const walletRelay = 'wss://' + WALLET_HOST;
      await x.message({ type: 'SIDECAR_SET_NWC', pubkey: personas.gatsby.pubkey, connection: wallet.connectionString(walletRelay, 'b2'.repeat(32)) });
      await x.message({ type: 'SIDECAR_SECRET_SET', store: 'paymeta', value: payMeta });

      await x.reload();
      // His account and its Overview, which opens by default: counts and his own addresses,
      // and no relay's name. The Profile tab lists the default relays by name, and a store
      // image is no place to name relays: they change, and showing one reads as endorsing it.
      if (wants('accounts')) {
        await tab(x, 'accounts');
        // Loaded when its three numbers are in: Gatsby's 101 follows, and the alerts and relays beside them.
        await x.waitFor(`/101\\D+\\d+\\D+\\d+/.test((document.querySelector('.account-stat-grid') || {}).textContent || '')`, 20000);
        await x.waitFor(`/Connected/.test((document.querySelector('.wallet-status') || {}).textContent || '')`, 20000).catch(() => {});
        await x.sleep(1500);
        await shot('accounts', { balloon: true });
      }
      await tab(x, 'profile');
      await shot('profile', { balloon: true });
      await tab(x, 'wallet');
      await x.waitFor(`document.body.innerText.includes('206,845')`, 20000);
      await x.sleep(1500);
      // Real pieces of the screen that say nothing about the product here: the nag that this
      // wallet has no backup and the offer to pay on any website (each dismissed as a person
      // would, with its ×), and the first-post hint, which the Accounts shot already shows once.
      await x.evaluate(`(() => { for (const n of document.querySelectorAll('.wallet-nudge-x')) if (n.offsetParent) n.click(); const b = document.getElementById('first-post-balloon'); if (b) b.classList.add('hidden'); })()`);
      await x.sleep(600);
      await shot('wallet');
    }

    // Amelia, for the scenes after this one, which were made with both accounts in.
    await addAccount(personas.amelia);
    await x.message({ type: 'SIDECAR_SET_ACTIVE', pubkey: personas.gatsby.pubkey });
    if (needClient) {
      await x.reload();
      // 5. A client asking, through the same window.nostr and window.webln any site uses: the page is a
      // real tab at the client's hostname with the extension's content scripts in it, and the cards
      // are the panel's own. Each is answered with Reject afterward so the next starts clean.
      const recipe = (live && live.recipe) || {};
      const clientPage = await x.openPage(live ? live.url : 'https://' + client + '/');
      // A client that picks its layout by the width it has (a phone layout in a narrow window) should be driven at the
      // size it is photographed at. Opt-in, so a recipe tuned at the default window keeps working as it is.
      if (recipe.viewport) await clientPage.viewport(PAGE);
      await x.sleep(live ? 5000 : 1500);   // a real site takes a while to settle
      const answerNo = async () => {
        await x.evaluate(`[...document.querySelectorAll('#view-approval button')].find((b) => /^reject$/i.test(b.textContent.trim())).click()`);
        await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 10000);
      };
      // Press a button on the panel's approval card when one is offered: how a recipe signs the client in, or signs
      // what the client asks for before it can show a payment. Returns whether it found the button in time.
      const approve = async (label, ms = 15000, when = null) => {
        const want = JSON.stringify(String(label).toLowerCase());
        const find = `[...document.querySelectorAll('#view-approval button')].find((b) => b.textContent.trim().toLowerCase() === ${want})`;
        try { await x.waitFor(`!document.getElementById('view-approval').classList.contains('hidden') && !!(${find})`, ms); } catch (_) { return false; }
        // Only the request the recipe named: a card for anything else is left exactly as it is.
        if (when) {
          const ask = await x.evaluate(`document.getElementById('approval-ask').textContent`);
          if (!new RegExp(when, 'i').test(ask)) return false;
        }
        await x.evaluate(`(${find}).click()`);
        try { await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 8000); } catch (_) { /* a queued card may follow */ }
        return true;
      };
      // The card of this client's, and when `kind` is given, one that asks for that: a login card for the public key, a
      // payment card for a payment. Anything else on top is left alone and does not count.
      // For a recipe's answer step: what the panel is asking right now, and a press of one of its buttons.
      const peekCard = () => x.evaluate(`(() => { const v = document.getElementById('view-approval'); return v && !v.classList.contains('hidden') ? { host: document.getElementById('approval-host').textContent, ask: document.getElementById('approval-ask').textContent, buttons: [...v.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean) } : null; })()`);
      const pressCard = async (label) => {
        await x.evaluate(`[...document.querySelectorAll('#view-approval button')].find((b) => b.textContent.trim().toLowerCase() === ${JSON.stringify(String(label).toLowerCase())}).click()`);
        try { await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden') || document.getElementById('approval-ask').textContent !== ${JSON.stringify('')}`, 4000); } catch (_) { /* the next card may already be up */ }
      };
      const cardUp = (ms, kind = null) => x.waitFor(`!document.getElementById('view-approval').classList.contains('hidden') && document.getElementById('approval-host').textContent.includes(${JSON.stringify(client)})${kind ? ` && /${kind.source}/i.test(document.getElementById('approval-ask').textContent)` : ''}`, ms);
      const clientShot = async (name) => { const f = path.join(outDir, name + '.png'); await clientPage.screenshot(f, PAGE); shots[name] = f; log('captured ' + name); };
      await tab(x, 'activity');
      // The extension puts window.nostr into a page as it loads. Wait for it, and say what the page was doing if it never comes.
      const provided = await clientPage.evaluate('new Promise((r) => { let n = 0; const t = setInterval(() => { if (window.nostr || ++n > 100) { clearInterval(t); r(!!window.nostr); } }, 100); })');
      if (!provided) {
        const state = await clientPage.evaluate('({ href: location.href, title: document.title, text: (document.body && document.body.innerText || "").slice(0, 120) })');
        throw new Error('window.nostr never appeared on the client page: ' + JSON.stringify(state));
      }

      // Sign-in: the recipe clicks through the client's own login, which asks for the public key. With
      // no recipe the page is asked directly.
      if (recipe.login) {
        try {
          await runSteps(clientPage, recipe.login, { approve });
        } catch (e) {
          try { await clientShot('client-error'); } catch (_) { /* the failure matters more */ }
          throw new Error(e.message + ' (the page is saved as ' + path.join(outDir, 'client-error.png') + ')');
        }
      }
      else await clientPage.evaluate('window.__ask = window.nostr.getPublicKey().catch(() => null); 1', { wait: false });
      try { await cardUp(20000, /public key/); } catch (_) {
        throw new Error('The client never asked Sidecar for the public key' + (recipe.login ? '; check the "login" steps in the recipe' : ''));
      }
      await x.sleep(900);
      await shot('approve-login');
      if (live) await clientShot('client-login');
      if (recipe.signedIn) {
        // The client is signed in for what follows (its feed, a zap). The public key goes to it, which is the demo
        // account's own and public. Nothing is paid, and the pay card below is still answered with Reject.
        const label = typeof recipe.signedIn === 'string' ? recipe.signedIn : 'Allow once';
        if (!(await approve(label, 8000, 'public key'))) throw new Error('The login card offered no ' + label + ', so the client was not signed in');
        await x.sleep(4000);
      } else {
        await answerNo();
      }

      // Payment: the recipe takes the client to something payable; if that does not raise the card on its
      // own, the page asks for a 21-sat payment directly, so the card is the same either way.
      const invoice = createInvoice({ sats: 21, description: 'Zap', seed: 3 });
      const ask = () => clientPage.evaluate(`window.__pay = (async () => { await window.webln.enable(); return window.webln.sendPayment(${JSON.stringify(invoice)}); })().catch(() => null); 1`, { wait: false });
      if (live && recipe.pay) {
        if (recipe.pay.url) { await clientPage.evaluate(`location.href = ${JSON.stringify(recipe.pay.url)}`, { wait: false }); await x.sleep(5000); }
        try {
          await runSteps(clientPage, recipe.pay.steps || [], { approve, peekCard, pressCard });
        } catch (e) {
          // Say where the page was when a step failed: a recipe is debugged by looking.
          try { await clientShot('client-error'); } catch (_) { /* the original failure matters more */ }
          throw new Error(e.message + ' (the page is saved as ' + path.join(outDir, 'client-error.png') + ')');
        }
      }
      let raised = false;
      if (live && recipe.pay && (recipe.pay.steps || []).length) { try { await cardUp(recipe.signedIn ? 25000 : 8000, /lightning payment/); raised = true; } catch (_) { /* ask directly below */ } }
      if (!raised) {
        // A recipe that signs the client in and walks to a real payment must end in the client's own request. If the card
        // never came, saying so beats drawing a payment the client did not ask for.
        if (live && recipe.pay && recipe.signedIn && (recipe.pay.steps || []).length) {
          try { await clientShot('client-error'); } catch (_) { /* the failure matters more */ }
          let waiting = 'no card is waiting in the panel';
          try {
            const card = await x.evaluate(`(() => { const v = document.getElementById('view-approval'); return v && !v.classList.contains('hidden') ? document.getElementById('approval-host').textContent + ' ' + document.getElementById('approval-ask').textContent + ' [' + [...v.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean).join(' | ') + ']' : null; })()`);
            if (card) waiting = 'the panel is showing: ' + card;
            await x.screenshot(path.join(outDir, 'panel-error.png'), PANEL);
          } catch (_) { /* the failure matters more */ }
          throw new Error('The client never asked Sidecar to pay, so there is no real payment card; ' + waiting + ' (the page is saved as ' + path.join(outDir, 'client-error.png') + ')');
        }
        await ask(); await cardUp(20000, /lightning payment/);
      }
      await x.sleep(900);
      await shot('approve-pay');
      if (live) await clientShot('client-pay');
      await answerNo();
      await clientPage.close();
    }
    if (x.errors.length) log('panel errors: ' + JSON.stringify(x.errors));
  } finally {
    x.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
  return { shots, usedVault: personas.gatsby.fromVault, fromVault: Object.values(personas).filter((p) => p.fromVault).map((p) => p.name), fixtureKeys: Object.values(personas).filter((p) => !p.fromVault).map((p) => p.name), mismatched: Object.values(personas).filter((p) => !p.keyMatches).map((p) => p.name) };
}

module.exports = { capturePanels, openVault, loadGlobals, PANEL, PIN, FADE_VERSION };
