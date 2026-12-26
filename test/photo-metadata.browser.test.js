'use strict';

// Taking the private metadata out must not change the picture or the video: the same pixels,
// the same frames, the same way up. Decoded by a real Chrome, before and after.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startExtension, CHROME } = require('./helpers/real-extension');

const FIXTURES = path.join(__dirname, 'fixtures', 'private-metadata');
const IS_VIDEO = /\.(mp4|mov|webm)$/;
const compare = (name) => `(async () => {
  const raw = Uint8Array.from(atob('${fs.readFileSync(path.join(FIXTURES, name)).toString('base64')}'), (c) => c.charCodeAt(0));
  const file = new File([raw], '${name}', { type: 'image/${name.split('.')[1]}' });
  const clean = await window.SidecarCore.stripPrivateMetadata(file);
  const drawn = async (f) => {
    const dec = new ImageDecoder({ data: await f.arrayBuffer(), type: f.type });
    await dec.tracks.ready; await dec.completed;
    const n = dec.tracks.selectedTrack.frameCount;
    const frames = [];
    for (let i = 0; i < n; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      const c = new OffscreenCanvas(image.displayWidth, image.displayHeight);
      c.getContext('2d').drawImage(image, 0, 0);
      frames.push(Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data).join());
    }
    const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
    const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    c.getContext('2d').drawImage(img, 0, 0);
    return { frames, size: img.naturalWidth + 'x' + img.naturalHeight, shown: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data) };
  };
  const a = await drawn(file), b = await drawn(clean);
  return { bytes: [file.size, clean.size], frames: [a.frames.length, b.frames.length], same: a.frames.join() === b.frames.join(),
    size: [a.size, b.size], off: a.shown.reduce((n, v, i) => n + Math.abs(v - b.shown[i]), 0) / a.shown.length };
})()`;

test('the picture is the same without its metadata', { skip: CHROME ? false : 'no Chrome found', timeout: 120000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  for (const name of fs.readdirSync(FIXTURES).filter((n) => !IS_VIDEO.test(n))) {
    const r = await x.evaluate(compare(name));
    if (process.env.SHOW) console.log(name, JSON.stringify(r));
    assert.equal(r.size[1], r.size[0], name + ' is the same way up');
    assert.equal(r.frames[1], r.frames[0], name + ' has every frame');
    if (name.startsWith('moving')) assert.ok(r.frames[0] > 1);
    if (!name.startsWith('turned')) assert.ok(r.same, name + ' has the same pixels');
    // A redraw encodes the picture again: on average, a few levels out of 255.
    assert.ok(r.off <= (name.startsWith('turned') ? 6 : 0), name + ' looks the same: ' + r.off);
  }
});

const play = (name) => `(async () => {
  const raw = Uint8Array.from(atob('${fs.readFileSync(path.join(FIXTURES, name)).toString('base64')}'), (c) => c.charCodeAt(0));
  const file = new File([raw], '${name}', { type: '${{ mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }[name.split('.')[1]]}' });
  const clean = await window.SidecarCore.stripPrivateMetadata(file);
  const shown = async (f) => {
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto';
    const got = (on) => new Promise((ok, no) => { setTimeout(() => no(new Error('no ' + on)), 5000); v.addEventListener(on, ok, { once: true }); v.addEventListener('error', () => no(v.error), { once: true }); });
    const ready = got('loadeddata'); v.src = URL.createObjectURL(new Blob([f], { type: 'video/' + (/webm/.test(f.type) ? 'webm' : 'mp4') })); await ready;
    const seeked = got('seeked'); v.currentTime = 0.25; await seeked;
    const c = new OffscreenCanvas(v.videoWidth, v.videoHeight); c.getContext('2d').drawImage(v, 0, 0);
    // The sound, decoded on its own.
    const heard = await new OfflineAudioContext(1, 8000, 8000).decodeAudioData(await f.arrayBuffer());
    return { size: v.videoWidth + 'x' + v.videoHeight, length: v.duration, pixels: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data).join(), sound: Array.from(heard.getChannelData(0)).join() };
  };
  const a = await shown(file).catch((e) => ({ failed: String(e && e.message || e) }));
  if (a.failed) return a;
  const b = await shown(clean);
  return { size: [a.size, b.size], length: [a.length, b.length], picture: a.pixels === b.pixels, blank: new Set(a.pixels.split(',')).size < 5, sound: a.sound === b.sound };
})()`;

test('a video plays the same without its metadata', { skip: CHROME ? false : 'no Chrome found', timeout: 120000 }, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  t.after(() => x.close());
  await x.front();
  for (const name of fs.readdirSync(FIXTURES).filter((n) => IS_VIDEO.test(n))) {
    const r = await x.evaluate(play(name));
    if (process.env.SHOW) console.log(name, JSON.stringify(r));
    // A Chromium without the H.264 decoder has only the WebMs to compare.
    if (/DEMUXER|supported/i.test(r.failed || '')) { t.diagnostic(name + ': ' + r.failed); continue; }
    assert.ok(!r.failed, name + ': ' + r.failed);
    assert.equal(r.size[1], r.size[0], name + ' is the same way up');
    if (name === 'phone.mov') assert.equal(r.size[0], '48x64', 'the fixture is turned');
    assert.equal(r.length[1], r.length[0], name);
    assert.ok(!r.blank && r.picture, name + ' has the same picture');
    assert.ok(r.sound, name + ' has the same sound');
  }
});
