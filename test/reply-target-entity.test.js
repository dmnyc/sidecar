'use strict';

// The address a reply's "Open in <client>" link opens: the note being answered, as a nevent
// that names its author and kind; an article or other addressable note by its naddr, so the
// link opens it as it stands now rather than the revision that was answered; and nothing at
// all for an event without a usable id, which the composers read as "draw no link". The
// event is whatever a relay or a page handed over, so the hostile shapes are tested too.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'nostr-tools.js'), 'utf8'), { filename: 'nostr-tools.js' });
const { nip19 } = globalThis.NostrTools;

function lift(decl) {
  const at = core.indexOf(decl);
  if (at === -1) throw new Error('Could not find ' + decl);
  const open = core.indexOf('{', core.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < core.length; i++) {
    if (core[i] === '{') depth++;
    else if (core[i] === '}' && --depth === 0) return core.slice(at, i + 1);
  }
  throw new Error('Unbalanced braces after ' + decl);
}
const replyTargetEntity = vm.runInNewContext('(' + lift('function replyTargetEntity(') + ')');

const ID = 'ab'.repeat(32);
const PK = 'cd'.repeat(32);

test('a note goes by its nevent, with its author and kind', () => {
  const code = replyTargetEntity({ id: ID, pubkey: PK, kind: 1, tags: [], content: 'hi' }, nip19);
  const d = nip19.decode(code);
  assert.equal(d.type, 'nevent');
  assert.equal(d.data.id, ID);
  assert.equal(d.data.author, PK);
  assert.equal(d.data.kind, 1);
});

test('an uppercase id still opens the note', () => {
  const d = nip19.decode(replyTargetEntity({ id: ID.toUpperCase(), pubkey: PK.toUpperCase(), kind: 1 }, nip19));
  assert.equal(d.data.id, ID);
  assert.equal(d.data.author, PK);
});

test('an article goes by its address, not the revision that was answered', () => {
  const d = nip19.decode(replyTargetEntity({ id: ID, pubkey: PK, kind: 30023, tags: [['d', 'essay']] }, nip19));
  assert.equal(d.type, 'naddr');
  assert.deepEqual([d.data.kind, d.data.pubkey, d.data.identifier], [30023, PK, 'essay']);
});

test('an addressable note with no d tag falls back to its id', () => {
  const d = nip19.decode(replyTargetEntity({ id: ID, pubkey: PK, kind: 30023, tags: [] }, nip19));
  assert.equal(d.type, 'nevent');
  assert.equal(d.data.id, ID);
});

test('no usable id, no link', () => {
  for (const ev of [null, undefined, {}, { id: '' }, { id: 'xyz' }, { id: ID + '00' }, { id: 'nevent1abc' }, { id: 12 }]) {
    assert.equal(replyTargetEntity(ev, nip19), '', JSON.stringify(ev));
  }
});

test('a junk author or kind is left out rather than breaking the link', () => {
  const d = nip19.decode(replyTargetEntity({ id: ID, pubkey: '<script>', kind: 'one', tags: 'nope' }, nip19));
  assert.equal(d.type, 'nevent');
  assert.equal(d.data.id, ID);
  assert.equal(d.data.author, undefined);
  assert.equal(d.data.kind, undefined);
});

test('both composers use it, and the core exports it', () => {
  assert.match(core, /replyHintAuthors, replyTargetEntity, fillOpenInClient, fitOpenInClient, WEB_COMMENT_KIND/);
  const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
  const tab = fs.readFileSync(path.join(ROOT, 'compose.js'), 'utf8');
  assert.match(panel, /window\.SidecarCore\.replyTargetEntity\(replyTo, NT\.nip19\)/);
  assert.match(tab, /SC\.replyTargetEntity\(replyTo, NT\.nip19\)/);
});
