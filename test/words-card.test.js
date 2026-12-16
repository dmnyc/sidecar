// The recovery-words card (pdf-backup.js buildWords): a catalog card printed in the top
// half of the page, to fold shut. These read the assembled bytes the way a reader would:
// the typed card carries every word and the account's npub, the blank card carries none,
// the page is the paper the region uses, and the xref offsets point where they claim.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'pdf-backup.js'), 'utf8');
const WORDS = 'eyebrow obvious such suggest poet seven breeze blame virtual frown dynamic donor harsh pigeon express broccoli easy apology scatter force recipe shadow claim radio'.split(' ');
const NPUB = 'npub1' + 'a'.repeat(58);

function load() {
  const sandbox = { TextEncoder, Blob, Intl, console, window: {} };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return sandbox.window.SidecarBackupPdf;
}
async function bytes(blob) { return Buffer.from(await blob.arrayBuffer()).toString('latin1'); }
const shown = (pdf) => [...pdf.matchAll(/\((.*?)\) Tj/g)].map((m) => m[1]);

test('the typed card carries all 24 words, in order, and the npub', async () => {
  const P = load();
  const pdf = await bytes(P.buildWords({ words: WORDS, npub: NPUB, paper: 'letter' }));
  const text = shown(pdf);
  const typed = text.filter((s) => WORDS.includes(s));
  assert.deepStrictEqual(typed, WORDS);
  assert.ok(text.includes(NPUB));
  assert.ok(text.includes('NOT FOR CIRCULATION'));
  assert.ok(text.some((s) => s.startsWith('FOLD IN HALF HERE')));
});

test('the blank card carries no words; the npub only when it is given', async () => {
  const P = load();
  const bare = await bytes(P.buildWords({ paper: 'a4' }));
  for (const w of WORDS) assert.ok(!shown(bare).includes(w), w);
  assert.ok(!/npub1/.test(bare));
  assert.ok(shown(bare).includes('FILED ____________'));
  // From the words dialog the blank card knows its account: the npub is public, the words stay off.
  const forAccount = await bytes(P.buildWords({ npub: NPUB, paper: 'letter' }));
  for (const w of WORDS) assert.ok(!shown(forAccount).includes(w), w);
  assert.ok(shown(forAccount).includes(NPUB));
  assert.ok(shown(forAccount).includes('FILED ____________'));
});

test('the page is Letter or A4, and the drawing is shifted to the sheet\'s middle', async () => {
  const P = load();
  const letter = await bytes(P.buildWords({ paper: 'letter' }));
  const a4 = await bytes(P.buildWords({ paper: 'a4' }));
  assert.match(letter, /\/MediaBox \[0 0 612 792\]/);
  assert.match(letter, /\n1 0 0 1 0\.00 0\.00 cm\n/);
  assert.match(a4, /\/MediaBox \[0 0 595\.28 841\.89\]/);
  assert.match(a4, /\n1 0 0 1 -8\.36 24\.94 cm\n/);
});

test('the region picks the paper', () => {
  const P = load();
  for (const l of ['en', 'en-US', 'es-MX', 'fr-CA', 'fil']) assert.strictEqual(P.paperFor(l), 'letter', l);
  for (const l of ['en-GB', 'de', 'pt-BR', 'ja', 'es', 'not a tag']) assert.strictEqual(P.paperFor(l), 'a4', l);
});

test('the xref offsets point at their objects', async () => {
  const P = load();
  const pdf = await bytes(P.buildWords({ words: WORDS, npub: NPUB }));
  const xref = pdf.slice(pdf.indexOf('\nxref\n'));
  const offsets = [...xref.matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
  assert.strictEqual(offsets.length, 10);
  offsets.forEach((o, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`));
});

test('filenames: the account\'s, or the blank card\'s', () => {
  const P = load();
  assert.strictEqual(P.wordsFilename(NPUB), 'sidecar-recovery-words-npub1aaaaaaa.pdf');
  assert.strictEqual(P.wordsFilename(NPUB, true), 'sidecar-recovery-card-blank-npub1aaaaaaa.pdf');
  assert.strictEqual(P.wordsFilename(''), 'sidecar-recovery-card-blank.pdf');
});
