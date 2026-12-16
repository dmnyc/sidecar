'use strict';

// A BLURHASH IN EVERY UPLOADED PICTURE'S IMETA TAG (NIP-92), so other clients paint a
// blurred stand-in in the picture's box while the file loads. Runs the real composer-core.js:
// the encoder against hashes made by the reference implementation, then the hash's trip
// from the upload to the published tag, through a staged picture and a restored draft.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withI18n } = require('./helpers/i18n.js');

const ROOT = path.join(__dirname, '..');
const ctx = withI18n({ console, File });
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8'), ctx);
const SC = ctx.SidecarCore;

// A small picture with a gradient in each channel, so every component carries something.
function picture(w, h) {
  const p = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i / w) | 0;
    p[i * 4] = (x * 255 / (w - 1)) | 0;
    p[i * 4 + 1] = (y * 255 / (h - 1)) | 0;
    p[i * 4 + 2] = ((x + y) * 37) % 256;
    p[i * 4 + 3] = 255;
  }
  return p;
}

test('THE ENCODER WRITES WHAT THE REFERENCE WRITES', () => {
  // Expected values from the blurhash reference encoder (maximum taken over absolute
  // values, as in the C original and the algorithm's description).
  assert.equal(SC.encodeBlurhash(picture(8, 6), 8, 6, 4, 3), 'LyI5ey3BfNxtz3NGfKnQeWf3fOfC');
  assert.equal(SC.encodeBlurhash(picture(5, 9), 5, 9, 3, 4), 'TzIhZ,3TJjuwRRWmfyfdfNxnSzWt');
});

test('A FLAT PICTURE\'S AVERAGE COLOR IS ITS OWN COLOR', () => {
  const p = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) p.set([234, 119, 47, 255], i * 4);
  const bh = SC.encodeBlurhash(p, 4, 4, 4, 3);
  assert.ok(SC.validBlurhash(bh));
  // Characters 2 to 5 are the average color, as one base-83 number.
  const B83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
  const dc = [...bh.slice(2, 6)].reduce((v, ch) => v * 83 + B83.indexOf(ch), 0);
  assert.deepEqual([dc >> 16, (dc >> 8) & 255, dc & 255], [234, 119, 47]);
});

test('ONLY A WELL-FORMED HASH IS ACCEPTED', () => {
  assert.ok(SC.validBlurhash('LyI5ey3BfNxtz3NGfKnQeWf3fOfC'));
  assert.ok(!SC.validBlurhash('LyI5ey3BfNxtz3NGfKnQeWf3fOf'), 'one short of its declared size');
  assert.ok(!SC.validBlurhash('LyI5ey3BfNxtz3NG KnQeWf3fOfC'), 'a space would split the slot');
  assert.ok(!SC.validBlurhash(''));
  assert.ok(!SC.validBlurhash(null));
});

test('A PICTURE\'S TAG CARRIES IT, A VIDEO\'S NEVER DOES', () => {
  const bh = 'LyI5ey3BfNxtz3NGfKnQeWf3fOfC';
  const [pic, vid] = SC.imetaTagsForMedia([
    { url: 'https://x.test/a.jpg', mime: 'image/jpeg', dim: '800x600', blurhash: bh },
    { url: 'https://x.test/b.mp4', isVideo: true, mime: 'video/mp4', dim: '640x360', blurhash: bh },
  ]);
  assert.deepEqual([...pic], ['imeta', 'url https://x.test/a.jpg', 'm image/jpeg', 'dim 800x600', 'blurhash ' + bh]);
  assert.ok(!vid.some((s) => s.startsWith('blurhash ')));
  // A damaged one from a restored draft is left out, and alone it makes no tag.
  const [bad] = SC.imetaTagsForMedia([{ url: 'https://x.test/a.jpg', mime: 'image/jpeg', blurhash: 'L!!' }]);
  assert.ok(!bad.some((s) => s.startsWith('blurhash ')));
  assert.deepEqual([...SC.imetaTagsForMedia([{ url: 'https://x.test/a.jpg', blurhash: bh }])], []);
});

test('IT GOES FROM THE UPLOAD INTO THE SLOT, AND FROM A RETRY\'S RECORD TOO', async () => {
  const bh = 'LyI5ey3BfNxtz3NGfKnQeWf3fOfC';
  const store = SC.createStagedStore(SC.memoryStagedBackend());
  const id = await store.add(new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' }), { dim: '8x6' });
  const media = [{ localId: id, isVideo: false, mime: 'image/jpeg' }];
  await SC.finalizeStaged(media, {
    store,
    upload: async (file, info) => { Object.assign(info, { mime: 'image/jpeg', dim: '8x6', blurhash: bh }); return 'https://x.test/a.jpg'; },
  });
  assert.equal(media[0].blurhash, bh);
  // Uploaded on an earlier try: the record carries it, so the slot is filled without a re-upload.
  const again = [{ localId: id, isVideo: false, mime: 'image/jpeg' }];
  await SC.finalizeStaged(again, { store, upload: async () => { throw new Error('sent twice'); } });
  assert.equal(again[0].blurhash, bh);
});

test('A DRAFT READ BACK KEEPS IT', () => {
  const bh = 'LyI5ey3BfNxtz3NGfKnQeWf3fOfC';
  const url = 'https://x.test/a.jpg';
  const { media } = SC.splitDraftContent('hello\n\n' + url, [['imeta', 'url ' + url, 'm image/jpeg', 'blurhash ' + bh]]);
  assert.equal(media[0].blurhash, bh);
});

test('SETTINGS CAN TURN IT OFF, AND EVERY ROUTE TO A TAG LISTENS', () => {
  const bh = 'LyI5ey3BfNxtz3NGfKnQeWf3fOfC';
  const pic = { url: 'https://x.test/a.jpg', mime: 'image/jpeg', dim: '800x600', blurhash: bh };
  const [off] = SC.imetaTagsForMedia([pic], { blurhash: false });
  assert.deepEqual([...off], ['imeta', 'url https://x.test/a.jpg', 'm image/jpeg', 'dim 800x600']);
  const [unset] = SC.imetaTagsForMedia([pic], {});
  assert.ok(unset.includes('blurhash ' + bh), 'on until turned off');
  // Off in Settings is off for the panel, the full-size tab, and a draft saved to relays.
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(read('sidepanel.js'), /imetaTagsForMedia\(draft\.media, \{ videoImeta: settings\?\.videoImeta, blurhash: settings\?\.imageBlurhash \}\)/);
  assert.match(read('compose.js'), /SC\.imetaTagsForMedia\(draft\.media, \{ videoImeta: settings\.videoImeta, blurhash: settings\.imageBlurhash \}\)/);
  assert.match(read('composer-core.js'), /videoImeta: settings\.videoImeta, blurhash: settings\.imageBlurhash,/);
  assert.match(read('sidepanel.js'), /\$\('blurhash-toggle'\)\.checked = settings\.imageBlurhash !== false;/);
  assert.match(read('sidepanel.html'), /id="blurhash-toggle"/);
});
