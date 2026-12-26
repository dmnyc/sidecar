'use strict';

// PICTURES KEPT IN THIS BROWSER UNTIL THE POST GOES OUT. A picture added to a note is
// prepared and kept in an IndexedDB store, and uploads only at Post (or Save to relays), so a
// picture removed again or a draft never posted leaves nothing on anyone's server. These run
// composer-core.js itself, its store over an in-memory backend and its uploader against
// stubbed HTTP: nothing here leaves the process.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const PK = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const SERVER = 'https://blossom.example';

const plain = (x) => JSON.parse(JSON.stringify(x));

// The core in a context of its own, with an uploader whose network is a list.
function harness({ blossom = true, fail = () => false } = {}) {
  const state = { requests: [], signs: [], uploads: 0 };
  const ctx = {
    window: { SidecarI18n: { t: (key, values = {}) => key.replace(/\{\{(\w+)\}\}/g, (_, k) => values[k]), tn: (one, other, n, v = {}) => (n === 1 ? one : other).replace(/\{\{(\w+)\}\}/g, (_, k) => (k === 'count' ? n : v[k])) } },
    Date, URL, TextEncoder, crypto: webcrypto, Uint8Array, Blob, File,
    AbortController, setTimeout, clearTimeout, btoa, FormData,
    console: { warn() {}, log() {} },
    fetch: async (url, options) => {
      state.requests.push({ url, method: options && options.method });
      if (url.endsWith('/upload')) {
        state.uploads++;
        if (fail(state.uploads)) return { ok: false, status: 500, headers: { get: () => null }, json: async () => null };
        const body = options.body;
        const bytes = new Uint8Array(await body.arrayBuffer());
        const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');
        return { ok: true, json: async () => ({ url: SERVER + '/' + hash + '.png' }) };
      }
      return { ok: false, status: 404, headers: { get: () => null }, text: async () => '' };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  const SC = ctx.window.SidecarCore;
  const backend = SC.memoryStagedBackend();
  let now = 1_800_000_000_000;
  SC.useStagedBackend(backend, { now: () => now });
  const composer = SC.installComposer({
    activePubkey: () => PK,
    relayUrls: async () => ['wss://relay.example'],
    poolGet: async () => (blossom ? { tags: [['server', SERVER]] } : null),
    call: async (message) => {
      if (message.type === 'SIDECAR_GET_ACCOUNT_RELAYS') return { 'wss://relay.example': { read: true, write: true } };
      state.signs.push(message);
      return message.event;
    },
  });
  return { SC, composer, backend, state, advance: (ms) => { now += ms; } };
}

// A small picture: a PNG signature and a few bytes, under every size a recompress or a
// downscale looks at (and with no createImageBitmap here, neither runs).
// The least that is a PNG: the signature, three bytes of picture and the end.
const png = (name = 'cat.png', fill = 1) => new File([new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0, 0, 0, 3, 0x49, 0x44, 0x41, 0x54, fill, fill, fill, 0, 0, 0, 0,
  0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44, 0, 0, 0, 0])], name, { type: 'image/png' });

// ---- the downscale decision ----

test('a picture past 2048 pixels on its longest edge is redrawn at 2048, in proportion', () => {
  const { SC } = harness();
  assert.equal(SC.DOWNSCALE_MAX_EDGE, 2048);
  assert.deepEqual(plain(SC.downscalePlan({ type: 'image/jpeg', width: 4032, height: 3024 })),
    { keep: false, width: 2048, height: 1536, type: 'image/jpeg', quality: 0.85 });
  // Portrait: the height is the long edge.
  assert.deepEqual(plain(SC.downscalePlan({ type: 'image/jpeg', width: 3000, height: 4000 })),
    { keep: false, width: 1536, height: 2048, type: 'image/jpeg', quality: 0.85 });
  // A very thin strip never rounds to zero.
  assert.equal(SC.downscalePlan({ type: 'image/png', width: 10000, height: 1 }).height, 1);
});

test('an opaque PNG or WebP becomes JPEG; one with transparency keeps a format that holds it', () => {
  const { SC } = harness();
  assert.equal(SC.downscalePlan({ type: 'image/png', width: 5000, height: 3000 }).type, 'image/jpeg');
  assert.equal(SC.downscalePlan({ type: 'image/webp', width: 5000, height: 3000 }).type, 'image/jpeg');
  const clearPng = SC.downscalePlan({ type: 'image/png', width: 5000, height: 3000, hasAlpha: true });
  assert.equal(clearPng.type, 'image/png');
  assert.equal(clearPng.quality, undefined, 'PNG is lossless');
  assert.equal(SC.downscalePlan({ type: 'image/webp', width: 5000, height: 3000, hasAlpha: true }).type, 'image/webp');
});

test('kept as it is: small enough, an HDR PNG, an animation or another type, too large to decode, unreadable', () => {
  const { SC } = harness();
  const keep = (p) => SC.downscalePlan(p);
  assert.deepEqual(plain(keep({ type: 'image/jpeg', width: 2048, height: 1000 })), { keep: true, reason: 'small' }, 'exactly 2048 is left alone');
  assert.deepEqual(plain(keep({ type: 'image/png', width: 6000, height: 4000, hdr: true })), { keep: true, reason: 'hdr' });
  assert.deepEqual(plain(keep({ type: 'image/gif', width: 6000, height: 4000 })), { keep: true, reason: 'type' }, 'a canvas would keep one frame of an animation');
  assert.deepEqual(plain(keep({ type: 'image/svg+xml', width: 6000, height: 4000 })), { keep: true, reason: 'type' });
  assert.deepEqual(plain(keep({ type: 'image/jpeg', width: 12000, height: 10000 })), { keep: true, reason: 'too-large' });
  assert.deepEqual(plain(keep({ type: 'image/jpeg', width: 0, height: 0 })), { keep: true, reason: 'unreadable' });
});

test('the redraw is kept only when it is smaller', () => {
  const { SC } = harness();
  const big = new Blob([new Uint8Array(1000)]);
  const small = new Blob([new Uint8Array(400)]);
  assert.equal(SC.keepSmaller(big, small), small);
  assert.equal(SC.keepSmaller(small, big), small, 'a canvas can make a screenshot bigger');
  assert.equal(SC.keepSmaller(big, null), big);
  assert.equal(SC.keepSmaller(big, new Blob([])), big, 'an empty encode is not a picture');
});

// ---- the store ----

test('the store keeps a picture, marks it uploaded without its blob, and removes it', async () => {
  const { SC, backend } = harness();
  const store = SC.stagedStore();
  const id = await store.add(png(), { dim: '10x10' });
  assert.match(id, /^st[0-9a-z]+$/);
  const rec = await store.get(id);
  assert.equal(rec.mime, 'image/png');
  assert.equal(rec.name, 'cat.png');
  assert.equal(rec.dim, '10x10');
  assert.ok(rec.blob, 'the prepared file itself');
  await store.markUploaded(id, { url: 'https://x/1.png', mime: 'image/png', x: 'f'.repeat(64), dim: '10x10' });
  const done = await store.get(id);
  assert.equal(done.url, 'https://x/1.png');
  assert.equal(done.blob, undefined, 'the blob is gone once it has gone up');
  await store.remove(id);
  assert.equal(await store.get(id), null);
  assert.equal(backend.map.size, 0);
});

test('the sweep takes what no saved draft points at, once it is past the grace period', async () => {
  const { SC, advance } = harness();
  const store = SC.stagedStore();
  const kept = await store.add(png('kept.png'));
  const orphan = await store.add(png('orphan.png'));
  const fresh = { referenced: new Set([kept]) };
  assert.equal(await store.sweep(fresh.referenced), 0, 'a composer may not have saved its draft yet');
  advance(2 * 60 * 60 * 1000);
  const young = await store.add(png('young.png'));
  assert.equal(await store.sweep(fresh.referenced), 1);
  assert.ok(await store.get(kept), 'a draft still points at it');
  assert.equal(await store.get(orphan), null);
  assert.ok(await store.get(young), 'added a moment ago');
});

test('every slot of every saved draft counts: notes, replies, polls, drafts set aside, every account', () => {
  const { SC } = harness();
  const ids = SC.stagedIdsIn({
    [PK]: { text: '', media: [{ localId: 'stA' }, { url: 'https://x/a.png' }] },
    [PK + '|r:' + '1'.repeat(64)]: { media: [{ localId: 'stB', alt: 'x' }] },
    [PK + '|n:5']: { media: [{ quote: 'nostr:note1x' }, { localId: 'stC' }] },
    [OTHER]: { media: [{ localId: 'stD' }] },
    junk: null,
  });
  assert.deepEqual([...ids].sort(), ['stA', 'stB', 'stC', 'stD']);
});

test('the startup sweep deletes nothing when the drafts cannot be read', async () => {
  const { SC, advance } = harness();
  const id = await SC.stagedStore().add(png());
  advance(2 * 60 * 60 * 1000);
  assert.equal(await SC.sweepStagedOnce(async () => null), 0, 'a locked store answers null');
  assert.equal(await SC.sweepStagedOnce(async () => { throw new Error('nope'); }), 0);
  assert.ok(await SC.stagedStore().get(id));
  assert.equal(await SC.sweepStagedOnce(async () => ({ [PK]: { media: [] } })), 1);
  assert.equal(await SC.stagedStore().get(id), null);
  // Once per page.
  await SC.stagedStore().add(png());
  advance(2 * 60 * 60 * 1000);
  assert.equal(await SC.sweepStagedOnce(async () => ({})), 0);
});

// ---- adding a picture ----

test('adding a picture keeps it in this browser and sends nothing', async () => {
  const { composer, state, SC } = harness();
  const slot = await composer.stageMedia(png(), PK);
  assert.equal(state.requests.length, 0, 'no upload, no server list lookup');
  assert.equal(state.signs.length, 0, 'nothing signed');
  assert.ok(slot.localId);
  assert.equal(slot.url, undefined);
  assert.equal(slot.mime, 'image/png');
  assert.equal(slot.name, 'cat.png');
  assert.equal(slot.isVideo, false);
  assert.ok(SC.isStagedSlot(slot));
  assert.ok(await SC.stagedStore().get(slot.localId));
});

test('a staged slot is an attachment that publishes nothing until it has a URL', () => {
  const { SC } = harness();
  const media = [{ localId: 'stA', isVideo: false, mime: 'image/png', alt: 'a cat' }];
  assert.equal(SC.composeNoteContent('hello', media), 'hello', 'never a note with a hole in it: Post finalizes first');
  assert.deepEqual(plain(SC.imetaTagsForMedia(media)), []);
  assert.equal(SC.previewNoteContent('hello', media), 'hello\n\n' + SC.STAGED_PREVIEW_PREFIX + 'stA.png', 'Preview shows it');
  assert.equal(SC.pictureCount(media), 1, 'counted as an attachment');
  assert.ok(SC.draftHasContent({ text: '', media }));
  assert.equal(SC.draftSnippet({ text: '', media }), '1 attachment');
});

test('two drafts with different staged pictures are different drafts', async () => {
  const { SC } = harness();
  const a = { text: 'same', media: [{ localId: 'stA' }] };
  const b = { text: 'same', media: [{ localId: 'stB' }] };
  assert.notEqual(SC.draftSum(a), SC.draftSum(b), 'the relay copy would read as unchanged');
  assert.notEqual(await SC.postFingerprint(PK, a, null), await SC.postFingerprint(PK, b, null), 'the second would ask "Post it again?"');
});

// ---- finalize ----

test('Post uploads every staged picture in order, then the note carries the URLs and their imeta', async () => {
  const { composer, state, SC } = harness();
  const media = [
    await composer.stageMedia(png('one.png', 1), PK),
    { url: 'https://elsewhere.example/two.gif', isVideo: false },
    await composer.stageMedia(png('three.png', 3), PK),
  ];
  media[0].alt = 'the first';
  const firstId = media[0].localId;
  const progress = [];
  const sent = await composer.finalizeMedia(media, PK, { onProgress: (d, n) => progress.push(d + '/' + n) });
  assert.equal(sent, 2);
  assert.deepEqual(progress, ['1/2', '2/2']);
  const puts = state.requests.filter((r) => r.method === 'PUT');
  assert.equal(puts.length, 2);
  assert.ok(!SC.hasStaged(media));
  assert.match(media[0].url, /^https:\/\/blossom\.example\/[0-9a-f]{64}\.png$/);
  assert.equal(media[1].url, 'https://elsewhere.example/two.gif', 'a slot with a URL is not touched');
  assert.notEqual(media[0].url, media[2].url);
  assert.equal(media[0].localId, undefined);
  assert.equal(media[0].mime, 'image/png');
  assert.match(media[0].x, /^[0-9a-f]{64}$/, 'the hash, since the Blossom URL names it');
  assert.equal(SC.composeNoteContent('hi', media), 'hi\n\n' + [media[0].url, media[1].url, media[2].url].join('\n'), 'in the strip’s order');
  const tags = plain(SC.imetaTagsForMedia(media));
  assert.deepEqual(tags[0], ['imeta', 'url ' + media[0].url, 'm image/png', 'x ' + media[0].x, 'alt the first']);
  assert.deepEqual(tags[1], ['imeta', 'url ' + media[2].url, 'm image/png', 'x ' + media[2].x]);
  // Its blob is gone from the store; what is left says where it went.
  const rec = await SC.stagedStore().get(firstId);
  assert.equal(rec.blob, undefined);
  assert.equal(rec.url, media[0].url);
});

test('uploads are signed as the account posting when Post is pressed', async () => {
  const { composer, state } = harness();
  const media = [await composer.stageMedia(png(), PK)];
  await composer.finalizeMedia(media, OTHER);
  const auth = state.signs.find((m) => m.event && m.event.kind === 24242);
  assert.ok(auth, 'a Blossom authorization was signed');
  assert.equal(auth.expectedPubkey, OTHER);
  assert.equal(auth.asPubkey, OTHER, 'not the account that was active when the picture was added');
});

test('a failed upload keeps the ones before it, and a retry sends only the rest', async () => {
  let failSecond = true;
  const { composer, state, SC } = harness({ fail: (n) => failSecond && n === 2 });
  const media = [await composer.stageMedia(png('a.png', 1), PK), await composer.stageMedia(png('b.png', 2), PK), await composer.stageMedia(png('c.png', 3), PK)];
  const ids = media.map((m) => m.localId);
  // Blossom refuses the second; the fallback host is not here either, so the upload fails.
  await assert.rejects(composer.finalizeMedia(media, PK), (e) => e.uploadFailed === true);
  assert.ok(media[0].url, 'the first went up and keeps its URL');
  assert.ok(SC.isStagedSlot(media[1]), 'the second is still waiting');
  assert.ok(SC.isStagedSlot(media[2]), 'nothing after the failure was tried');
  assert.equal((await SC.stagedStore().get(ids[0])).url, media[0].url, 'and its record says so, for any other copy of the slot');
  const before = state.uploads;
  failSecond = false;
  await composer.finalizeMedia(media, PK);
  assert.equal(state.uploads - before, 2, 'the first was not sent again');
  assert.ok(!SC.hasStaged(media));
});

test('Upload media now sends that one picture: its slot gets the URL, the others keep waiting', async () => {
  const { composer, state, SC } = harness();
  const media = [await composer.stageMedia(png('a.png', 1), PK), await composer.stageMedia(png('b.png', 2), PK)];
  const id = media[0].localId;
  assert.equal(await composer.uploadStagedNow(media[0], OTHER), 1);
  assert.equal(state.uploads, 1, 'only the one asked for');
  assert.match(media[0].url, /^https:\/\/blossom\.example\/[0-9a-f]{64}\.png$/);
  assert.equal(media[0].localId, undefined);
  assert.ok(SC.isStagedSlot(media[1]), 'the other still waits for Post');
  const rec = await SC.stagedStore().get(id);
  assert.equal(rec.blob, undefined, 'the browser’s copy is let go');
  assert.equal(rec.url, media[0].url);
  const auth = state.signs.find((m) => m.event && m.event.kind === 24242);
  assert.equal(auth.asPubkey, OTHER, 'signed as the account it was asked for');
  // A slot that already has its link is left alone.
  assert.equal(await composer.uploadStagedNow(media[0], PK), 0);
  assert.equal(state.uploads, 1);
});

test('Upload media now tapped twice uploads once, and Post waits for it rather than sending it again', async () => {
  const { composer, state, SC } = harness();
  const media = [await composer.stageMedia(png('a.png', 1), PK), await composer.stageMedia(png('b.png', 2), PK)];
  const first = composer.uploadStagedNow(media[0], PK);
  const again = composer.uploadStagedNow(media[0], PK);
  assert.equal(first, again, 'the same upload');
  // Post pressed while it is still going.
  const posted = composer.finalizeMedia(media, PK);
  await Promise.all([first, posted]);
  assert.equal(state.uploads, 2, 'each picture went up once');
  assert.ok(!SC.hasStaged(media));
  assert.notEqual(media[0].url, media[1].url);
});

test('Upload media now that fails leaves the picture waiting, and trying again sends it', async () => {
  let failing = true;
  const { composer, state, SC } = harness({ fail: () => failing });
  const media = [await composer.stageMedia(png(), PK)];
  await assert.rejects(composer.uploadStagedNow(media[0], PK), (e) => e.uploadFailed === true);
  assert.ok(SC.isStagedSlot(media[0]));
  assert.ok((await SC.stagedStore().get(media[0].localId)).blob, 'its copy here is kept');
  failing = false;
  const before = state.uploads;
  assert.equal(await composer.uploadStagedNow(media[0], PK), 1, 'not stuck on the failed attempt');
  assert.equal(state.uploads - before, 1);
  assert.ok(media[0].url);
});

test('a slot another page already uploaded resolves to its URL without uploading', async () => {
  const { composer, state, SC } = harness();
  const media = [await composer.stageMedia(png(), PK)];
  const stale = plain(media); // the copy another composer still holds
  await composer.finalizeMedia(media, PK);
  const puts = state.uploads;
  await composer.finalizeMedia(stale, PK);
  assert.equal(state.uploads, puts, 'no second upload');
  assert.equal(stale[0].url, media[0].url);
  const again = [{ localId: (await SC.stagedStore().add(png('z.png', 9))), isVideo: false }];
  await SC.stagedStore().markUploaded(again[0].localId, { url: 'https://done.example/z.png', mime: 'image/png' });
  assert.equal(await SC.resolveUploadedMedia(again), true);
  assert.equal(again[0].url, 'https://done.example/z.png');
});

test('a picture missing from this browser stops the post, and nothing is uploaded', async () => {
  const { composer, state, SC } = harness();
  const media = [await composer.stageMedia(png('kept.png', 1), PK), { localId: 'stGone', isVideo: false, mime: 'image/png' }];
  assert.deepEqual(plain(await SC.missingStagedMedia(media)), [1]);
  // The one before it goes up (it is in order), and then the missing one stops everything.
  await assert.rejects(composer.finalizeMedia(media, PK), (e) => e.stagedMissing === true && /no longer saved in this browser/.test(e.message));
  assert.ok(SC.hasStaged(media), 'the missing slot is never published without its picture');
  const onlyMissing = [{ localId: 'stGone2', isVideo: false }];
  const before = state.uploads;
  await assert.rejects(composer.finalizeMedia(onlyMissing, PK));
  assert.equal(state.uploads, before);
});

test('removing a picture, or throwing a draft away, deletes its copy here', async () => {
  const { composer, SC, backend } = harness();
  const a = await composer.stageMedia(png('a.png'), PK);
  const b = await composer.stageMedia(png('b.png'), PK);
  await SC.discardStaged([a, { url: 'https://x/keep.png' }, null]);
  assert.equal(await SC.stagedStore().get(a.localId), null);
  assert.ok(await SC.stagedStore().get(b.localId));
  await SC.discardStaged([b]);
  assert.equal(backend.map.size, 0);
});

test('a stored copy of the draft takes the URLs a finalized copy got', () => {
  const { SC } = harness();
  const stored = [{ localId: 'stA', alt: 'kept alt', name: 'a.png' }, { localId: 'stB' }, { url: 'https://x/c.png' }];
  const finalized = [{ url: 'https://up/a.png', mime: 'image/png', x: 'e'.repeat(64), dim: '4x4' }, { localId: 'stB' }, { url: 'https://x/c.png' }];
  const merged = plain(SC.mergeUploaded(stored, ['stA', 'stB', null], finalized));
  assert.deepEqual(merged[0], { alt: 'kept alt', url: 'https://up/a.png', isVideo: false, mime: 'image/png', x: 'e'.repeat(64), dim: '4x4' });
  assert.deepEqual(merged[1], { localId: 'stB' }, 'still waiting: the upload stopped before it');
  assert.deepEqual(merged[2], { url: 'https://x/c.png' });
});

test('a video still uploads the moment it is added', async () => {
  const { composer, state } = harness();
  const video = new File([fs.readFileSync(path.join(__dirname, 'fixtures', 'private-metadata', 'plain.mp4'))], 'clip.mp4', { type: 'video/mp4' });
  const url = await composer.uploadMedia(video, PK, { info: {} });
  assert.ok(url);
  assert.equal(state.uploads, 1);
});
