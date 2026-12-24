'use strict';

// MEMEIFY UNIT TESTS — pure box geometry, text wrapping, canvas draw contract,
// crop/rotate/size helpers, non-destructive staged-media store round-trip, and HTML/font wiring.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const memeifySrc = fs.readFileSync(path.join(ROOT, 'memeify.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const M = require(path.join(ROOT, 'memeify.js'));

function coreHarness() {
  const ctx = {
    window: {
      SidecarI18n: {
        t: (k, v = {}) => k.replace(/\{\{(\w+)\}\}/g, (_, key) => v[key]),
        tn: (one, other, n, v = {}) => (n === 1 ? one : other).replace(/\{\{(\w+)\}\}/g, (_, key) => (key === 'count' ? n : v[key])),
      },
    },
    Date, URL, TextEncoder, crypto: webcrypto, Uint8Array, Blob, File,
    AbortController, setTimeout, clearTimeout, btoa, FormData,
    console: { warn() {}, log() {} },
    fetch: async () => ({ ok: false, status: 404, headers: { get: () => null }, text: async () => '' }),
  };
  ctx.self = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(coreSrc, ctx);
  vm.runInContext(memeifySrc, ctx);
  const SC = ctx.window.SidecarCore;
  const backend = SC.memoryStagedBackend();
  let now = 1_800_000_000_000;
  SC.useStagedBackend(backend, { now: () => now });
  return { SC, Memeify: ctx.window.SidecarMemeify, backend, advance: (ms) => { now += ms; } };
}

function fakeCtx() {
  const calls = [];
  return {
    calls,
    font: '',
    textAlign: '',
    textBaseline: '',
    lineJoin: '',
    miterLimit: 10,
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    save() { calls.push({ op: 'save' }); },
    restore() { calls.push({ op: 'restore' }); },
    clearRect(x, y, w, h) { calls.push({ op: 'clearRect', x, y, w, h }); },
    drawImage(img, x, y, w, h) { calls.push({ op: 'drawImage', img, x, y, w, h }); },
    measureText(s) {
      const m = this.font.match(/(\d+(?:\.\d+)?)px/);
      const px = m ? parseFloat(m[1]) : 16;
      return { width: String(s || '').length * px * 0.55 };
    },
    strokeText(text, x, y) {
      calls.push({ op: 'strokeText', text, x, y, font: this.font, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha });
    },
    fillText(text, x, y) {
      calls.push({ op: 'fillText', text, x, y, font: this.font, fillStyle: this.fillStyle, textAlign: this.textAlign, textBaseline: this.textBaseline, globalAlpha: this.globalAlpha });
    },
  };
}

test('isMemeable accepts staged local images (including local GIFs) and rejects remote GIF URLs, videos, quotes, and uploaded URLs', () => {
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'image/jpeg' }), true);
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'image/png' }), true);
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'image/webp' }), true);
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'image/gif' }), true, 'local staged GIFs can be memeified');

  assert.equal(M.isMemeable({ url: 'https://image.nostr.build/abc.gif', mime: 'image/gif' }), false, 'remote GIF-picker URLs are excluded');
  assert.equal(M.isMemeable({ localId: 'st1', url: 'https://image.nostr.build/abc.gif', mime: 'image/gif' }), false);
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'video/mp4', isVideo: true }), false);
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'image/png', isVideo: true }), false);
  assert.equal(M.isMemeable({ localId: 'st1', mime: 'image/png', url: 'https://cdn.example/a.png' }), false);
  assert.equal(M.isMemeable({ quote: 'nostr:nevent1abc' }), false);
  assert.equal(M.isMemeable({ mime: 'image/png' }), false);
  assert.equal(M.isMemeable(null), false);
});

test('createBox defaults to bottom classic white/black caps Oswald, and cycles spawn spots for added boxes', () => {
  const b1 = M.createBox([]);
  assert.equal(b1.font, 'oswald');
  assert.equal(b1.ink, 'white');
  assert.equal(b1.caps, true);
  assert.equal(b1.x, 0.5);
  assert.equal(b1.y, M.SPAWN_SPOTS[0]);

  b1.font = 'bangers';
  b1.ink = 'yellow';
  b1.caps = false;
  const b2 = M.createBox([b1]);
  assert.equal(b2.y, M.SPAWN_SPOTS[1], 'second box spawns at top');
  assert.equal(b2.font, 'bangers', 'inherits active font');
  assert.equal(b2.ink, 'yellow', 'inherits active ink');
  assert.equal(b2.caps, false, 'inherits caps toggle');

  const b3 = M.createBox([b1, b2]);
  assert.equal(b3.y, M.SPAWN_SPOTS[2], 'third box spawns in middle');

  // Cross-page / fresh-session collision guard: existing boxes named b1..b20 must never collide
  const existing = Array.from({ length: 20 }, (_, i) => ({ id: 'b' + (i + 1), text: 'x', y: 0.5 }));
  const fresh = M.createBox(existing);
  assert.ok(!existing.some((b) => b.id === fresh.id), 'new box id never collides with deserialized ids');
});

test('clampBox and serialize/deserialize keep state valid and bounded', () => {
  const dirty = M.clampBox({ x: -5, y: 9, w: 0.01, size: 5, font: 'nope', ink: 'nope', caps: false, text: 'hi' });
  assert.equal(dirty.x, M.MIN_BOX_X);
  assert.equal(dirty.y, M.MAX_BOX_Y);
  assert.equal(dirty.w, M.MIN_WIDTH);
  assert.equal(dirty.size, M.MAX_SIZE);
  assert.equal(dirty.font, M.MEME_FONTS[0].id);
  assert.equal(dirty.ink, M.MEME_INKS[0].id);
  assert.equal(dirty.caps, false);

  const many = Array.from({ length: 15 }, (_, i) => ({ id: 'x' + i, text: 'line ' + i }));
  const state = M.serializeMemeState(many);
  assert.equal(M.MAX_BOXES, 5);
  assert.equal(state.version, 1);
  assert.equal(state.boxes.length, M.MAX_BOXES);

  const restored = M.deserializeBoxes(state);
  assert.equal(restored.length, M.MAX_BOXES);
  assert.equal(restored[0].text, 'line 0');

  const fallback = M.deserializeBoxes(null);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].text, '');
});

test('wrapLines wraps words, respects newlines, and breaks overlong words by code points', () => {
  const ctx = fakeCtx();
  ctx.font = '700 20px "Oswald"';
  // Each char is ~11px wide in fakeCtx. maxPx = 70 fits ~6 chars.
  assert.deepEqual(M.wrapLines(ctx, 'one two\nthree four', 70), ['one', 'two', 'three', 'four']);
  const broken = M.wrapLines(ctx, '🔥'.repeat(10), 40);
  assert.ok(broken.length > 1, 'splits overlong emoji sequence across lines');
  assert.equal(broken.join(''), '🔥'.repeat(10), 'never splits surrogate pairs');
});

test('drawMeme draws base image and text boxes without any watermark', () => {
  const ctx = fakeCtx();
  const img = { fake: true };
  const boxes = [
    M.createBox([], { id: 'b1', text: 'when the relay answers', x: 0.5, y: 0.14, caps: true }),
    M.createBox([], { id: 'b2', text: 'on the first try', x: 0.5, y: 0.86, caps: false, ink: 'yellow' }),
  ];

  // Export mode (showPlaceholders: false)
  const exportRects = M.drawMeme(ctx, img, 800, 600, boxes, { showPlaceholders: false });
  assert.equal(exportRects.length, 0);
  assert.equal(ctx.calls.filter((c) => c.op === 'drawImage').length, 1);

  const fills = ctx.calls.filter((c) => c.op === 'fillText');
  const strokes = ctx.calls.filter((c) => c.op === 'strokeText');
  assert.ok(fills.some((c) => c.text.includes('WHEN THE RELAY')), 'caps box renders uppercase');
  assert.ok(fills.some((c) => c.text.includes('on the first try') && c.fillStyle === '#ffd83d'), 'yellow ink + mixed case');
  assert.equal(fills.length, strokes.length, 'every filled line has a matching border stroke');
  assert.ok(!fills.some((c) => c.text.toLowerCase().includes('sidecar')), 'never stamps a watermark on exported memes');

  // Live preview mode with empty placeholder shows box rect and no watermark
  const liveCtx = fakeCtx();
  const liveRects = M.drawMeme(liveCtx, img, 600, 400, [M.createBox([], { id: 'empty', text: '' })], {
    showPlaceholders: true,
    placeholderText: 'Meme text',
  });
  assert.equal(liveRects.length, 1);
  assert.equal(liveRects[0].id, 'empty');
  assert.ok(liveRects[0].left >= 0 && liveRects[0].left + liveRects[0].width <= 1.0001);
  assert.ok(liveRects[0].top >= 0 && liveRects[0].top + liveRects[0].height <= 1.0001);
  assert.ok(!liveCtx.calls.some((c) => c.op === 'fillText' && c.text.toLowerCase().includes('sidecar')), 'no watermark in live preview');

  // Export mode with empty text draws no text at all (crop/rotate/size-only edits stay clean)
  const emptyCtx = fakeCtx();
  M.drawMeme(emptyCtx, img, 600, 400, [M.createBox([], { text: '   ' })], { showPlaceholders: false });
  assert.equal(emptyCtx.calls.filter((c) => c.op === 'fillText').length, 0);
});

test('downloadFileName picks clean extension and suffix for captioned memes vs edited photos', () => {
  assert.equal(M.downloadFileName('cat.png', 'image/jpeg'), 'cat-meme.jpg');
  assert.equal(M.downloadFileName('sticker.png', 'image/png'), 'sticker-meme.png');
  assert.equal(M.downloadFileName('cat-meme.jpg', 'image/webp'), 'cat-meme.webp');
  assert.equal(M.downloadFileName('', 'image/jpeg'), 'meme-meme.jpg');
  assert.equal(M.downloadFileName('photo.png', 'image/jpeg', false), 'photo-edited.jpg');
});

test('validateDimensions enforces 200px minimum and 3:1 / 1:3 aspect bounds', () => {
  assert.equal(M.validateDimensions(199, 400).reason, 'too-small');
  assert.equal(M.validateDimensions(400, 120).reason, 'too-small');
  assert.equal(M.validateDimensions(200, 200).ok, true);
  assert.equal(M.validateDimensions(600, 200).ok, true, 'exact 3:1 wide is allowed');
  assert.equal(M.validateDimensions(200, 600).ok, true, 'exact 1:3 tall is allowed');
  assert.equal(M.validateDimensions(1200, 300).reason, 'too-wide', '4:1 wide requires crop');
  assert.equal(M.validateDimensions(300, 1200).reason, 'too-tall', '1:4 tall requires crop');
});

test('autoCropForRatio and fitCropToRatio compute valid centered frames for wide and tall images', () => {
  assert.equal(M.autoCropForRatio(800, 600), null, 'normal 4:3 needs no auto-crop');
  assert.equal(M.autoCropForRatio(120, 600), null, 'too-small images cannot be fixed by cropping');

  const wideCrop = M.autoCropForRatio(1600, 400);
  const widePx = M.croppedPixelRect(1600, 400, wideCrop);
  assert.equal(widePx.sw, 1200);
  assert.equal(widePx.sh, 400);
  assert.equal(widePx.sx, 200, 'centered horizontally');
  assert.equal(M.validateDimensions(widePx.sw, widePx.sh).ok, true);

  const tallCrop = M.autoCropForRatio(400, 1600);
  const tallPx = M.croppedPixelRect(400, 1600, tallCrop);
  assert.equal(tallPx.sw, 400);
  assert.equal(tallPx.sh, 1200);
  assert.equal(tallPx.sy, 200, 'centered vertically');
  assert.equal(M.validateDimensions(tallPx.sw, tallPx.sh).ok, true);

  const sq = M.fitCropToRatio(1200, 800, 1);
  const sqPx = M.croppedPixelRect(1200, 800, sq);
  assert.equal(sqPx.sw, 800);
  assert.equal(sqPx.sh, 800);
});

test('rotation, crop transforms, export cap, and state round-trip stay consistent', () => {
  assert.equal(M.normalizeRotate(-90), 270);
  assert.equal(M.normalizeRotate(450), 90);
  assert.deepEqual(M.rotatedDimensions(1200, 800, 90), { width: 800, height: 1200 });
  assert.deepEqual(M.rotatedDimensions(1200, 800, 180), { width: 1200, height: 800 });

  // Four 90° clockwise turns return the exact original crop rectangle
  const orig = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };
  let cur = orig;
  for (let i = 0; i < 4; i++) cur = M.rotateCropRect(cur, 90);
  assert.ok(Math.abs(cur.x - orig.x) < 1e-9);
  assert.ok(Math.abs(cur.y - orig.y) < 1e-9);
  assert.ok(Math.abs(cur.w - orig.w) < 1e-9);
  assert.ok(Math.abs(cur.h - orig.h) < 1e-9);

  // Export dimensions cap long edge at 2048px while preserving aspect ratio
  assert.deepEqual(M.exportDimensions(1200, 800), { width: 1200, height: 800 });
  assert.deepEqual(M.exportDimensions(4000, 2000), { width: 2048, height: 1024 });
  assert.deepEqual(M.exportDimensions(1500, 3000), { width: 1024, height: 2048 });

  // Full-frame crop normalizes to null; crop/rotate-only counts as an edit
  assert.equal(M.normalizeCrop({ x: 0, y: 0, w: 1, h: 1 }), null);
  const saved = M.serializeMemeState([], { rotate: 90, crop: orig });
  assert.equal(M.hasMemeEdits(saved), true);
  assert.equal(M.hasCaptionText(saved.boxes), false);
  const restored = M.deserializeState(saved);
  assert.equal(restored.rotate, 90);
  assert.deepEqual(restored.crop, orig);
  assert.deepEqual(restored.boxes, []);
});

test('staged store preserves originalBlob non-destructively across apply, re-edit, reset, and upload', async () => {
  const { SC } = coreHarness();
  const store = SC.stagedStore();
  const origBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]);
  const origFile = new File([origBytes], 'photo.png', { type: 'image/png' });
  const id = await store.add(origFile, { dim: '640x480' });
  const slot = { localId: id, isVideo: false, mime: 'image/png', dim: '640x480', name: 'photo.png' };

  assert.equal(SC.isMemeableSlot(slot), true);
  const pk = 'a'.repeat(64);
  const sum0 = SC.draftSum({ text: '', media: [slot] });
  const fp0 = await SC.postFingerprint(pk, { text: '', media: [slot] });

  // First apply saves rendered blob while keeping originalBlob intact
  const memeBlob1 = new Blob([new Uint8Array([0xFF, 0xD8, 0xFF, 9, 9])], { type: 'image/jpeg' });
  const state1 = M.serializeMemeState([M.createBox([], { text: 'first pass' })]);
  await SC.saveStagedMeme(slot, { blob: memeBlob1, mime: 'image/jpeg', dim: '640x480', meme: state1 });

  assert.equal(slot.memed, true);
  assert.equal(slot.memeRev, 1);
  assert.equal(slot.mime, 'image/jpeg');
  assert.notEqual(SC.draftSum({ text: '', media: [slot] }), sum0, 'draftSum changes when meme is applied');
  assert.notEqual(await SC.postFingerprint(pk, { text: '', media: [slot] }), fp0, 'postFingerprint changes when meme is applied');

  // Re-opening Memeify reads the UNTOUCHED originalBlob + saved meme state
  const reopened = await SC.readStagedMeme(slot);
  assert.equal(reopened.blob.size, origBytes.length, 're-edit reads originalBlob, not the baked meme');
  assert.equal(reopened.mime, 'image/png', 'originalMime is preserved');
  assert.equal(reopened.meme.boxes[0].text, 'first pass');

  // Second apply overwrites rendered blob without clobbering originalBlob
  const memeBlob2 = new Blob([new Uint8Array([0xFF, 0xD8, 0xFF, 7, 7, 7])], { type: 'image/jpeg' });
  const state2 = M.serializeMemeState([M.createBox([], { text: 'second pass' })]);
  await SC.saveStagedMeme(slot, { blob: memeBlob2, mime: 'image/jpeg', dim: '640x480', meme: state2 });
  assert.equal(slot.memeRev, 2);
  const reopened2 = await SC.readStagedMeme(slot);
  assert.equal(reopened2.blob.size, origBytes.length, 'originalBlob still untouched after multiple edits');
  assert.equal(reopened2.meme.boxes[0].text, 'second pass');

  // Reset restores original blob and clears meme state
  await SC.clearStagedMeme(slot);
  assert.equal(slot.memed, undefined);
  assert.equal(slot.mime, 'image/png');
  const recAfterReset = await store.get(id);
  assert.equal(recAfterReset.blob.size, origBytes.length);
  assert.equal(recAfterReset.originalBlob, undefined);
  assert.equal(recAfterReset.meme, undefined);

  // Re-apply and markUploaded drops BOTH blobs cleanly
  await SC.saveStagedMeme(slot, { blob: memeBlob2, mime: 'image/jpeg', dim: '640x480', meme: state2 });
  await store.markUploaded(id, { url: 'https://blossom.example/abc.jpg', mime: 'image/jpeg', dim: '640x480' });
  const recAfterUpload = await store.get(id);
  assert.equal(recAfterUpload.blob, undefined);
  assert.equal(recAfterUpload.originalBlob, undefined);
  assert.equal(recAfterUpload.meme, undefined);
  assert.equal(recAfterUpload.url, 'https://blossom.example/abc.jpg');
});

test('sidepanel.html and compose.html load memeify.js after composer-core.js and before page scripts', () => {
  for (const [html, pageScript] of [['sidepanel.html', 'sidepanel.js'], ['compose.html', 'compose.js']]) {
    const src = fs.readFileSync(path.join(ROOT, html), 'utf8');
    const coreIdx = src.indexOf('src="composer-core.js"');
    const memeIdx = src.indexOf('src="memeify.js"');
    const pageIdx = src.indexOf(`src="${pageScript}"`);
    assert.ok(coreIdx > 0, html + ' loads composer-core.js');
    assert.ok(memeIdx > coreIdx, html + ' loads memeify.js after composer-core.js');
    assert.ok(pageIdx > memeIdx, html + ' loads ' + pageScript + ' after memeify.js');
  }
});

test('every Memeify font family is bundled in fonts.css', () => {
  const fontsCss = fs.readFileSync(path.join(ROOT, 'fonts.css'), 'utf8');
  for (const f of M.MEME_FONTS) {
    assert.ok(
      fontsCss.includes(`'${f.family}'`) || fontsCss.includes(`"${f.family}"`),
      `fonts.css declares bundled font ${f.family}`
    );
  }
});

test('GIF89a codec round-trips animated frames, timing, loop count, transparency, and seed colors', () => {
  assert.equal(M.downloadFileName('dance.gif', 'image/gif'), 'dance-meme.gif');
  assert.equal(M.downloadFileName('dance.gif', 'image/gif', false), 'dance-edited.gif');
  assert.deepEqual(M.exportDimensions(1280, 720, M.MAX_GIF_EXPORT_EDGE), { width: 640, height: 360 });
  assert.equal(M.isGifBytes(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), true);
  assert.equal(M.isGifBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), false);

  const w = 16;
  const h = 12;
  const makeFrame = (bg, boxColor, boxX, delayMs) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        const inBox = x >= boxX && x < boxX + 4 && y >= 2 && y < 6;
        const c = inBox ? boxColor : bg;
        rgba[p] = c[0]; rgba[p + 1] = c[1]; rgba[p + 2] = c[2]; rgba[p + 3] = 255;
      }
    }
    return { rgba, delayMs };
  };

  // Opaque multi-frame GIF with dirty-rect delta encoding + seeded meme ink colors
  const frames = [
    makeFrame([20, 40, 80], [255, 255, 255], 1, 80),
    makeFrame([20, 40, 80], [255, 216, 61], 6, 120),
    makeFrame([20, 40, 80], [220, 60, 40], 10, 160),
  ];
  const bytes = M.encodeGif({
    width: w,
    height: h,
    frames,
    loopCount: 3,
    seedColors: [[255, 255, 255], [0, 0, 0], [255, 216, 61]],
  });
  assert.equal(M.isGifBytes(bytes), true);

  const decoded = M.decodeGif(bytes);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.equal(decoded.loopCount, 3);
  assert.equal(decoded.frames.length, 3);
  assert.deepEqual(decoded.frames.map((f) => f.delayMs), [80, 120, 160]);

  const pxAt = (f, x, y) => {
    const o = (y * w + x) * 4;
    return [f.rgba[o], f.rgba[o + 1], f.rgba[o + 2], f.rgba[o + 3]];
  };
  assert.deepEqual(pxAt(decoded.frames[0], 2, 3), [255, 255, 255, 255], 'seeded white preserved exactly');
  assert.deepEqual(pxAt(decoded.frames[1], 7, 3), [255, 216, 61, 255], 'seeded yellow preserved exactly');
  // Frame 1 clears frame 0's white square back to background via delta frame
  assert.ok(Math.abs(pxAt(decoded.frames[1], 2, 3)[0] - 20) <= 8);
  assert.ok(Math.abs(pxAt(decoded.frames[2], 11, 3)[0] - 220) <= 8);

  // Transparent animated GIF (uses disposal = 2 so moving pixels do not smear)
  const tFrame = (xOn, delayMs) => {
    const rgba = new Uint8ClampedArray(8 * 8 * 4);
    const o = (3 * 8 + xOn) * 4;
    rgba[o] = 255; rgba[o + 1] = 0; rgba[o + 2] = 0; rgba[o + 3] = 255;
    return { rgba, delayMs };
  };
  const tBytes = M.encodeGif({ width: 8, height: 8, frames: [tFrame(1, 90), tFrame(5, 110)] });
  const tDec = M.decodeGif(tBytes);
  assert.equal(tDec.frames.length, 2);
  assert.equal(tDec.frames[0].rgba[(3 * 8 + 1) * 4 + 3], 255);
  assert.equal(tDec.frames[0].rgba[(3 * 8 + 5) * 4 + 3], 0);
  assert.equal(tDec.frames[1].rgba[(3 * 8 + 1) * 4 + 3], 0, 'disposal 2 clears prior opaque pixel back to transparent');
  assert.equal(tDec.frames[1].rgba[(3 * 8 + 5) * 4 + 3], 255);

  // Consecutive identical frames merge their delays
  const dupBytes = M.encodeGif({ width: w, height: h, frames: [frames[0], frames[0], frames[1]] });
  const dupDec = M.decodeGif(dupBytes);
  assert.equal(dupDec.frames.length, 2);
  assert.deepEqual(dupDec.frames.map((f) => f.delayMs), [160, 120]);
});

test('decodeGif handles disposal 3 (restore previous), interlaced frames, and >200 frame downsampling', () => {
  // Build a valid 4x8 GIF89a with:
  // - Frame 0: full red background (disposal 1)
  // - Frame 1: 2x2 green patch at (1,1) with disposal 3 (restore to previous)
  // - Frame 2: 1x1 blue pixel at (0,0) -> (1,1) must be restored to red!
  // Plus test interlacing on frame 0 by marking the interlaced bit (0x40) and supplying rows in interlace order.
  const pushU16 = (arr, v) => arr.push(v & 0xff, (v >> 8) & 0xff);
  const encodeRaw2Bit = (pixels) => {
    // Minimal uncompressed-style LZW stream with minCodeSize = 2 (clear=4, eoi=5), emitting clear before table grows past 3-bit codes
    let bits = 0; let bc = 0;
    const data = [];
    const emit = (c) => {
      bits |= c << bc;
      bc += 3;
      while (bc >= 8) { data.push(bits & 0xff); bits >>= 8; bc -= 8; }
    };
    emit(4);
    let sinceClear = 0;
    for (const p of pixels) {
      emit(p);
      sinceClear++;
      if (sinceClear === 2) { emit(4); sinceClear = 0; }
    }
    emit(5);
    if (bc > 0) data.push(bits & 0xff);
    return [2, data.length, ...data, 0];
  };

  const g = [];
  g.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);
  pushU16(g, 4); pushU16(g, 8);
  g.push(0x91, 0, 0); // GCT 4 colors: 0=red, 1=green, 2=blue, 3=white
  g.push(255, 0, 0,  0, 255, 0,  0, 0, 255,  255, 255, 255);

  // Frame 0: interlaced 4x8 where pass rows are: pass0=[0], pass1=[4], pass2=[2,6], pass3=[1,3,5,7]
  // Put white (3) on logical row 4 (which is the 2nd row in interlaced stream) and red (0) everywhere else.
  g.push(0x21, 0xf9, 0x04, 0x04, 5, 0, 0, 0); // disposal 1, 50ms
  g.push(0x2c); pushU16(g, 0); pushU16(g, 0); pushU16(g, 4); pushU16(g, 8); g.push(0x40); // interlaced
  const f0 = new Array(32).fill(0);
  f0[4] = 3; f0[5] = 3; f0[6] = 3; f0[7] = 3; // 2nd row of stream -> logical y = 4
  g.push(...encodeRaw2Bit(f0));

  // Frame 1: 2x2 green at (1,1) with disposal 3
  g.push(0x21, 0xf9, 0x04, 0x0c, 6, 0, 0, 0); // disposal 3, 60ms
  g.push(0x2c); pushU16(g, 1); pushU16(g, 1); pushU16(g, 2); pushU16(g, 2); g.push(0x00);
  g.push(...encodeRaw2Bit([1, 1, 1, 1]));

  // Frame 2: 1x1 blue at (0,0) with disposal 1
  g.push(0x21, 0xf9, 0x04, 0x04, 7, 0, 0, 0); // disposal 1, 70ms
  g.push(0x2c); pushU16(g, 0); pushU16(g, 0); pushU16(g, 1); pushU16(g, 1); g.push(0x00);
  g.push(...encodeRaw2Bit([2]));
  g.push(0x3b);

  const dec = M.decodeGif(new Uint8Array(g));
  assert.equal(dec.frames.length, 3);
  // Check interlacing placed white on row y=4 (and row y=1 stayed red)
  assert.equal(dec.frames[0].rgba[(4 * 4 + 0) * 4 + 1], 255, 'interlaced row y=4 decoded as white');
  assert.equal(dec.frames[0].rgba[(1 * 4 + 0) * 4 + 1], 0, 'row y=1 remained red');
  // Frame 1 shows green at (1,1); Frame 2 restored (1,1) back to red and drew blue at (0,0)
  assert.equal(dec.frames[1].rgba[(1 * 4 + 1) * 4 + 1], 255);
  assert.equal(dec.frames[2].rgba[(1 * 4 + 1) * 4 + 0], 255, 'disposal 3 restored red at (1,1)');
  assert.equal(dec.frames[2].rgba[(1 * 4 + 1) * 4 + 1], 0);
  assert.equal(dec.frames[2].rgba[2], 255, 'frame 2 drew blue at (0,0)');

  // Frame capping: 250 alternating frames -> downsampled to MAX_GIF_FRAMES (200) with total duration preserved
  const fA = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  const fB = new Uint8ClampedArray([0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255]);
  const many = Array.from({ length: 250 }, (_, i) => ({ rgba: i % 2 ? fB : fA, delayMs: 40 }));
  const longBytes = M.encodeGif({ width: 2, height: 2, frames: many });
  const capped = M.decodeGif(longBytes);
  assert.equal(capped.frames.length, M.MAX_GIF_FRAMES);
  const totalMs = capped.frames.reduce((s, f) => s + f.delayMs, 0);
  assert.equal(totalMs, 250 * 40, 'downsampling preserves total playback duration');
});

test('staged store keeps .gif filename and originalBlob across Memeify apply and reset for local GIFs', async () => {
  const { SC } = coreHarness();
  const store = SC.stagedStore();
  const origBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 3]);
  const origFile = new File([origBytes], 'party.gif', { type: 'image/gif' });
  const id = await store.add(origFile, { dim: '320x240' });
  const slot = { localId: id, isVideo: false, mime: 'image/gif', dim: '320x240', name: 'party.gif' };

  assert.equal(SC.isMemeableSlot(slot), true, 'local staged GIF slot is memeable');
  assert.equal(SC.isMemeableSlot({ url: 'https://image.nostr.build/cat.gif', mime: 'image/gif' }), false, 'remote GIF-picker slot is not memeable');

  const bakedBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 9, 9, 9, 9]);
  const state = M.serializeMemeState([M.createBox([], { text: 'GIF MEME' })]);
  await SC.saveStagedMeme(slot, {
    blob: new Blob([bakedBytes], { type: 'image/gif' }),
    mime: 'image/gif',
    dim: '320x240',
    meme: state,
  });
  assert.equal(slot.mime, 'image/gif');
  assert.equal(slot.name, 'party.gif', 'saveMeme preserves .gif extension');
  assert.equal(slot.memed, true);

  const reopened = await SC.readStagedMeme(slot);
  assert.equal(reopened.blob.size, origBytes.length);
  assert.equal(reopened.mime, 'image/gif');

  await SC.clearStagedMeme(slot);
  assert.equal(slot.memed, undefined);
  assert.equal(slot.mime, 'image/gif');
  assert.equal(slot.name, 'party.gif');
});

test('snapBoxPosition locks to horizontal/vertical centers and upper/lower thirds, and honors Alt bypass', () => {
  const stage = { stageWidth: 400, stageHeight: 300 };

  // Dead center (both X and Y lock)
  const center = M.snapBoxPosition(0.512, 0.488, stage);
  assert.equal(center.x, 0.5);
  assert.equal(center.y, 0.5);
  assert.equal(center.guideX, 0.5);
  assert.equal(center.guideY, 0.5);

  // Upper third + horizontal center
  const upper = M.snapBoxPosition(0.495, 0.345, stage);
  assert.equal(upper.x, 0.5);
  assert.ok(Math.abs(upper.y - 1 / 3) < 1e-9);
  assert.equal(upper.guideX, 0.5);
  assert.ok(Math.abs(upper.guideY - 1 / 3) < 1e-9);

  // Lower third off-center horizontally (only Y locks)
  const lower = M.snapBoxPosition(0.28, 0.655, stage);
  assert.equal(lower.x, 0.28);
  assert.ok(Math.abs(lower.y - 2 / 3) < 1e-9);
  assert.equal(lower.guideX, null);
  assert.ok(Math.abs(lower.guideY - 2 / 3) < 1e-9);

  // Away from all guides -> free placement
  const free = M.snapBoxPosition(0.25, 0.82, stage);
  assert.equal(free.x, 0.25);
  assert.equal(free.y, 0.82);
  assert.equal(free.guideX, null);
  assert.equal(free.guideY, null);

  // Alt/disabled bypasses magnetic snapping even right next to center
  const bypassed = M.snapBoxPosition(0.505, 0.496, { ...stage, disabled: true });
  assert.equal(bypassed.x, 0.505);
  assert.equal(bypassed.y, 0.496);
  assert.equal(bypassed.guideX, null);
  assert.equal(bypassed.guideY, null);
});

test('MORE_CROP_PRESETS all stay within 3:1 / 1:3 bounds and fit cleanly', () => {
  assert.ok(Array.isArray(M.MORE_CROP_PRESETS) && M.MORE_CROP_PRESETS.length >= 6);
  const seen = new Set(M.CROP_PRESETS.map((p) => p.id));
  for (const p of M.MORE_CROP_PRESETS) {
    assert.ok(!seen.has(p.id), 'no duplicate preset id: ' + p.id);
    seen.add(p.id);
    const crop = M.fitCropToRatio(1200, 1200, p.ratio);
    const px = M.croppedPixelRect(1200, 1200, crop);
    assert.equal(M.validateDimensions(px.sw, px.sh).ok, true, `${p.id} produces valid dimensions (${px.sw}x${px.sh})`);
  }
});

test('canFitCropPreset disables ratios that cannot meet the 200px minimum and flips on rotation', () => {
  assert.equal(M.canFitCropPreset(220, 220, null), true, 'Free always fits');
  assert.equal(M.canFitCropPreset(220, 220, 1), true, '1:1 fits 220x220');
  assert.equal(M.canFitCropPreset(220, 220, 4 / 3), false, '4:3 fails on 220x220 (220x165)');
  assert.equal(M.canFitCropPreset(1200, 300, 9 / 16), false, '9:16 fails on 1200x300 (168x300)');
  assert.equal(M.canFitCropPreset(1200, 300, 1 / 2), false, '1:2 fails on 1200x300 (150x300)');
  assert.equal(M.canFitCropPreset(1200, 300, 16 / 9), true, '16:9 fits on 1200x300 (533x300)');
  assert.equal(M.canFitCropPreset(300, 1200, 9 / 16), true, '9:16 fits after 90° rotation (300x533)');
  assert.equal(M.canFitCropPreset(300, 1200, 16 / 9), false, '16:9 fails after 90° rotation (300x168)');
  assert.equal(M.canFitCropPreset(300, 1200, 3 / 1), false, '3:1 fails after 90° rotation (300x100)');
});

test('text alignment and explicit box width support top-left and bottom-right blocks', () => {
  assert.equal(M.normalizeAlign('left'), 'left');
  assert.equal(M.normalizeAlign('right'), 'right');
  assert.equal(M.normalizeAlign('center'), 'center');
  assert.equal(M.normalizeAlign('justify'), 'center');
  assert.equal(M.normalizeAlign(undefined), 'center');

  // Legacy box without align defaults cleanly to center
  const legacy = M.clampBox({ id: 'old', text: 'hello' });
  assert.equal(legacy.align, 'center');
  assert.equal(legacy.w, M.DEFAULT_WIDTH);

  // createBox inherits alignment from previous box
  const first = M.createBox([], { align: 'left' });
  const second = M.createBox([first]);
  assert.equal(second.align, 'left');

  // Narrow top-left (left-aligned) and bottom-right (right-aligned) blocks wrap independently
  // and render at their respective left/right edges without overlapping horizontally.
  const ctx = fakeCtx();
  const topLeft = M.createBox([], {
    id: 'tl',
    text: 'What are you trying to tell me? That I can dodge bullets?',
    x: 0.24,
    y: 0.16,
    w: 0.42,
    align: 'left',
  });
  const bottomRight = M.createBox([topLeft], {
    id: 'br',
    text: "No, Neo. I'm trying to tell you that when you're ready, you won't have to",
    x: 0.76,
    y: 0.84,
    w: 0.42,
    align: 'right',
  });

  const tlLayout = M.measureBoxLayout(ctx, topLeft, 800, 800);
  const brLayout = M.measureBoxLayout(ctx, bottomRight, 800, 800);
  assert.ok(tlLayout.lines.length >= 2, 'narrow top-left box wraps into multiple lines');
  assert.ok(brLayout.lines.length >= 2, 'narrow bottom-right box wraps into multiple lines');
  assert.ok(tlLayout.rect.left < 0.08, 'top-left box sits near left edge');
  assert.ok(tlLayout.rect.left + tlLayout.rect.width < 0.52, 'top-left box stays in left half');
  assert.ok(brLayout.rect.left > 0.48, 'bottom-right box stays in right half');
  assert.ok(brLayout.rect.left + brLayout.rect.width > 0.92, 'bottom-right box sits near right edge');
  assert.ok(tlLayout.textX < tlLayout.cx, 'left-aligned textX sits left of box center');
  assert.ok(brLayout.textX > brLayout.cx, 'right-aligned textX sits right of box center');

  M.drawMeme(ctx, { fake: true }, 800, 800, [topLeft, bottomRight], { showPlaceholders: false });
  const fills = ctx.calls.filter((c) => c.op === 'fillText' && c.text !== 'sidecar.top');
  assert.ok(fills.some((c) => c.textAlign === 'left' && Math.abs(c.x - tlLayout.textX) < 0.01), 'left-aligned lines draw with textAlign=left');
  assert.ok(fills.some((c) => c.textAlign === 'right' && Math.abs(c.x - brLayout.textX) < 0.01), 'right-aligned lines draw with textAlign=right');

  // Round-trip through serialize/deserialize preserves align and custom width
  const saved = M.serializeMemeState([topLeft, bottomRight]);
  const restored = M.deserializeState(saved);
  assert.equal(restored.boxes[0].align, 'left');
  assert.equal(restored.boxes[0].w, 0.42);
  assert.equal(restored.boxes[1].align, 'right');
  assert.equal(restored.boxes[1].w, 0.42);
});

test('hasUnsavedChanges detects unapplied text, extra boxes, style/position edits, crop, and rotation', () => {
  const b0 = M.createBox([]);
  const baseline = M.serializeMemeState([b0], { rotate: 0, crop: null });

  assert.equal(M.hasUnsavedChanges({ boxes: [M.createBox([])], rotate: 0, crop: null }, baseline), false, 'fresh untouched default box is clean even with a new id');
  assert.equal(M.hasUnsavedChanges({ boxes: [{ ...b0, text: 'GM' }], rotate: 0, crop: null }, baseline), true, 'typed text marks editor dirty');
  assert.equal(M.hasUnsavedChanges({ boxes: [b0, M.createBox([b0])], rotate: 0, crop: null }, baseline), true, 'adding a second text box marks editor dirty');
  assert.equal(M.hasUnsavedChanges({ boxes: [{ ...b0, x: 0.3 }], rotate: 0, crop: null }, baseline), true, 'moving a box marks editor dirty');
  assert.equal(M.hasUnsavedChanges({ boxes: [{ ...b0, font: 'bangers' }], rotate: 0, crop: null }, baseline), true, 'changing font marks editor dirty');
  assert.equal(M.hasUnsavedChanges({ boxes: [b0], rotate: 90, crop: null }, baseline), true, 'rotating marks editor dirty');
  assert.equal(M.hasUnsavedChanges({ boxes: [b0], rotate: 0, crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } }, baseline), true, 'cropping marks editor dirty');
  assert.equal(M.hasUnsavedChanges({ boxes: [b0], rotate: 0, crop: { x: 0, y: 0, w: 1, h: 1 } }, baseline), false, 'full-frame crop normalizes back to clean');

  // Reopened existing meme is clean until modified
  const saved = M.serializeMemeState([M.createBox([], { text: 'SAVED', ink: 'yellow' })], { rotate: 90, crop: null });
  assert.equal(M.hasUnsavedChanges(saved, saved), false, 'reopened applied meme starts clean');
  assert.equal(M.hasUnsavedChanges({ ...saved, boxes: [{ ...saved.boxes[0], text: 'EDITED' }] }, saved), true, 'editing saved caption marks dirty');
  assert.equal(M.hasUnsavedChanges({ ...saved, boxes: [] }, saved), true, 'removing saved caption marks dirty');
  assert.equal(M.hasUnsavedChanges({ ...saved, output: { maxEdge: 800 } }, saved), true, 'changing output size marks dirty');
  assert.equal(M.hasUnsavedChanges({ ...saved, output: { format: 'image/webp', quality: 0.75 } }, saved), true, 'changing output compression marks dirty');
});

test('output resize, format, quality, and GIF thinning helpers stay bounded and composable', () => {
  // Normalization drops defaults and invalid values
  assert.equal(M.normalizeOutput(null), null);
  assert.equal(M.normalizeOutput({ maxEdge: 4096, format: 'auto', quality: 0.92, gifColors: 256, gifHalfFps: false }), null, 'an edge past the cap is dropped');
  assert.deepEqual(M.normalizeOutput({ maxEdge: 2048 }), { maxEdge: 2048 }, 'the cap itself is a valid enlargement target');
  assert.equal(M.normalizeOutput({ maxEdge: 700 }, { isGif: true }), null, 'GIFs stop at their own 640px cap');
  assert.deepEqual(M.normalizeOutput({ maxEdge: 800.4, format: 'image/webp', quality: 0.75 }), {
    maxEdge: 800,
    format: 'image/webp',
    quality: 0.75,
  });
  assert.deepEqual(M.normalizeOutput({ format: 'image/png', quality: 0.5 }), { format: 'image/png' }, 'PNG drops lossy quality');
  assert.deepEqual(M.normalizeOutput({ maxEdge: 360, gifColors: 64, gifHalfFps: true }, { isGif: true }), {
    maxEdge: 360,
    gifColors: 64,
    gifHalfFps: true,
  });

  // Never drops below MIN_DIM (200px), never passes the format cap, preserves aspect ratio
  assert.equal(M.minAllowedMaxEdge(1200, 800), 300);
  assert.equal(M.minAllowedMaxEdge(1200, 400), 600);
  assert.deepEqual(M.resolveOutputDimensions(1200, 800, { maxEdge: 600 }), { width: 600, height: 400 });
  assert.deepEqual(M.resolveOutputDimensions(1200, 800, { maxEdge: 1600 }), { width: 1600, height: 1067 }, 'enlarges a smaller image');
  assert.deepEqual(M.resolveOutputDimensions(1200, 800, { maxEdge: 2048 }), { width: 2048, height: 1365 }, 'enlarges up to the static cap');
  assert.deepEqual(M.resolveOutputDimensions(3000, 2000, { maxEdge: 2048 }), { width: 2048, height: 1365 }, 'a large source still stops at the cap');
  assert.deepEqual(M.resolveOutputDimensions(220, 266, { maxEdge: 532 }, M.MAX_GIF_EXPORT_EDGE), { width: 440, height: 532 }, 'doubles a small GIF');
  assert.deepEqual(M.resolveOutputDimensions(220, 266, { maxEdge: 2000 }, M.MAX_GIF_EXPORT_EDGE), { width: 529, height: 640 }, 'GIF enlargement stops at 640');
  assert.deepEqual(M.resolveOutputDimensions(1200, 400, { maxEdge: 300 }), { width: 600, height: 200 }, 'enforces 200px short-side floor on 3:1');
  assert.equal(M.maxEdgeForWidth(1200, 800, 600), 600);
  assert.equal(M.maxEdgeForHeight(1200, 800, 400), 600);
  assert.equal(M.maxEdgeForWidth(800, 1200, 400), 600);
  assert.equal(M.maxEdgeForWidth(1200, 800, 1200), null, 'the source width returns Original (null)');
  assert.equal(M.maxEdgeForWidth(1200, 800, 1800), 1800, 'a wider width enlarges');
  assert.equal(M.maxEdgeForWidth(1200, 800, 9000), 2048, 'enlarging clamps to the static cap');
  assert.equal(M.maxEdgeForWidth(220, 266, 440, M.MAX_GIF_EXPORT_EDGE), 532, 'typing 2x the width of a GIF');
  assert.equal(M.maxEdgeForHeight(220, 266, 5000, M.MAX_GIF_EXPORT_EDGE), 640, 'GIF enlarging clamps to 640');
  assert.equal(M.doubleEdge(220, 266, M.MAX_GIF_EXPORT_EDGE), 532, '2x offered for a small GIF');
  assert.equal(M.doubleEdge(320, 240, M.MAX_GIF_EXPORT_EDGE), 640, '2x offered right up to the GIF cap');
  assert.equal(M.doubleEdge(480, 360, M.MAX_GIF_EXPORT_EDGE), null, 'no 2x when doubling passes 640');
  assert.equal(M.doubleEdge(1024, 700), 2048, '2x offered right up to the static cap');
  assert.equal(M.doubleEdge(1200, 800), null, 'no 2x for an image already large enough');

  // Format resolution
  assert.equal(M.resolveStaticFormat('image/png', true, null), 'image/png');
  assert.equal(M.resolveStaticFormat('image/png', false, null), 'image/jpeg');
  assert.equal(M.resolveStaticFormat('image/png', true, 'image/webp'), 'image/webp');
  assert.equal(M.resolveStaticFormat('image/jpeg', false, 'image/png'), 'image/png');

  // GIF frame thinning preserves total playback duration
  const gifFrames = [
    { rgba: new Uint8ClampedArray(16), delayMs: 60 },
    { rgba: new Uint8ClampedArray(16), delayMs: 80 },
    { rgba: new Uint8ClampedArray(16), delayMs: 70 },
    { rgba: new Uint8ClampedArray(16), delayMs: 90 },
  ];
  const thinned = M.thinGifFrames(gifFrames);
  assert.equal(thinned.length, 2);
  assert.equal(thinned[0].delayMs, 140);
  assert.equal(thinned[1].delayMs, 160);
  assert.equal(M.thinGifFrames(gifFrames.slice(0, 3)).length, 3, 'does not thin GIFs with < 4 frames');

  // GIF encoder supports reduced color cap (64 colors) cleanly
  const fA = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) { fA[i * 4] = (i * 15) & 255; fA[i * 4 + 1] = 80; fA[i * 4 + 2] = 180; fA[i * 4 + 3] = 255; }
  const gif64 = M.encodeGif({ width: 4, height: 4, frames: [{ rgba: fA, delayMs: 100 }, { rgba: fA, delayMs: 100 }], maxColors: 64 });
  const dec64 = M.decodeGif(gif64);
  assert.equal(dec64.width, 4);
  assert.equal(dec64.height, 4);

  // Byte formatting
  assert.equal(M.formatBytes(512), '512 B');
  assert.equal(M.formatBytes(4300), '4.2 KB');
  assert.equal(M.formatBytes(250 * 1024), '250 KB');
  assert.equal(M.formatBytes(1.5 * 1024 * 1024), '1.5 MB');

  // Output-only edit counts as a meme edit and round-trips cleanly
  const outOnly = M.serializeMemeState([], { output: { maxEdge: 800, format: 'image/webp', quality: 0.7 } });
  assert.equal(M.hasMemeEdits(outOnly), true);
  assert.equal(M.hasCaptionText(outOnly.boxes), false);
  const restored = M.deserializeState(outOnly);
  assert.deepEqual(restored.output, { maxEdge: 800, format: 'image/webp', quality: 0.7 });
});

test('Size zoom viewport helpers clamp pan bounds, anchor cursor focus, and step cleanly', () => {
  // Fit (1x) always re-centers pan to (0.5, 0.5)
  assert.deepEqual(M.clampZoomViewport(1, 0.1, 0.9), { zoom: 1, panX: 0.5, panY: 0.5 });
  assert.deepEqual(M.clampZoomViewport(0.5, 0.2, 0.8), { zoom: 1, panX: 0.5, panY: 0.5 });
  assert.deepEqual(M.clampZoomViewport(12, 0, 1), { zoom: 8, panX: 0.0625, panY: 0.9375 });

  // At 4x, pan is bounded to [0.125, 0.875] so the image never pulls off-stage
  assert.deepEqual(M.clampZoomViewport(4, 0, 1), { zoom: 4, panX: 0.125, panY: 0.875 });

  // Zooming toward a focus point (0.25, 0.75) keeps that exact image point pinned under the cursor
  const z1 = { zoom: 1, panX: 0.5, panY: 0.5 };
  const z2 = M.zoomViewportAt(z1, 2, 0.25, 0.75);
  assert.equal(z2.zoom, 2);
  // Image coord at cursor (0.25, 0.75) under z2 must still be (0.25, 0.75)
  const imgXAfter = (z2.panX - 0.5 / z2.zoom) + 0.25 / z2.zoom;
  const imgYAfter = (z2.panY - 0.5 / z2.zoom) + 0.75 / z2.zoom;
  assert.ok(Math.abs(imgXAfter - 0.25) < 1e-6);
  assert.ok(Math.abs(imgYAfter - 0.75) < 1e-6);

  // Full-artboard projection: tall 400x800 portrait inside wide 400x240 artboard (10px inset)
  // At 2x, portrait widens across artboard (stays horizontally centered) while panning vertically;
  // at 4x, portrait fills both artboard axes and pans cleanly without overscroll.
  const fitPortrait = M.computeArtboardFit(400, 240, 400, 800, 10);
  assert.ok(Math.abs(fitPortrait.fitScale - 220 / 800) < 1e-6);
  assert.ok(fitPortrait.visW > 3.5 && fitPortrait.visH > 1.05);
  const p2 = M.clampZoomViewport(2, 0.1, 0.0, fitPortrait);
  assert.equal(p2.panX, 0.5, 'axis narrower than artboard stays centered');
  assert.ok(Math.abs(p2.panY - (fitPortrait.visH / 4)) < 1e-6, 'axis taller than artboard clamps to exact edge');
  const p4 = M.clampZoomViewport(4, 0.0, 1.0, fitPortrait);
  assert.ok(p4.panX < 0.5 && p4.panX > 0.4, 'at 4x portrait exceeds artboard width and pans horizontally');
  assert.ok(p4.panY > 0.8, 'at 4x portrait pans vertically to bottom edge');

  // Cursor-anchored zoom with full-artboard bounds keeps clicked image pixel stationary
  const f1 = M.zoomViewportAt({ zoom: 1, panX: 0.5, panY: 0.5 }, 3, 0.5, 0.2, fitPortrait);
  const imgYBefore = 0.5 + (0.2 - 0.5) * fitPortrait.visH;
  const imgYArtAfter = f1.panY + (0.2 - 0.5) * (fitPortrait.visH / 3);
  assert.ok(Math.abs(imgYArtAfter - imgYBefore) < 1e-6);

  // Stepping zoom levels in/out traverses SIZE_ZOOM_STEPS cleanly
  assert.equal(M.stepZoomLevel(1, 1), 1.5);
  assert.equal(M.stepZoomLevel(1.5, 1), 2);
  assert.equal(M.stepZoomLevel(8, 1), 8);
  assert.equal(M.stepZoomLevel(2, -1), 1.5);
  assert.equal(M.stepZoomLevel(1.5, -1), 1);
  assert.equal(M.stepZoomLevel(1, -1), 1);

  // Labels
  assert.equal(M.formatZoomLabel(1), 'Fit');
  assert.equal(M.formatZoomLabel(1.5), '1.5×');
  assert.equal(M.formatZoomLabel(2), '2×');
  assert.equal(M.formatZoomLabel(4.02), '4×');
});

test('bottom text box can overhang past bottom edge to eliminate built-in bottom padding gap', () => {
  const ctx = fakeCtx();

  // Single-line caption dragged all the way down overhangs past 1.0 by its vertical padding +
  // half-leading so the em-box bottom sits flush with the bottom edge without clipping glyphs
  const bottomBox = M.createBox([], { id: 'bot', text: 'BOTTOM TEXT', x: 0.5, y: 1 });
  const single = M.measureBoxLayout(ctx, bottomBox, 1000, 1000);
  assert.ok(single.rect.top + single.rect.height > 1.01, `box bottom overhangs past frame (${single.rect.top + single.rect.height})`);
  assert.ok(Math.abs((1000 - single.cy) - single.fontPx / 2) < 0.01, `em-box bottom sits flush at bottom edge (cy=${single.cy}, fontPx=${single.fontPx})`);

  // Multi-line caption places its last line at the same flush-to-bottom offset as a single-line caption
  const twoLineBox = M.createBox([], { id: 'two', text: 'LINE ONE\nLINE TWO', x: 0.5, y: 1 });
  const multi = M.measureBoxLayout(ctx, twoLineBox, 1000, 1000);
  const multiLastLineY = multi.cy + multi.lineHeight / 2;
  assert.ok(Math.abs(multiLastLineY - single.cy) < 0.01, `multi-line bottom line aligns identically (${multiLastLineY} vs ${single.cy})`);
  assert.ok(multi.rect.top + multi.rect.height > 1.01, 'multi-line box bottom overhangs past frame');

  // Small text on a tall portrait image reaches past the old 0.94 y cap via snapBoxPosition + clampBox
  const snapped = M.snapBoxPosition(0.5, 1.2, { stageWidth: 200, stageHeight: 600 });
  assert.equal(snapped.y, M.MAX_BOX_Y);
  const tallSmall = M.measureBoxLayout(ctx, M.createBox([], { id: 'ts', text: 'TINY', x: 0.5, y: snapped.y, size: M.MIN_SIZE }), 400, 1200);
  assert.ok(tallSmall.rect.top + tallSmall.rect.height > 1, 'small caption on tall image can overhang bottom edge');
  assert.ok(Math.abs((1200 - tallSmall.cy) - tallSmall.fontPx / 2) < 0.01, `small caption em-box sits flush at bottom on tall image (${tallSmall.cy})`);

  // Top edge clamping remains intact (box top never overhangs past 0)
  const topBox = M.measureBoxLayout(ctx, M.createBox([], { id: 'top', text: 'TOP TEXT', x: 0.5, y: 0 }), 1000, 1000);
  assert.equal(topBox.rect.top, 0, 'top edge stays flush at 0 without overhanging upward');
});

test('normalizes adjust state, dropping defaults and clamping bounds', () => {
  assert.equal(M.normalizeAdjust(null), null);
  assert.equal(
    M.normalizeAdjust({
      brightness: 0,
      contrast: 0,
      saturation: 0,
      warmth: 0,
      vignette: 0,
      sharpness: 0,
      sepia: false,
      invert: false
    })
  , null);
  assert.equal(M.hasAdjustEdits({ brightness: 0 }), false);

  assert.deepEqual(
    M.normalizeAdjust({
      brightness: 150,
      contrast: -120,
      saturation: 35.4,
      warmth: -12.6,
      vignette: -10,
      sharpness: 140,
      sepia: true,
      invert: true
    })
  , {
    brightness: 100,
    contrast: -100,
    saturation: 35,
    warmth: -13,
    sharpness: 100,
    sepia: 'classic',
    invert: true
  });
  assert.deepEqual(M.normalizeAdjust({ vignette: 42, sharpness: 30 }), { vignette: 42, sharpness: 30 });
  assert.equal(M.hasAdjustEdits({ contrast: 15 }), true);
  assert.equal(M.hasAdjustEdits({ sepia: true }), true);
  assert.equal(M.hasAdjustEdits({ invert: true }), true);
  assert.equal(M.hasAdjustEdits({ sharpness: 25 }), true);
});

test('round-trips adjust through serializeMemeState, deserializeState, hasMemeEdits, and hasUnsavedChanges', () => {
  const state = M.serializeMemeState([], {
    adjust: {
      brightness: 12,
      contrast: 20,
      saturation: 15,
      warmth: 10,
      vignette: 25,
      sharpness: 40,
      sepia: 'warm',
      sepiaAmount: 65,
      invert: true
    }
  });
  assert.deepEqual(state.adjust, {
    brightness: 12,
    contrast: 20,
    saturation: 15,
    warmth: 10,
    vignette: 25,
    sharpness: 40,
    sepia: 'warm',
    sepiaAmount: 65,
    invert: true
  });
  assert.equal(M.hasMemeEdits(state), true);
  assert.deepEqual(M.deserializeState(state).adjust, state.adjust);

  const baseline = M.serializeMemeState([], {});
  assert.equal(M.hasUnsavedChanges(state, baseline), true);
  assert.equal(M.hasUnsavedChanges(state, state), false);
});

test('applies brightness, contrast, saturation, warmth, and vignette while preserving alpha', () => {
  // Identity when no edits
  const idBuf = new Uint8ClampedArray([100, 150, 200, 255, 40, 80, 120, 0]);
  M.applyAdjustFilter(idBuf, 2, 1, null);
  assert.deepEqual(Array.from(idBuf), [100, 150, 200, 255, 40, 80, 120, 0]);

  // Saturation -100 converts color to neutral grayscale, transparent pixel untouched
  const bw = new Uint8ClampedArray([220, 80, 40, 255, 220, 80, 40, 0]);
  M.applyAdjustFilter(bw, 2, 1, { saturation: -100 });
  assert.equal(bw[0], bw[1]);
  assert.equal(bw[1], bw[2]);
  assert.equal(bw[3], 255);
  assert.deepEqual(Array.from(bw.slice(4)), [220, 80, 40, 0]);

  // Positive saturation increases channel spread
  const vivid = new Uint8ClampedArray([180, 110, 90, 255]);
  M.applyAdjustFilter(vivid, 1, 1, { saturation: 50 });
  assert.ok((vivid[0] - vivid[2]) > (180 - 90));

  // Brightness lifts midtones, contrast expands away from 128
  const bright = new Uint8ClampedArray([100, 100, 100, 255]);
  M.applyAdjustFilter(bright, 1, 1, { brightness: 40 });
  assert.ok((bright[0]) > (100));

  const contrast = new Uint8ClampedArray([80, 80, 80, 255, 180, 180, 180, 255]);
  M.applyAdjustFilter(contrast, 2, 1, { contrast: 50 });
  assert.ok((contrast[0]) < (80));
  assert.ok((contrast[4]) > (180));

  // Warmth warms midtones (+R, -B) while leaving pure white and pure black neutral
  const warm = new Uint8ClampedArray([128, 128, 128, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
  M.applyAdjustFilter(warm, 3, 1, { warmth: 80 });
  assert.ok((warm[0]) > (128));
  assert.ok((warm[2]) < (128));
  assert.deepEqual(Array.from(warm.slice(4, 8)), [255, 255, 255, 255]);
  assert.deepEqual(Array.from(warm.slice(8, 12)), [0, 0, 0, 255]);

  // Vignette darkens corners more than center on a 5x5 uniform gray image
  const vig = new Uint8ClampedArray(5 * 5 * 4);
  for (let i = 0; i < vig.length; i += 4) {
    vig[i] = 200;
    vig[i + 1] = 200;
    vig[i + 2] = 200;
    vig[i + 3] = 255;
  }
  M.applyAdjustFilter(vig, 5, 5, { vignette: 100 });
  const corner = vig[0];
  const center = vig[(2 * 5 + 2) * 4];
  assert.equal(center, 200);
  assert.ok((corner) < (center));
});

test('applies classic sepia, invert, and 3x3 unsharp-mask sharpness safely', () => {
  // Classic sepia maps mid-gray to warm brown (R > G > B) and preserves alpha
  const sep = new Uint8ClampedArray([128, 128, 128, 255, 128, 128, 128, 0]);
  M.applyAdjustFilter(sep, 2, 1, { sepia: true });
  assert.ok((sep[0]) > (sep[1]));
  assert.ok((sep[1]) > (sep[2]));
  assert.equal(sep[3], 255);
  assert.deepEqual(Array.from(sep.slice(4)), [128, 128, 128, 0]);

  // Invert flips RGB channels around 255 while keeping alpha untouched
  const inv = new Uint8ClampedArray([20, 100, 240, 255, 20, 100, 240, 0]);
  M.applyAdjustFilter(inv, 2, 1, { invert: true });
  assert.deepEqual(Array.from(inv.slice(0, 4)), [235, 155, 15, 255]);
  assert.deepEqual(Array.from(inv.slice(4)), [20, 100, 240, 0]);

  // Vignette still darkens corners when combined with invert (never brightens corners)
  const invVig = new Uint8ClampedArray(5 * 5 * 4);
  for (let i = 0; i < invVig.length; i += 4) {
    invVig[i] = 55;
    invVig[i + 1] = 55;
    invVig[i + 2] = 55;
    invVig[i + 3] = 255;
  }
  M.applyAdjustFilter(invVig, 5, 5, { invert: true, vignette: 100 });
  assert.ok((invVig[0]) < (invVig[(2 * 5 + 2) * 4]));

  // Sharpness enhances local edge contrast on a 5x5 grid with a bright center pixel
  const sharp = new Uint8ClampedArray(5 * 5 * 4);
  for (let i = 0; i < sharp.length; i += 4) {
    sharp[i] = 100;
    sharp[i + 1] = 100;
    sharp[i + 2] = 100;
    sharp[i + 3] = 255;
  }
  const c = (2 * 5 + 2) * 4;
  sharp[c] = 160;
  sharp[c + 1] = 160;
  sharp[c + 2] = 160;
  M.applyAdjustFilter(sharp, 5, 5, { sharpness: 80 });
  assert.ok((sharp[c]) > (160));
  // Neighbor right next to bright center dips slightly for edge acutance
  assert.ok((sharp[(2 * 5 + 1) * 4]) < (100));

  // Sharpness does not bleed transparent neighbor RGB (0,0,0,0) into opaque pixels
  const edge = new Uint8ClampedArray(3 * 3 * 4);
  for (let i = 0; i < edge.length; i += 4) {
    edge[i] = 0;
    edge[i + 1] = 0;
    edge[i + 2] = 0;
    edge[i + 3] = 0;
  }
  const mid = (1 * 3 + 1) * 4;
  edge[mid] = 180;
  edge[mid + 1] = 180;
  edge[mid + 2] = 180;
  edge[mid + 3] = 255;
  M.applyAdjustFilter(edge, 3, 3, { sharpness: 100 });
  assert.deepEqual(Array.from(edge.slice(mid, mid + 4)), [180, 180, 180, 255]);
});

test('supports Sidecar sepia tone variants and strength blending', () => {
  assert.deepEqual(M.SEPIA_TONES.map((t) => t.id), [
    'classic',
    'warm',
    'faded',
    'deep'
  ]);
  // sepiaAmount is omitted at 100 and dropped when sepia is absent
  assert.deepEqual(M.normalizeAdjust({ sepia: 'faded', sepiaAmount: 100 }), { sepia: 'faded' });
  assert.deepEqual(M.normalizeAdjust({ sepia: 'deep', sepiaAmount: 45 }), { sepia: 'deep', sepiaAmount: 45 });
  assert.equal(M.normalizeAdjust({ sepiaAmount: 50 }), null);

  // Distinct darkroom grades produce distinct midtone / shadow tones
  const classic = new Uint8ClampedArray([128, 128, 128, 255]);
  const amber = new Uint8ClampedArray([128, 128, 128, 255]);
  const faded = new Uint8ClampedArray([20, 20, 20, 255]);
  const espresso = new Uint8ClampedArray([20, 20, 20, 255]);
  M.applyAdjustFilter(classic, 1, 1, { sepia: 'classic' });
  M.applyAdjustFilter(amber, 1, 1, { sepia: 'warm' });
  M.applyAdjustFilter(faded, 1, 1, { sepia: 'faded' });
  M.applyAdjustFilter(espresso, 1, 1, { sepia: 'deep' });
  assert.ok((amber[0]) > (classic[0]));
  assert.ok((faded[0]) > (espresso[0]));

  // Partial strength blends between original color and sepia curve; 0% leaves pixels untouched
  const orig = new Uint8ClampedArray([60, 140, 220, 255]);
  const full = new Uint8ClampedArray(orig);
  const half = new Uint8ClampedArray(orig);
  const zero = new Uint8ClampedArray(orig);
  M.applyAdjustFilter(full, 1, 1, { sepia: 'classic', sepiaAmount: 100 });
  M.applyAdjustFilter(half, 1, 1, { sepia: 'classic', sepiaAmount: 50 });
  M.applyAdjustFilter(zero, 1, 1, { sepia: 'classic', sepiaAmount: 0 });
  assert.deepEqual(Array.from(zero), Array.from(orig));
  assert.ok((half[2]) > (full[2]));
  assert.ok((half[2]) < (orig[2]));
});

test('a picture edited before Adjust keeps its color: the old saturation and tone are read as Adjust', () => {
  // Saved as { color: { saturation 0 to 100, tone } } by the Color pane Adjust replaced.
  const old = { version: 1, boxes: [], color: { saturation: 60, tone: 'warm' } };
  assert.deepEqual(M.deserializeState(old).adjust, { saturation: -40, sepia: 'warm' });
  assert.deepEqual(M.deserializeState({ version: 1, boxes: [], color: { saturation: 0 } }).adjust, { saturation: -100 });
  assert.deepEqual(M.deserializeState({ version: 1, boxes: [], color: { saturation: 100, tone: 'none' } }).adjust, null);
  assert.equal(M.hasMemeEdits(M.deserializeState(old)), true, 'the old edit no longer counts as one');
  // And it renders as it did: the tone, then saturation scaled the same way.
  const px = () => new Uint8ClampedArray([40, 140, 220, 255, 220, 60, 40, 128, 20, 20, 20, 255]);
  const a = px(); M.applyAdjustFilter(a, 3, 1, M.deserializeState(old).adjust);
  // The old filter, by hand: sepia LUT at luminance, then lum + (c - lum) * 0.6.
  const lut = (r, g, b) => { const t = M.SEPIA_TONES.find((x) => x.id === 'warm'); const l = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; const u = l, s = 1 - u;
    return [0, 1, 2].map((k) => Math.min(255, Math.max(0, Math.round(s * s * t.shadow[k] + 2 * s * u * t.mid[k] + u * u * t.highlight[k])))); };
  const want = (r, g, b) => { const [tr, tg, tb] = lut(r, g, b); const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb; return [tr, tg, tb].map((c) => Math.round(lum + (c - lum) * 0.6)); };
  assert.deepEqual(Array.from(a.slice(0, 3)), want(40, 140, 220));
  assert.deepEqual(Array.from(a.slice(4, 8)), [...want(220, 60, 40), 128]);
});






