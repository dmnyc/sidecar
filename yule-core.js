// THE YULE LOG. A fire on the hearth in the stream player for the days up to Christmas,
// December 18 through December 25 on the device's own calendar, and gone the rest of the year.
// A nod to the first one, WPIX's in New York on Christmas Eve 1966: about 17 seconds of a
// fireplace, looped.
//
// The picture is a silent 13-second loop of a hearth, framed close, on a locked-off camera, cut
// so its last frame runs into its first (Pexels video 13270910, free to use under the Pexels
// license), hosted on nostr.build.
// The crackle is not a recording: it is made here with Web Audio, sharp clicks and the odd snap
// with nothing under them, so there is no audio file to fetch or license and no loop to hear.
// The video does carry a silent audio track, because without one Chrome grays out the player’s
// own mute button and volume slider; with it they work, and the crackle follows them.
(function (root) {
  'use strict';

  const VIDEO_URL = 'https://v.nostr.build/55TfJ271j1BnhPvsS93aj5.mp4';
  const FIRST_DAY = 18;
  const LAST_DAY = 25;

  // December is month 11. Local time, so the fire lights and goes out at the user's midnight.
  function inYuleWeek(date = new Date()) {
    return date.getMonth() === 11 && date.getDate() >= FIRST_DAY && date.getDate() <= LAST_DAY;
  }

  // The season a card answer belongs to, so next year's week asks again.
  function yuleSeason(date = new Date()) {
    return String(date.getFullYear());
  }

  // The cards show a fire and a log. The log emoji came in 2020 (Emoji 13), and an older system
  // draws it as an empty box, so it is drawn once on a small canvas first: a font that has it
  // paints color, one that lacks it paints a plain box or nothing. Asked once a session.
  const FIRE = '\u{1F525}', LOG = '\u{1FAB5}';
  function hasColor(data) {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 64 && (Math.abs(data[i] - data[i + 1]) > 24 || Math.abs(data[i + 1] - data[i + 2]) > 24)) return true;
    }
    return false;
  }
  let logShows = null;
  function logEmojiShows(doc = root.document) {
    if (logShows !== null) return logShows;
    logShows = false;
    try {
      const canvas = doc.createElement('canvas');
      canvas.width = canvas.height = 32;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.textBaseline = 'top'; g.font = '28px sans-serif'; g.fillStyle = '#000';
      g.fillText(LOG, 0, 0);
      logShows = hasColor(g.getImageData(0, 0, 32, 32).data);
    } catch (_) { /* no document or canvas: leave the log out */ }
    return logShows;
  }
  function cardGlyph(doc) {
    return logEmojiShows(doc) ? FIRE + LOG : FIRE;
  }

  // The pops, as a schedule: when each starts (seconds from now), how loud, how bright and how
  // narrow. Kept apart from the audio so a test can read it. A fire crackles in small runs, so
  // the clicks come in bursts at irregular gaps: mostly one or two, now and then a run of four
  // or five, about two or three clicks a second in all, and one in eight a louder snap.
  function popSchedule(seconds, random = Math.random) {
    const pops = [];
    for (let at = 0; ;) {
      at += 0.08 - Math.log(1 - random()) / 1.6;
      if (at >= seconds) break;
      const count = 1 + Math.floor(random() * random() * 5);
      for (let i = 0; i < count && at < seconds; i++) {
        const snap = random() < 0.12;
        pops.push({
          at,
          gain: snap ? 0.5 + random() * 0.35 : 0.12 + random() * 0.22,
          freq: snap ? 1500 + random() * 2000 : 3000 + random() * 4000,
          q: snap ? 1.5 : 4,
          length: snap ? 0.012 + random() * 0.02 : 0.0015 + random() * 0.0035,
        });
        at += 0.012 + random() * 0.05;
      }
    }
    return pops;
  }

  // The crackle itself. Built on first start (an AudioContext wants a tap behind it), then
  // scheduled a few seconds ahead at a time so it never runs dry and stops at once.
  function createCrackle(AudioContextClass = root.AudioContext || root.webkitAudioContext) {
    let ctx = null, master = null, noise = null, timer = null, until = 0, volume = 0.6;
    const AHEAD = 4;
    function noiseBuffer() {
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      return buf;
    }
    function schedule() {
      if (!ctx) return;
      const now = ctx.currentTime;
      if (until < now) until = now;
      const span = now + AHEAD - until;
      if (span <= 0) return;
      for (const pop of popSchedule(span)) {
        const at = until + pop.at;
        const src = ctx.createBufferSource(); src.buffer = noise;
        src.playbackRate.value = 0.8 + Math.random() * 0.6;
        const band = ctx.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = pop.freq; band.Q.value = pop.q;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, at);
        env.gain.linearRampToValueAtTime(pop.gain, at + 0.001);
        env.gain.exponentialRampToValueAtTime(0.0001, at + pop.length);
        src.connect(band).connect(env).connect(master);
        src.start(at, Math.random() * 1.5, pop.length + 0.02);
      }
      until += span;
    }
    return {
      start() {
        if (!AudioContextClass) return false;
        if (!ctx) {
          ctx = new AudioContextClass();
          noise = noiseBuffer();
          master = ctx.createGain(); master.connect(ctx.destination);
        }
        master.gain.value = volume;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        until = ctx.currentTime; schedule();
        clearInterval(timer); timer = setInterval(schedule, 1000);
        return true;
      },
      stop() {
        clearInterval(timer); timer = null;
        // Already scheduled pops are cut by dropping the master's level; the next start makes a new one.
        if (master) { master.gain.value = 0; master.disconnect(); master = ctx.createGain(); master.connect(ctx.destination); }
        until = 0;
      },
      // Follows the player's own volume and mute, so the fire is as loud as the slider says.
      setVolume(level) {
        volume = Math.max(0, Math.min(1, Number(level) || 0));
        if (master) master.gain.value = volume;
      },
      get running() { return !!timer; },
    };
  }

  const api = { VIDEO_URL, FIRST_DAY, LAST_DAY, inYuleWeek, yuleSeason, hasColor, cardGlyph, popSchedule, createCrackle };
  // A test resets the remembered answer to try another canvas.
  Object.defineProperty(api, '_resetGlyph', { value: () => { logShows = null; } });
  root.SidecarYule = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
