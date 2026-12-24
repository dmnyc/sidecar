// scripts/store-screenshots: the pieces of the screenshot pipeline that can be checked without a
// browser. The browser half (the real extension, the pretend wallet answering the real panel) is
// proved by running the pipeline; these pin the parts that decide whether what it shows is right.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'scripts', 'store-screenshots');
const { createWallet, createInvoice } = require(path.join(DIR, 'wallet-sim.js'));
const { personasFor, historyFor, EXPECTED_NPUB } = require(path.join(DIR, 'personas.js'));
const { slotsFor, textBox, manifest } = require(path.join(DIR, 'layout.js'));
const { pageFor } = require(path.join(DIR, 'compose.js'));
const { interfaceFiles, captureFiles, compareRuns } = require(path.join(DIR, 'needed.js'));
const { openVault, loadGlobals } = require(path.join(DIR, 'capture.js'));

const NT = loadGlobals();

// The shared invoice reader, lifted from composer-core.js so the test asks the code that
// actually reads the invoice in both the Send sheet and composer preview.
function panelDecoder() {
  const src = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
  const a = src.indexOf('const BECH32_CHARSET');
  const b = src.indexOf('function lightningInvoiceEl(');
  const s0 = src.indexOf('function bolt11Sats');
  const sats = src.slice(s0, src.indexOf('\n  }\n', s0) + 5);
  const ctx = { TextDecoder };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b) + '\n' + sats + '\nthis.decode = decodeBolt11', ctx);
  return (inv) => JSON.parse(JSON.stringify(ctx.decode(inv)));
}

test('a generated invoice is read by the panel as the amount, description and expiry it was made with', () => {
  const decode = panelDecoder();
  const inv = createInvoice({ sats: 21, description: 'Zap', expirySeconds: 3600, now: 1800000000 });
  const d = decode(inv);
  assert.equal(d.sats, 21);
  assert.equal(d.description, 'Zap');
  assert.equal(d.expiry, 3600);
  assert.equal(d.timestamp, 1800000000);
  assert.equal(decode(createInvoice({ sats: 5000, description: 'a longer description, with “quotes”' })).sats, 5000);
});

test('an invoice altered by one character no longer reads, so the checksum is real', () => {
  const decode = panelDecoder();
  const inv = createInvoice({ sats: 21, description: 'Zap' });
  const bad = inv.slice(0, -2) + (inv.slice(-2, -1) === 'q' ? 'p' : 'q') + inv.slice(-1);
  assert.notEqual(decode(inv), null);
  assert.equal(decode(bad), null);
});

const WALLET_SK = 'a1'.repeat(32);
const CLIENT_SK = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
async function ask(wallet, method, params, { kind = 23194, to = wallet.pubkey } = {}) {
  const content = await NT.nip04.encrypt(CLIENT_SK, wallet.pubkey, JSON.stringify({ method, params }));
  const ev = NT.finalizeEvent({ kind, created_at: 1, tags: [['p', to]], content }, CLIENT_SK);
  const pushed = [];
  await wallet.handle(ev, { push: (e) => pushed.push(e) });
  if (!pushed.length) return { ev, answer: null };
  const answer = JSON.parse(await NT.nip04.decrypt(CLIENT_SK, wallet.pubkey, pushed[0].content));
  return { ev, answer, event: pushed[0] };
}

test('the pretend wallet answers the Wallet tab: balance in millisatoshis, newest-first history, wallet info', async () => {
  const txs = [
    { type: 'incoming', settled_at: 100, amount: 1000 },
    { type: 'outgoing', settled_at: 300, amount: 2000 },
    { type: 'incoming', settled_at: 200, amount: 3000 },
  ];
  const w = createWallet({ NT, secretKeyHex: WALLET_SK, balanceSats: 412905, transactions: txs });
  const bal = await ask(w, 'get_balance');
  assert.equal(bal.answer.result_type, 'get_balance');
  assert.equal(bal.answer.result.balance, 412905000);
  const list = await ask(w, 'list_transactions', { limit: 2 });
  assert.deepEqual(list.answer.result.transactions.map((t) => t.settled_at), [300, 200]);
  const info = await ask(w, 'get_info');
  assert.ok(info.answer.result.methods.includes('list_transactions') && info.answer.result.methods.includes('get_balance'));
});

test('the answer names the request it answers and is signed by the wallet', async () => {
  const w = createWallet({ NT, secretKeyHex: WALLET_SK, balanceSats: 1, transactions: [] });
  const { ev, event } = await ask(w, 'get_balance');
  assert.equal(event.kind, 23195);
  assert.equal(event.pubkey, w.pubkey);
  assert.ok(event.tags.some((t) => t[0] === 'e' && t[1] === ev.id));
  assert.ok(event.tags.some((t) => t[0] === 'p' && t[1] === ev.pubkey));
  assert.equal(NT.verifyEvent(event), true);
});

test('what the pretend wallet does not do, it says so, and it pays nothing', async () => {
  const w = createWallet({ NT, secretKeyHex: WALLET_SK, balanceSats: 5, transactions: [] });
  const r = await ask(w, 'pay_invoice', { invoice: 'lnbc1' });
  assert.equal(r.answer.error.code, 'NOT_IMPLEMENTED');
  assert.equal(r.answer.result, undefined);
});

test('it ignores events not addressed to it, and kinds that are not wallet requests', async () => {
  const w = createWallet({ NT, secretKeyHex: WALLET_SK, balanceSats: 1, transactions: [] });
  assert.equal((await ask(w, 'get_balance', {}, { to: 'f'.repeat(64) })).answer, null);
  assert.equal((await ask(w, 'get_balance', {}, { kind: 1 })).answer, null);
});

test('the connection string carries the wallet key, the relay and a client secret, as the panel parses them', () => {
  const w = createWallet({ NT, secretKeyHex: WALLET_SK, balanceSats: 1, transactions: [] });
  const s = w.connectionString('wss://wallet-relay.example', 'b2'.repeat(32));
  const u = new URL(s.replace('nostr+walletconnect://', 'https://'));
  assert.equal(u.hostname, w.pubkey);
  assert.equal(u.searchParams.get('relay'), 'wss://wallet-relay.example');
  assert.equal(u.searchParams.get('secret'), 'b2'.repeat(32));
});

test('the history: received zaps carry a signed zap request to Scott; sent zaps are named through the pay record', () => {
  const personas = personasFor({ NT, vaultAccounts: null });
  const now = 1800000000;
  const { rows, payMeta } = historyFor({ NT, personas, now });
  assert.deepEqual(rows.map((r) => r.settled_at), [...rows.map((r) => r.settled_at)].sort((a, b) => b - a), 'newest first');
  const received = rows.filter((r) => r.type === 'incoming' && r.description.startsWith('{'));
  assert.ok(received.length >= 1);
  for (const r of received) {
    const req = JSON.parse(r.description);
    assert.equal(req.kind, 9734);
    assert.equal(NT.verifyEvent(req), true, 'the zap request is genuinely signed by the zapper');
    assert.ok(req.tags.some((t) => t[0] === 'p' && t[1] === personas.scott.pubkey));
    assert.ok(req.tags.some((t) => t[0] === 'amount' && t[1] === String(r.amount)));
  }
  const sent = rows.filter((r) => r.type === 'outgoing');
  assert.ok(sent.length >= 3);
  for (const r of sent) assert.ok(payMeta[r.invoice] && /^[0-9a-f]{64}$/.test(payMeta[r.invoice].zapPubkey), 'each sent zap names its recipient');
  assert.equal(new Set(rows.map((r) => r.invoice)).size, rows.length, 'every invoice is unique');
});

test('a vault key that is not the public key a person has is noticed, and the right one is not', () => {
  const sk = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
  const hex = Buffer.from(sk).toString('hex');
  const wrong = personasFor({ NT, vaultAccounts: [{ name: 'Scott', nsec: NT.nip19.nsecEncode(sk) }] });
  assert.equal(wrong.scott.fromVault, true);
  assert.equal(wrong.scott.keyMatches, false, 'a different key under Scott’s name is flagged');
  assert.equal(wrong.scott.secretHex, hex);
  assert.equal(wrong.zelda.fromVault, false);
  assert.ok(EXPECTED_NPUB.scott.startsWith('npub1'));
});

test('every panel sits inside the canvas, in its own proportions, clear of the words beside it', () => {
  for (const image of manifest.images) {
    const words = textBox(image);
    for (const s of slotsFor(image)) {
      assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= manifest.canvas.width && s.y + s.h <= manifest.canvas.height, image.file + ' ' + s.role);
      assert.ok(words.x + words.w <= s.x, image.file + ': the words run under ' + s.role);
      assert.ok(Math.abs(s.h / s.w - manifest.panel.height / manifest.panel.width) < 0.01, image.file + ' ' + s.role + ' is stretched');
    }
  }
});

test('one set for both browsers: no headline says side panel or sidebar, and none carries a number', () => {
  for (const { file, title, text } of manifest.images) assert.doesNotMatch(title + ' ' + text, /side ?(panel|bar)|\d|chrome|firefox/i, file);
});

test('the themes image shows a different person in each theme, as its words say', () => {
  const image = manifest.images.find((im) => im.wearers);
  assert.deepEqual(Object.keys(image.wearers), image.panels);
  const people = Object.values(image.wearers);
  assert.equal(new Set(people).size, people.length);
  for (const id of people) assert.ok(personasFor({ NT, vaultAccounts: null })[id].following, id + ' has an Overview to show');
});

test('the page for an image holds its words as text, and each picture at its place', () => {
  const image = { ...manifest.images[3], title: 'Salt & <b>lime</b>' };
  const html = pageFor(image, { 'approve-pay': '/tmp/a b.png', wallet: '/tmp/w.png' });
  assert.match(html, /<h1>Salt &amp; &lt;b>lime&lt;\/b><\/h1>/);
  assert.match(html, /file:\/\/\/tmp\/a%20b\.png/, 'a path with a space is a valid file URL');
  const [back, front] = slotsFor(image);
  assert.ok(html.includes(`left:${front.x}px;top:${front.y}px;width:${front.w}px;height:${front.h}px`));
  assert.ok(html.indexOf('a%20b.png') < html.indexOf('w.png'), 'the last panel is drawn in front');
  assert.ok(back.dim && !front.dim);
});

// ---- the vault ----

async function makeVault(password, accounts) {
  const C = globalThis.SidecarCrypto;
  const kdf = C.newKdf(1000);
  const key = await C.deriveKey(password, kdf);
  const enc = await C.encryptString(key, JSON.stringify({ accounts }));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-test-')), 'v.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, kdf, iv: enc.iv, ct: enc.ct }));
  return file;
}

test('a vault opens with its password, gives the accounts, and leaves a wallet connection behind on purpose', async () => {
  const file = await makeVault('pw-for-test', [{ name: 'Scott', nsec: 'nsec1xyz', picture: 'https://p.example/g.jpg', nwc: 'nostr+walletconnect://secret' }]);
  const accounts = await openVault(file, 'pw-for-test');
  assert.deepEqual(accounts, [{ name: 'Scott', nsec: 'nsec1xyz' }]);
  assert.ok(!JSON.stringify(accounts).includes('walletconnect'), 'a real wallet connection is never carried into a screenshot run');
});

test('a wrong password, a non-vault file and an empty vault are each refused in plain words', async () => {
  const file = await makeVault('right', [{ name: 'A', nsec: 'x' }]);
  await assert.rejects(openVault(file, 'wrong'), /Incorrect password/);
  const junk = path.join(path.dirname(file), 'j.json');
  fs.writeFileSync(junk, '{"hello":1}');
  await assert.rejects(openVault(junk, 'x'), /not a Sidecar vault/);
  await assert.rejects(openVault(await makeVault('p', []), 'p'), /no accounts/);
});

// ---- does the gallery need a pass ----

test('interface files are what the gallery can show, and nothing else triggers a pass', () => {
  const hits = interfaceFiles([
    'sidepanel.js', 'sidepanel.html', 'styles.css', 'welcome.html', 'welcome.js', 'prompt.js',
    'themes/ben-day.css', 'icons/sidecar-logo.svg', 'fonts/x.woff2',
    'CHANGELOG.md', 'help.html', 'background.js', 'test/x.test.js', 'scripts/package.sh', 'store/x.md', 'locales/de.json', 'manifest.json',
  ]);
  assert.deepEqual(hits, ['sidepanel.js', 'sidepanel.html', 'styles.css', 'welcome.html', 'welcome.js', 'prompt.js', 'themes/ben-day.css', 'icons/sidecar-logo.svg', 'fonts/x.woff2']);
  assert.deepEqual(interfaceFiles(['themes-notes.md', 'subdir/sidepanel.js', 'mysidepanel.js']), [], 'only the real files, not look-alikes');
});

test('a change to what the capture draws is named, and the checker and its README are not', () => {
  assert.deepEqual(captureFiles([
    'scripts/store-screenshots/capture.js', 'scripts/store-screenshots/manifest.json', 'scripts/store-screenshots/personas.js',
    'test/helpers/real-extension.js', 'scripts/store-screenshots/needed.js', 'scripts/store-screenshots/README.md',
    'sidepanel.js',
  ]), ['scripts/store-screenshots/capture.js', 'scripts/store-screenshots/manifest.json', 'scripts/store-screenshots/personas.js', 'test/helpers/real-extension.js']);
});

// A plain 8-bit RGB PNG, `w` by `h`, dark, with `lit` pixels along the top rows turned white.
function writePng(file, { w = 40, h = 40, lit = 0 } = {}) {
  const zlib = require('node:zlib');
  const raw = Buffer.alloc((w * 3 + 1) * h, 17);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;   // filter: none
  for (let n = 0; n < lit; n++) { const y = Math.floor(n / w), x = n % w; raw.fill(255, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 1 + x * 3 + 3); }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, body) => { const len = Buffer.alloc(4); len.writeUInt32BE(body.length); const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(tb)); return Buffer.concat([len, tb, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// A run's folder as run.js writes it: the five images, and the scenes in panels/.
// `lit` gives a picture some white pixels, by its name relative to the folder.
function fakeRun(lit = {}, { skip = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'needed-run-'));
  const scenes = [...new Set(manifest.images.flatMap((im) => im.panels))].map((p) => 'panels/' + p + '.png');
  for (const name of [...manifest.images.map((im) => im.file), ...scenes]) {
    if (!skip.includes(name)) writePng(path.join(dir, name), { lit: lit[name] || 0 });
  }
  return dir;
}
const changedImages = (r) => r.gallery.filter((g) => !g.same).map((g) => g.name).sort();

test('two runs that draw the same pictures need no pass, and a sparkle’s worth of drift still counts as the same', () => {
  assert.deepEqual(changedImages(compareRuns(fakeRun(), fakeRun())), []);
  assert.deepEqual(changedImages(compareRuns(fakeRun(), fakeRun({ 'panels/approve-note.png': 11, 'store-2-approve.png': 11 }))), []);
});

test('a changed gallery image is named', () => {
  const r = compareRuns(fakeRun(), fakeRun({ 'store-3-compose.png': 200 }));
  assert.deepEqual(changedImages(r), ['store-3-compose.png']);
  assert.equal(r.gallery.find((g) => g.name === 'store-3-compose.png').pixels, 200);
});

test('a scene that changed marks the image drawn from it, even where scaling hides it in the image', () => {
  const r = compareRuns(fakeRun(), fakeRun({ 'panels/approve-pay.png': 43 }));
  assert.deepEqual(changedImages(r), ['store-4-wallet.png']);
  assert.deepEqual(r.gallery.find((g) => g.name === 'store-4-wallet.png').scenes, ['approve-pay']);
});

test('a picture one run did not draw counts as changed, never as the same', () => {
  const r = compareRuns(fakeRun({}, { skip: ['store-4-wallet.png'] }), fakeRun());
  const row = r.gallery.find((g) => g.name === 'store-4-wallet.png');
  assert.equal(row.same, false);
  assert.equal(row.missing, 'before');
  assert.equal(compareRuns(fakeRun(), fakeRun({}, { skip: ['panels/wallet.png'] })).scenes.find((s) => s.name === 'panels/wallet.png').same, false);
});

// ---- the release set ----

function runner(args) {
  const { spawnSync } = require('node:child_process');
  return spawnSync(process.execPath, [path.join(DIR, 'run.js'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
}

test('a release set refuses a malformed version and refuses test keys, before any browser starts', () => {
  const bad = runner(['--release', '1.17']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /takes a version such as 1\.17\.1/);
  const fixture = runner(['--release', '999.0.0', '--fixture-accounts']);   // a version that is never real, so a set you made yourself cannot fail this
  assert.notEqual(fixture.status, 0);
  assert.match(fixture.stderr, /needs the real demo keys/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'store', 'screenshots-999.0.0')), 'nothing was written');
});

// ---- repo rules ----

test('the screenshot pipeline names no client, person or company in its code', () => {
  const banned = /resolvr|astrolabe|apogee|yakihonne|jumble|damus|primal|nostr\.band|nsec\.app/i;
  const allowed = new Set(['personas.js']);   // personas.js holds public profile addresses as data, not names in prose
  for (const f of fs.readdirSync(DIR)) {
    if (!/\.(js|json)$/.test(f) || allowed.has(f)) continue;
    const text = fs.readFileSync(path.join(DIR, f), 'utf8')
      .replace(/DEFAULT_RELAY_HOSTS = \[[^\]]*\]/, '')   // the panel's own default relays are data about the panel
      .replace(/const SITE = '[^']*'/, '');   // the one site the approval cards name, chosen for the images
    assert.doesNotMatch(text, banned, f);
  }
});
