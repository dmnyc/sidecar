'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
// replyTags moved to composer-core so the expanded tab can build the same threading;
// devComposerReply still lives in the panel and calls it through a shim.
const core = fs.readFileSync(path.join(__dirname, '..', 'composer-core.js'), 'utf8');
function lift(name, from) {
  const src = from || source;
  const start = src.indexOf(name);
  assert.ok(start >= 0, 'could not find ' + name);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
}
function setup(dev = true) {
  const ctx = { state: { activePubkey: 'me' }, WEB_COMMENT_KIND: 1111,
    isDevBuild: () => dev, fetchNoteById: async () => ({ pubkey: 'root-author' }) };
  withI18n(ctx); // the errors go through t() now
  vm.createContext(ctx);
  vm.runInContext(
    lift('function replyTags(', core) + '\n' +
    // The kind override's tags are composer-core's devReplyTags now, reached by the panel
    // through window.SidecarCore; both run here from the real files.
    lift('async function devReplyTags(', core) + '\n' +
    'var window = { SidecarCore: { devReplyTags } };\n' +
    // The shim the panel now holds, so devComposerReply's own calls still resolve and
    // still leave the active account out of the p tags.
    'const SC_replyTags = replyTags;\n' +
    'function replyTagsShim(t) { return SC_replyTags(t, state.activePubkey); }\n' +
    lift('async function devComposerReply(').replace(/\breplyTags\(/g, 'replyTagsShim('),
    ctx);
  return ctx;
}
const note = { id: 'note', pubkey: 'gatsby', kind: 1, tags: [] };
const comment = { id: 'comment', pubkey: 'amelia', kind: 1111,
  tags: [['E', 'note', '', 'gatsby'], ['K', '1'], ['P', 'gatsby'], ['e', 'note'], ['k', '1']] };

test('store builds ignore overrides and retain production reply types', async () => {
  const ctx = setup(false);
  assert.equal((await ctx.devComposerReply(note, 1111)).kind, 1);
  assert.equal((await ctx.devComposerReply(comment, 1)).kind, 1111);
  assert.equal(await ctx.devComposerReply(null, 1111), null);
});

test('automatic retains normal threading in dev builds', async () => {
  const ctx = setup();
  for (const target of [note, comment]) {
    assert.equal(JSON.stringify(await ctx.devComposerReply(target, 0)), JSON.stringify(ctx.replyTags(target)));
  }
});

test('a kind 1111 reply to a kind 1 note names its root, parent, and both authors', async () => {
  const result = await setup().devComposerReply(note, 1111);
  assert.equal(result.kind, 1111);
  assert.deepEqual(JSON.parse(JSON.stringify(result.tags)), [
    ['E', 'note', '', 'gatsby'], ['K', '1'], ['P', 'gatsby'],
    ['e', 'note', '', 'gatsby'], ['k', '1'], ['p', 'gatsby'],
  ]);
});

test('A KIND 1111 COMMENT ON ANY OTHER KIND NAMES THAT KIND AS ITS ROOT', async () => {
  // A pasted link can name an article, a picture, anything: K is the kind of the root, so
  // it said 1 for an article before, and a NIP-22 reader filed the comment under notes.
  const article = { id: 'article', pubkey: 'gatsby', kind: 30023, tags: [['d', 'essay']] };
  const result = await setup().devComposerReply(article, 1111);
  assert.equal(result.kind, 1111);
  // An article is addressable, so the comment names it by address as well (NIP-22).
  assert.deepEqual(JSON.parse(JSON.stringify(result.tags)), [
    ['A', '30023:gatsby:essay'], ['E', 'article', '', 'gatsby'], ['K', '30023'], ['P', 'gatsby'],
    ['a', '30023:gatsby:essay'], ['e', 'article', '', 'gatsby'], ['k', '30023'], ['p', 'gatsby'],
  ]);
});

test('converting a nested note reply keeps the original root and fetches its author', async () => {
  const ctx = setup();
  const result = await ctx.devComposerReply({ ...note, id: 'nested', tags: [['e', 'root', '', 'root']] }, 1111);
  assert.equal(result.tags.find((t) => t[0] === 'E')[1], 'root');
  assert.equal(result.tags.find((t) => t[0] === 'P')[1], 'root-author');
  assert.equal(result.tags.find((t) => t[0] === 'e')[1], 'nested');
  ctx.fetchNoteById = async () => null;
  await assert.rejects(ctx.devComposerReply({ ...note, tags: [['e', 'unknown', '', 'root']] }, 1111), /thread author/);
});

test('forced kind 1 fixtures preserve the mixed thread root and notify its author', async () => {
  const result = await setup().devComposerReply(comment, 1);
  assert.equal(result.kind, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.tags)), [
    ['e', 'note', '', 'root'], ['e', 'comment', '', 'reply', 'amelia'], ['p', 'amelia'], ['p', 'gatsby'],
  ]);
});

test('standalone kind 1111 cannot be published without a scope', async () => {
  await assert.rejects(setup().devComposerReply(null, 1111), /Reply to a note/);
});

test('selector is dev-only, session-local, and explains nonstandard replies', () => {
  const selector = lift('function buildDevKindSelector(');
  assert.match(selector, /if \(!isDevBuild\(\) \|\| !devKindEnabled\) return null/);
  assert.match(selector, /Nonstandard demo reply/);
  assert.match(selector, /disabled: !replyTo/);
  assert.match(selector, /select.disabled = !!draft.poll/);
  // Automatic each time the composer opens.
  assert.match(source, /let devKind = 0;/);
  const publish = lift('async function doPublish(');
  assert.match(publish, /const kindChosen = devKindEnabled && settings\?\.devComposerKinds === true;/);
  assert.match(publish, /isDevBuild\(\) && kindChosen && devKind/);
});

const page = fs.readFileSync(path.join(__dirname, '..', 'compose.js'), 'utf8');

test('the expanded composer has the same two dev aids, gated by the build and read again at Post', () => {
  // The build decides, as in the panel: an unpacked Chrome build has no update_url.
  assert.match(page, /devBuild = !chrome\.runtime\.getManifest\(\)\.update_url;/);
  assert.match(page, /if \(!devBuild\) \{ box\.classList\.add\('hidden'\); return; \}/);
  for (const key of ['devComposerKinds', 'devSilentTags']) {
    assert.match(page, new RegExp('settings\\?\\.' + key + ' === true'), 'the tab never reads ' + key);
  }
  // At Post: the switches are re-read, and the tags come from the shared core.
  // Settings are read once at Post, for the client tag and the dev switches together.
  assert.match(page, /const settings = \(await call\(\{ type: 'SIDECAR_GET_SETTINGS' \}\)\.catch\(\(\) => null\)\) \|\| \{\};/);
  assert.match(page, /SC\.parseSilentTags\(devSilentText, NT\)\s*\n\s*\.filter\(\(hex\) => !replyP\.has\(hex\) && !body\.p\.some\(\(tg\) => tg\[1\] === hex\)\)/);
  // In the panel's order: threading, client, mentions, silent tags, quotes.
  assert.match(page, /\.\.\.clientTag,\s*\n\s*\.\.\.body\.p,\s*\n\s*\.\.\.silentP,\s*\n\s*\.\.\.body\.q,/);
});
