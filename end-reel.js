// THE END REEL. A live stream that stops leaves its player waiting on data that will never
// come, and the browser's own controls spin over a black box for as long as anyone looks. So
// once a stream has nothing more to show, the player runs a reel instead: the Sidecar logo in
// black and white, on a short loop of film that has been through a tired projector a few
// hundred times. A stream that comes back takes the screen back.
//
// The panel's player (streams.js) and the watch tab's (watch.js) both use it: mount() lays the
// reel over a <video>, and watchEnd() says when to roll it.
//
// WHAT IS ON THE FILM, all drawn here, so there is no video to fetch or license:
//   - the leader at the head of the reel, counting down 3, 2, 1 a second apiece, each number
//     with the hand sweeping once round the rings;
//   - then the picture, ten seconds of it;
//   - grain, new every frame, fine and soft, clumped the way silver is;
//   - the weave, the film walking a pixel or two in the gate;
//   - the lamp's flicker;
//   - scratches run down the print, one bright, one dark, a short pair near the end;
//   - dust, dark where it sat on the print and white where it sat on the negative;
//   - a hair caught at the edge of the gate, which does not weave with the film because it is
//     not on it;
//   - a water stain for a few frames;
//   - the changeover cue, a scratched dot in the top corner for four frames, as a projectionist
//     scratched one to call the next reel;
//   - and the splices, where the leader is taped to the picture and the loop's end to its
//     start, which slip the film as they pass, the second a whole frame, with the line showing.
// It runs at 18 frames a second, silent film's speed, from a fixed seed, so each time round is
// the same thirteen seconds, as a loop of real film would be.
(function (root) {
  'use strict';

  const FPS = 18;
  // The leader counts 3, 2, 1, a second each; the picture follows it.
  const COUNT = 3, LEAD = COUNT * FPS, PICTURE = 180;
  const LOOP = LEAD + PICTURE;
  // The frame shown, unmoving, to anyone who has asked for less motion: picture, with nothing
  // passing through the gate.
  const STILL = LEAD + 8;
  const STALL_MS = 20000;
  const NUMERAL_FONT = '"Barlow Condensed", "Arial Narrow", "Helvetica Neue", sans-serif';
  const LOGO_SRC = 'icons/sidecar-logo-film-noir.svg';
  const LOGO_W = 824, LOGO_H = 226;
  // Everything is placed on a 640 × 360 frame and scaled to the player.
  const REF_W = 640, REF_H = 360;
  const GRAIN_TILE = 128, GRAIN_TILES = 6;

  // mulberry32: small, fast, and the same numbers from the same seed in every browser.
  function prng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const span = (r, lo, hi) => lo + r() * (hi - lo);

  // A ragged outline: a circle whose radius wanders, for a speck, a stain or the cue's dot.
  function ragged(r, points, rough) {
    const out = [];
    for (let i = 0; i < points; i++) out.push(1 + span(r, -rough, rough));
    return out;
  }

  // THE SCRIPT: what passes through the gate on which frame. Written once, from the seed.
  // Picture frames are counted from the end of the leader.
  const P = (frame) => LEAD + frame;
  function writeScript() {
    const r = prng(1944);
    const frames = [];
    let wx = 0, wy = 0;
    for (let f = 0; f < LOOP; f++) {
      // The weave drifts and comes back, never far from center.
      wx = wx * 0.55 + span(r, -1, 1) * 0.8;
      wy = wy * 0.55 + span(r, -1, 1) * 1.1;
      // The lamp: mostly steady, now and then a dip.
      const dip = r() < 0.07 ? span(r, 0.12, 0.2) : 0;
      const dim = 0.03 + r() * 0.07 + dip;
      const dust = [];
      const specks = Math.floor(span(r, 1, 6.5));
      for (let i = 0; i < specks; i++) {
        const big = r() < 0.12;
        dust.push({
          x: span(r, 0.04, 0.96) * REF_W, y: span(r, 0.04, 0.96) * REF_H,
          size: big ? span(r, 2.8, 5.2) : span(r, 0.8, 2.3),
          light: r() < 0.22, alpha: span(r, 0.55, 0.9),
          turn: r() * Math.PI * 2, outline: ragged(r, 7, 0.45),
          // Now and then a fiber rather than a speck: a short curl.
          fiber: r() < 0.14 ? { len: span(r, 6, 18), bend: span(r, -0.9, 0.9) } : null,
        });
      }
      frames.push({
        dx: wx, dy: wy, dim, dust,
        grain: Math.floor(r() * GRAIN_TILES), gx: r() * GRAIN_TILE, gy: r() * GRAIN_TILE,
        jiggle: [span(r, -1, 1), span(r, -1, 1), span(r, -1, 1), span(r, -1, 1)],
        cue: ragged(r, 16, 0.12),
        slip: 0,
        // On the leader: the number up, and how far round the hand has swept.
        count: f < LEAD ? COUNT - Math.floor(f / FPS) : 0,
        sweep: f < LEAD ? (f % FPS) / FPS : 0,
      });
    }
    // The splices: the leader's into the picture, a small jump; the loop's end into its start,
    // a whole frame, then settling.
    frames[LEAD].slip = 0.06;
    frames[LEAD + 1].slip = 0.02;
    frames[LOOP - 2].slip = 0.14;
    frames[LOOP - 1].slip = 0.05;
    const scratches = [
      { x: 0.64, from: 8, to: 46, drift: 0.0004, width: 0.8, light: true, alpha: 0.4, phase: 1.7 },
      { x: 0.31, from: P(0), to: P(110), drift: 0.00025, width: 0.9, light: true, alpha: 0.55, phase: 0.4 },
      { x: 0.73, from: P(52), to: P(160), drift: -0.00016, width: 1.3, light: false, alpha: 0.5, phase: 2.1 },
      { x: 0.52, from: P(122), to: P(142), drift: 0.0006, width: 0.7, light: true, alpha: 0.7, phase: 1.2 },
      { x: 0.535, from: P(126), to: P(140), drift: 0.0006, width: 0.6, light: true, alpha: 0.5, phase: 3.3 },
    ].map((s) => ({ ...s, gaps: Array.from({ length: s.to - s.from }, () => ragged(r, 9, 1).map((v) => v > 1.62)) }));
    return {
      frames, scratches,
      hair: { from: P(30), to: P(64), leave: 3 },
      // The changeover cue comes near the reel's end, as it did to call the next projector.
      cue: { from: LOOP - 12, to: LOOP - 8, x: 0.905, y: 0.13, r: 10 },
      stain: { from: P(76), to: P(84), x: 0.17, y: 0.27, blobs: Array.from({ length: 4 }, () => ({ dx: span(r, -14, 14), dy: span(r, -9, 9), r: span(r, 9, 20), outline: ragged(r, 12, 0.22) })) },
    };
  }

  function tracePath(ctx, cx, cy, radius, outline, turn = 0) {
    const n = outline.length;
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = turn + (i / n) * Math.PI * 2;
      const k = radius * outline[i % n];
      if (i === 0) ctx.moveTo(cx + Math.cos(a) * k, cy + Math.sin(a) * k);
      else ctx.lineTo(cx + Math.cos(a) * k, cy + Math.sin(a) * k);
    }
    ctx.closePath();
  }

  // Grain tiles, made once. Television snow is every dot on its own, black or white; film's
  // grain is silver that clumped as it developed. So each tile is gray, middling, a little fine
  // noise over a softened copy of itself, which gives the clumps. The softening wraps round the
  // tile's edges, so tiles meet without a seam.
  function makeGrain(doc) {
    const r = prng(1946);
    const N = GRAIN_TILE;
    const tiles = [];
    for (let i = 0; i < GRAIN_TILES; i++) {
      const fine = new Float32Array(N * N);
      for (let p = 0; p < fine.length; p++) fine[p] = r() + r() - 1;
      const c = doc.createElement('canvas');
      c.width = c.height = N;
      const g = c.getContext('2d');
      const img = g.createImageData(N, N);
      const d = img.data;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          let clump = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) clump += fine[((y + dy + N) % N) * N + ((x + dx + N) % N)];
          }
          const v = fine[y * N + x] * 0.35 + (clump / 3) * 0.75;
          const p = (y * N + x) * 4;
          d[p] = d[p + 1] = d[p + 2] = Math.max(0, Math.min(255, 128 + v * 52));
          d[p + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
      tiles.push(c);
    }
    return tiles;
  }

  // ---- the leader ----
  // The countdown on a projection leader: rings and crosshairs over gray, a hand sweeping once
  // round a second and leaving its track a shade darker, and the number in the middle.
  function paintLeader(ctx, W, H, u, fr, kit) {
    const cx = W / 2, cy = H / 2;
    ctx.fillStyle = kit.leaderBase;
    ctx.fillRect(-W * 0.1, -H * 0.2, W * 1.2, H * 1.4);
    const top = -Math.PI / 2, hand = top + fr.sweep * Math.PI * 2;
    if (fr.sweep) {
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, Math.hypot(W, H), top, hand);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(225,225,225,0.42)';
    ctx.lineWidth = Math.max(1, 1.2 * u);
    ctx.beginPath();
    ctx.moveTo(-W * 0.1, cy); ctx.lineTo(W * 1.1, cy);
    ctx.moveTo(cx, -H * 0.2); ctx.lineTo(cx, H * 1.2);
    ctx.stroke();
    const ring = REF_H * 0.38 * u;
    ctx.strokeStyle = 'rgba(232,232,232,0.75)';
    ctx.lineWidth = Math.max(1.5, 2.2 * u);
    ctx.beginPath(); ctx.arc(cx, cy, ring, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = Math.max(1, 1.2 * u);
    ctx.beginPath(); ctx.arc(cx, cy, ring * 0.86, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(10,10,10,0.7)';
    ctx.lineWidth = Math.max(1.5, 2 * u);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(hand) * ring * 1.6, cy + Math.sin(hand) * ring * 1.6); ctx.stroke();
    // The number, centered on its own ink rather than its line.
    const text = String(fr.count);
    ctx.font = `700 ${Math.round(150 * u)}px ${NUMERAL_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(text);
    const y = cy + ((m.actualBoundingBoxAscent || 0) - (m.actualBoundingBoxDescent || 0)) / 2;
    ctx.shadowColor = 'rgba(255,255,255,0.3)';
    ctx.shadowBlur = 8 * u;
    ctx.fillStyle = '#ececec';
    ctx.fillText(text, cx, y);
    ctx.shadowBlur = 0;
  }

  // ---- one frame ----
  function paint(ctx, W, H, f, kit) {
    const { script } = kit;
    const fr = script.frames[f];
    const u = Math.min(W / REF_W, H / REF_H);
    // The 640 × 360 frame, centered in whatever box the player has.
    const ox = (W - REF_W * u) / 2, oy = (H - REF_H * u) / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#030303';
    ctx.fillRect(0, 0, W, H);
    const slip = fr.slip * H;

    // The film, walking in the gate.
    ctx.save();
    ctx.translate(fr.dx * u, fr.dy * u + slip);
    if (fr.count) {
      paintLeader(ctx, W, H, u, fr, kit);
    } else {
      ctx.fillStyle = kit.base;
      ctx.fillRect(-W * 0.1, -H * 0.2, W * 1.2, H * 1.4);
      if (kit.logo) ctx.drawImage(kit.logo.canvas, kit.logo.x, kit.logo.y);
    }

    // Scratches, the length of the frame, with breaks where the emulsion held.
    for (const s of script.scratches) {
      if (f < s.from || f >= s.to) continue;
      const i = f - s.from;
      const x = ox + (s.x + s.drift * i) * REF_W * u;
      const gaps = s.gaps[i];
      ctx.strokeStyle = s.light ? `rgba(235,235,235,${s.alpha})` : `rgba(0,0,0,${s.alpha})`;
      ctx.lineWidth = Math.max(1, s.width * u);
      ctx.beginPath();
      const steps = gaps.length;
      for (let k = 0; k < steps; k++) {
        if (gaps[k]) continue;
        const y0 = (k / steps) * H, y1 = ((k + 1) / steps) * H;
        const w0 = Math.sin(k * 0.9 + s.phase + i * 0.05) * 0.8 * u;
        const w1 = Math.sin((k + 1) * 0.9 + s.phase + i * 0.05) * 0.8 * u;
        ctx.moveTo(x + w0, y0 - H * 0.2);
        ctx.lineTo(x + w1, y1 + (k === steps - 1 ? H * 0.2 : 0));
      }
      ctx.stroke();
    }

    // A water stain for a few frames, fading in and out.
    const st = script.stain;
    if (f >= st.from && f < st.to) {
      const life = (f - st.from) / (st.to - st.from);
      ctx.fillStyle = `rgba(0,0,0,${0.22 * Math.sin(life * Math.PI)})`;
      for (const b of st.blobs) {
        tracePath(ctx, ox + (st.x * REF_W + b.dx) * u, oy + (st.y * REF_H + b.dy) * u, b.r * u, b.outline);
        ctx.fill();
      }
    }

    // Dust: a frame's worth, gone the next.
    for (const d of fr.dust) {
      const x = ox + d.x * u, y = oy + d.y * u;
      const color = d.light ? `rgba(240,240,240,${d.alpha})` : `rgba(0,0,0,${d.alpha})`;
      if (d.fiber) {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.8, 0.8 * u);
        ctx.beginPath();
        ctx.moveTo(x, y);
        const ex = x + Math.cos(d.turn) * d.fiber.len * u, ey = y + Math.sin(d.turn) * d.fiber.len * u;
        ctx.quadraticCurveTo((x + ex) / 2 + d.fiber.bend * 8 * u, (y + ey) / 2 - d.fiber.bend * 8 * u, ex, ey);
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        tracePath(ctx, x, y, d.size * u, d.outline, d.turn);
        ctx.fill();
      }
    }

    // The changeover cue: a scratched dot, a little different on each of its four frames.
    const cue = script.cue;
    if (f >= cue.from && f < cue.to) {
      const cx = ox + cue.x * REF_W * u, cy = oy + cue.y * REF_H * u;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      tracePath(ctx, cx, cy, cue.r * 1.18 * u, fr.cue);
      ctx.fill();
      ctx.fillStyle = 'rgba(236,236,236,0.82)';
      tracePath(ctx, cx, cy, cue.r * u, fr.cue, 0.3);
      ctx.fill();
    }
    ctx.restore();

    // The splice: the frame line shows above the slipped frame, and the tape's edge crosses it.
    if (slip) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, slip);
      ctx.fillStyle = 'rgba(220,220,220,0.35)';
      ctx.fillRect(0, slip + H * 0.36, W, Math.max(1, 1.2 * u));
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, slip + H * 0.36 + 2 * u, W, Math.max(1, 0.8 * u));
    }

    // Grain over all of it, worked into the picture rather than laid on top: it lifts and
    // darkens what is there, so it shows most in the light and least in the black.
    const tile = kit.grain[fr.grain];
    const g = kit.grainScale, size = GRAIN_TILE * g;
    ctx.globalAlpha = 0.6;
    ctx.globalCompositeOperation = 'overlay';
    for (let y = -fr.gy * g; y < H; y += size) {
      for (let x = -fr.gx * g; x < W; x += size) ctx.drawImage(tile, x, y, size, size);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // The hair is caught in the gate, not on the film: it holds still while the film weaves,
    // trembles in the draft, and flicks out when it goes. It lodges at the gate's right edge,
    // low down where the lens's falloff half hides it, and curls only a little way in.
    const hair = script.hair;
    if (f >= hair.from && f < hair.to) {
      const out = Math.max(0, f - (hair.to - hair.leave)) / hair.leave;
      const j = fr.jiggle.map((v) => v * 0.6);
      const sx = W + out * 60 * u, sy = oy + 262 * u, k = u;
      ctx.lineCap = 'round';
      const curl = (width, alpha) => {
        ctx.strokeStyle = `rgba(0,0,0,${alpha})`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(sx + 3 * k, sy + 14 * k);
        ctx.bezierCurveTo(sx - (12 + j[0]) * k, sy + (6 + j[1]) * k, sx - (8 + j[2]) * k, sy - (12 + j[3]) * k, sx - (26 + j[0]) * k, sy - (16 + j[2]) * k);
        ctx.bezierCurveTo(sx - (38 + j[1]) * k, sy - (19 + j[3]) * k, sx - (36 + j[2]) * k, sy - (6 + j[0]) * k, sx - (46 + j[3]) * k, sy - (9 + j[1]) * k);
        ctx.stroke();
      };
      // Out of focus, so a soft shadow under a finer line.
      curl(Math.max(1.6, 2.6 * u), 0.14);
      curl(Math.max(0.8, 0.9 * u), 0.7);
    }

    // The lamp's flicker, then the lens's falloff.
    ctx.fillStyle = `rgba(0,0,0,${fr.dim})`;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = fr.count ? kit.leaderVignette : kit.vignette;
    ctx.fillRect(0, 0, W, H);
  }

  // The logo, drawn once a size with the bloom of projected light around it. Fetched as text
  // so it can be given a size: Firefox will not draw an SVG without one.
  let logoPromise = null;
  function loadLogo() {
    if (logoPromise) return logoPromise;
    logoPromise = fetch(LOGO_SRC).then((res) => res.text()).then((svg) => new Promise((resolve) => {
      const sized = svg.replace('<svg ', `<svg width="${LOGO_W}" height="${LOGO_H}" `);
      const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml' }));
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    })).catch(() => null);
    return logoPromise;
  }

  function buildKit(doc, ctx, W, H, ratio, logo, kit) {
    const u = Math.min(W / REF_W, H / REF_H);
    const cx = W / 2, cy = H / 2;
    // The lamp's hot spot in the middle of the screen, falling off to the edges.
    const base = ctx.createRadialGradient(cx, cy * 0.96, 0, cx, cy, Math.hypot(W, H) * 0.55);
    base.addColorStop(0, '#454545');
    base.addColorStop(0.45, '#292929');
    base.addColorStop(1, '#0b0b0b');
    // The leader is a stock of its own, a lighter gray, in a slightly tighter pool of light than
    // the picture's: the rings and the number are lit, and the frame falls away around them.
    const leaderBase = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(W, H) * 0.525);
    leaderBase.addColorStop(0, '#666');
    leaderBase.addColorStop(0.44, '#474747');
    leaderBase.addColorStop(1, '#151515');
    const leaderVignette = ctx.createRadialGradient(cx, cy, Math.min(W, H) * 0.28, cx, cy, Math.hypot(W, H) * 0.53);
    leaderVignette.addColorStop(0, 'rgba(0,0,0,0)');
    leaderVignette.addColorStop(0.45, 'rgba(0,0,0,0.43)');
    leaderVignette.addColorStop(0.75, 'rgba(0,0,0,0.69)');
    leaderVignette.addColorStop(1, 'rgba(0,0,0,0.92)');
    const vignette = ctx.createRadialGradient(cx, cy, Math.min(W, H) * 0.32, cx, cy, Math.hypot(W, H) * 0.56);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(0.7, 'rgba(0,0,0,0.42)');
    vignette.addColorStop(1, 'rgba(0,0,0,0.88)');
    let layer = null;
    if (logo) {
      const lw = Math.round(REF_W * 0.56 * u), lh = Math.round(lw * LOGO_H / LOGO_W);
      const pad = Math.ceil(16 * u);
      const c = doc.createElement('canvas');
      c.width = lw + pad * 2; c.height = lh + pad * 2;
      const g = c.getContext('2d');
      g.shadowColor = 'rgba(255,255,255,0.32)';
      g.shadowBlur = 10 * u;
      g.drawImage(logo, pad, pad, lw, lh);
      g.shadowBlur = 0;
      g.globalAlpha = 0.9;
      g.drawImage(logo, pad, pad, lw, lh);
      layer = { canvas: c, x: Math.round(cx - lw / 2 - pad), y: Math.round(cy - lh / 2 - pad) };
    }
    // A grain about a CSS pixel across, whatever the player's size: film's grain is fine to the
    // eye at any distance.
    return { ...kit, base, leaderBase, vignette, leaderVignette, logo: layer, grainScale: Math.max(1, ratio) };
  }

  function stillWanted(doc) {
    const view = doc.defaultView;
    return !!(view && view.matchMedia && view.matchMedia('(prefers-reduced-motion: reduce)').matches)
      || doc.documentElement.matches('.reduce-motion, .reduce-balance-motion');
  }

  // ---- the reel, laid over a <video> ----
  // It sits right after the video and takes the video's box, corners and all, so whatever the
  // player does to the video's size (expanded, the chat's room, an approval squeezing it) the
  // reel follows. It hides the video's controls too: there is nothing left for them to do.
  function mount(video) {
    const doc = video.ownerDocument;
    const el = doc.createElement('div');
    el.className = 'end-reel';
    el.hidden = true;
    el.setAttribute('aria-hidden', 'true');
    const canvas = doc.createElement('canvas');
    el.append(canvas);
    video.after(el);
    const ctx = canvas.getContext('2d');
    let kit = null, logo = null, raf = 0, frame = 0, last = 0, still = false;
    const shared = { script: writeScript(), grain: null };

    function place() {
      if (el.hidden) return;
      el.style.left = video.offsetLeft + 'px';
      el.style.top = video.offsetTop + 'px';
      el.style.width = video.offsetWidth + 'px';
      el.style.height = video.offsetHeight + 'px';
      el.style.borderRadius = doc.defaultView.getComputedStyle(video).borderRadius;
      const box = el.getBoundingClientRect();
      const ratio = Math.min(doc.defaultView.devicePixelRatio || 1, 2, 1600 / Math.max(1, box.width));
      const W = Math.max(1, Math.round(box.width * ratio)), H = Math.max(1, Math.round(box.height * ratio));
      if (kit && canvas.width === W && canvas.height === H && kit.logoReady === !!logo) return;
      canvas.width = W; canvas.height = H;
      if (!shared.grain) shared.grain = makeGrain(doc);
      kit = { ...buildKit(doc, ctx, W, H, ratio, logo, shared), logoReady: !!logo };
      paint(ctx, W, H, frame, kit);
    }
    function tick(now) {
      raf = 0;
      if (el.hidden) return;
      if (!last || now - last >= 1000 / FPS) {
        last = last && now - last < 250 ? last + 1000 / FPS : now;
        frame = (frame + 1) % LOOP;
        if (kit) paint(ctx, canvas.width, canvas.height, frame, kit);
      }
      raf = doc.defaultView.requestAnimationFrame(tick);
    }
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(() => place()) : null;
    sizes?.observe(video);

    function show() {
      if (!el.hidden) return;
      el.hidden = false;
      still = stillWanted(doc);
      // A frame with nothing passing through it, for anyone who has asked for less motion.
      frame = still ? STILL : 0; last = 0;
      place();
      // The leader's face ships with the extension; until it has loaded the number is drawn in
      // whatever the system has.
      if (!still) doc.fonts?.load(`700 100px ${NUMERAL_FONT}`).catch(() => {});
      if (!logo) loadLogo().then((img) => { logo = img; if (img && !el.hidden) { kit = null; place(); } });
      if (!still && !raf) raf = doc.defaultView.requestAnimationFrame(tick);
    }
    function hide() {
      el.hidden = true;
      if (raf) doc.defaultView.cancelAnimationFrame(raf);
      raf = 0;
    }
    doc.defaultView.addEventListener('resize', place);
    return { el, show, hide, get shown() { return !el.hidden; } };
  }

  // ---- when to roll it ----
  // A live stream whose playlist is closed plays out and fires ended. One whose playlist just
  // stops growing never does: the player waits, and the browser spins. So a wait on a live
  // stream that outlasts STALL_MS is an end too, and a stream that fails outright is another.
  // live() says whether what is playing is live; a replay or a file that ends is left on its
  // last frame with the browser's own replay button, and one that stalls can still be seeked.
  // If the stream picks up again, onBack hands the screen back.
  function watchEnd(video, { live, onEnd, onBack, stallMs = STALL_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let timer = null, out = null;
    const settle = () => { if (timer !== null) clearTimer(timer); timer = null; };
    function end(why) {
      settle();
      if (out) return;
      out = why;
      onEnd(why);
    }
    video.addEventListener('waiting', () => {
      if (out || timer !== null || !live()) return;
      timer = setTimer(() => {
        timer = null;
        if (live() && !video.paused && video.readyState < 3) end('stalled');
      }, stallMs);
    });
    video.addEventListener('playing', () => {
      settle();
      if (!out) return;
      out = null;
      onBack();
    });
    video.addEventListener('ended', () => { if (live()) end('ended'); });
    return {
      // A fatal error: hls.js gave up, or the browser could not play the source.
      fail() { end('failed'); },
      // A new source, or none: forget the last one.
      reset() { settle(); out = null; },
      get out() { return out; },
    };
  }

  const api = { mount, watchEnd, writeScript, FPS, LOOP, LEAD, STILL, STALL_MS };
  root.SidecarEndReel = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
