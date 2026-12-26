'use strict';

// THE HAND-OVER BETWEEN THE PANEL AND THE WATCH TAB, HEARD. A video cannot be passed from one page
// to another, so the second page loads it again; the first plays on until it is ready
// (stream-core.js, handOver and takeOver). Measured here on a slow server: how long nothing is
// heard, and how far the video jumps against the clock.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const FIREFOX = process.env.SIDECAR_BROWSER === 'firefox';
const FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const opts = { skip: !CHROME ? 'no browser found' : !FFMPEG ? 'no ffmpeg to make the stream' : FIREFOX ? 'Chrome only: the tab is found by its DevTools target' : false, timeout: 180000 };

// Forty one-second segments with sound, as a finished video (/vod.m3u8) and as a broadcast that
// gains a second each second (/live.m3u8). Every file takes DELAY ms to come, as on a real network.
const DELAY = 250;
function makeSegments(dir) {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', '40',
    '-c:a', 'aac', '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '10', '-keyint_min', '10', '-sc_threshold', '0',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(dir, 'seg%d.ts'), path.join(dir, 'vod.m3u8')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return Array.from({ length: 40 }, (_, i) => fs.readFileSync(path.join(dir, `seg${i}.ts`)));
}
function cert(dir) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
}
function serve(segments, dir) {
  const cast = { from: Date.now(), closed: false };
  const srv = https.createServer(cert(dir), async (req, res) => {
    await sleep(DELAY);
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    const seg = /^\/seg(\d+)\.ts/.exec(req.url);
    const live = req.url.startsWith('/live.m3u8');
    if (live || req.url.startsWith('/vod.m3u8')) {
      const upTo = live ? Math.min(segments.length, 6 + Math.floor((Date.now() - cast.from) / 1000)) : segments.length;
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', '#EXT-X-MEDIA-SEQUENCE:0'];
      if (live) lines.push('#EXT-X-PROGRAM-DATE-TIME:2026-12-25T12:00:00.000Z');
      for (let i = 0; i < upTo; i++) lines.push('#EXTINF:1.000,', `seg${i}.ts`);
      if (!live || cast.closed) lines.push('#EXT-X-ENDLIST');
      res.writeHead(200, { ...cors, 'content-type': 'application/vnd.apple.mpegurl' });
      res.end(lines.join('\n') + '\n');
    } else if (seg && segments[seg[1]]) {
      res.writeHead(200, { ...cors, 'content-type': 'video/mp2t', 'content-length': segments[seg[1]].length });
      res.end(segments[seg[1]]);
    } else {
      res.writeHead(404, cors);
      res.end();
    }
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, cast })));
}

const openStreamBox = `(async () => {
  const q = (s) => document.querySelector(s);
  if (q('#stream-entry').getAttribute('aria-expanded') !== 'true') q('#stream-entry').click();
  await new Promise((r) => setTimeout(r, 300));
  if (q('#stream-url-toggle').getAttribute('aria-expanded') !== 'true') q('#stream-url-toggle').click();
  await new Promise((r) => setTimeout(r, 300));
  return true;
})()`;
const playInPanel = (url, name) => `(async () => {
  await ${openStreamBox};
  const q = (s) => document.querySelector(s);
  q('#stream-url').value = ${JSON.stringify(url)};
  q('#stream-url-name').value = ${JSON.stringify(name)};
  q('#stream-form').requestSubmit();
  return true;
})()`;

// What a page's video did and when: heard is playing, with its sound on.
const record = (sel) => `(() => {
  const v = document.querySelector('${sel}');
  if (window.__heard) { window.__heard.length = 0; return true; }
  window.__heard = [];
  let last = null;
  const look = () => {
    const heard = !v.paused && !v.muted && v.readyState >= 3 && !v.seeking && !!v.currentSrc;
    if (heard !== last) { last = heard; window.__heard.push({ heard, t: Date.now(), at: v.currentTime }); }
  };
  for (const type of ['play', 'playing', 'pause', 'waiting', 'seeking', 'seeked', 'volumechange', 'emptied', 'timeupdate', 'canplay']) v.addEventListener(type, look);
  look();
  return true;
})()`;
const heard = (page) => page.evaluate('JSON.stringify(window.__heard)').then(JSON.parse);
// When the one that was playing went quiet, where it was, and when the other was first heard.
function seam(from, to, place) {
  const off = from.find((e, i) => i && !e.heard), on = to.find((e) => e.heard);
  assert.ok(off && on, JSON.stringify({ from, to }));
  const cut = to.slice(to.indexOf(on) + 1).filter((e) => !e.heard && e.t < on.t + 1500);
  return { silence: on.t - off.t, jump: Math.round((on.at - from[0].at - (on.t - from[0].t) / 1000) * 1000), cuts: cut.length };
}

for (const kind of ['vod', 'live']) {
  test(`${kind === 'vod' ? 'a video' : 'a live stream'} goes to the tab and back without a silence or a jump`, opts, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-handoff-'));
    const { srv } = await serve(makeSegments(dir), dir);
    let x;
    try {
      try { x = await startExtension({ settings: { liveVideoEnabled: true } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
      await x.reload();
      await x.front();
      const url = `https://127.0.0.1:${srv.address().port}/${kind}.m3u8`;
      await x.evaluate(playInPanel(url, 'Evening film'));
      await x.waitFor(`document.getElementById('stream-video').currentTime > 1 && !document.getElementById('stream-video').paused`, 15000);
      await x.evaluate(`document.getElementById('stream-video').volume = 0.4`);
      // The tab opens on the first way out, and is there to be watched on the way back.
      await x.evaluate(record('#stream-video'));
      await x.evaluate(`document.getElementById('stream-watch-tab').click()`);
      let target = null;
      for (let i = 0; i < 100 && !target; i++) { target = (await x.targets()).find((tg) => tg.type === 'page' && tg.url.endsWith('/watch.html')); if (!target) await sleep(20); }
      const tab = await x.attachTarget(target.targetId);
      await tab.waitFor(`!!document.getElementById('watch-video')`, 5000);
      await tab.evaluate(record('#watch-video'));
      await tab.waitFor(`(() => { const v = document.getElementById('watch-video'); return !v.paused && !v.muted; })()`, 12000);
      await sleep(1600);
      const out = seam(await heard(x), await heard(tab));
      assert.equal(await tab.evaluate(`document.getElementById('watch-video').volume`), 0.4, 'the volume goes with it');
      await x.waitFor(`document.getElementById('stream-dock').hidden`, 3000);

      await x.front();
      await x.evaluate(record('#stream-video'));
      await tab.evaluate(record('#watch-video') + `, window.__heard.push({ heard: true, t: Date.now(), at: document.getElementById('watch-video').currentTime }), true`);
      const watched = heard(tab).then(async (list) => { // the tab closes: keep the last of what it said
        for (;;) { try { list = await heard(tab); } catch (_) { return list; } await sleep(30); if ((await x.targets()).every((tg) => tg.targetId !== target.targetId)) return list; }
      });
      await tab.evaluate(`document.getElementById('watch-to-panel').click()`);
      const list = await watched;
      await x.waitFor(`(() => { const v = document.getElementById('stream-video'); return !v.paused && !v.muted && v.currentTime > 1; })()`, 12000);
      await sleep(1600);
      const there = await heard(x);
      const on = there.find((e) => e.heard);
      const back = { jump: Math.round((on.at - list[0].at - (on.t - list[0].t) / 1000) * 1000), tabGone: on.t };
      if (process.env.SHOW) console.log(kind, JSON.stringify({ out, back, list, there }));
      assert.ok(out.silence < 400, `silent for ${out.silence} ms`);
      assert.ok(Math.abs(out.jump) < 700, `jumped ${out.jump} ms going out`);
      assert.ok(Math.abs(back.jump) < 700, `jumped ${back.jump} ms coming back`);
      assert.deepEqual(x.errors, []);
    } finally {
      if (x) x.close();
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
