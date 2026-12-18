'use strict';

// A NOW-PLAYING STATUS SENT WHILE YOU STOPPED IS TAKEN DOWN, NOT LEFT UP. Signing and publishing
// take seconds; Stop, or turning "Share what I'm playing" off, in that window used to find no
// status to clear, and the one in flight then landed and stayed public for up to 15 minutes.
// These run the real status functions out of streams.js with the signer held open.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'streams.js'), 'utf8');
const start = source.indexOf('  async function publishMusicStatus()');
const CODE = source.slice(start, source.indexOf('  function setMusicStatusEnabled(', start));

function harness() {
  const sent = [], timers = [];
  let release = null;
  const ctx = {
    generation: 1, musicStatusEnabled: true, musicMode: true, radioMode: true,
    audio: { paused: false },
    statusTimer: null, statusClearTimer: null, statusRefreshTimer: null, statusLast: null,
    musicStatusFields: () => ({ content: 'Song · Station', url: 'https://station.example', seconds: 900 }),
    window: { SidecarStreamChatAccount: {
      identity: () => ({ pubkey: 'a'.repeat(64) }),
      musicStatus: (fields) => {
        sent.push(fields.content);
        if (fields.content === '') return Promise.resolve({ tags: [] });
        // The first publish is held until the test lets it land.
        return new Promise((resolve) => { release = () => resolve({ tags: [['expiration', String(Math.floor(Date.now() / 1000) + 900)]] }); });
      },
    } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
    Date, Math, Number, String,
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { ctx, sent, timers, land: async () => { release(); await new Promise((r) => setImmediate(r)); } };
}

test('stopping while the status is on its way clears it as soon as it lands', async () => {
  const h = harness();
  const publishing = h.ctx.publishMusicStatus();
  // Stop: the player moves on and is no longer in music mode.
  h.ctx.generation++; h.ctx.musicMode = false;
  await h.land(); await publishing; await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.sent, ['Song · Station', ''], 'the status that landed after Stop was not cleared');
  assert.equal(h.ctx.statusLast, null);
});

test('turning sharing off while the status is on its way clears it as soon as it lands', async () => {
  const h = harness();
  const publishing = h.ctx.publishMusicStatus();
  h.ctx.musicStatusEnabled = false;
  await h.land(); await publishing; await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.sent, ['Song · Station', '']);
});

test('pausing while it is on its way takes it down on the usual pause delay', async () => {
  const h = harness();
  const publishing = h.ctx.publishMusicStatus();
  h.ctx.audio.paused = true;
  await h.land(); await publishing;
  assert.deepEqual(h.sent, ['Song · Station'], 'a pause is not a stop: nothing is cleared at once');
  const clear = h.timers.find((t) => t.ms === 60000);
  assert.ok(clear, 'no pause-delay clear was scheduled');
  await clear.fn(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.sent, ['Song · Station', '']);
});

test('still playing when it lands: the status stays and is renewed later', async () => {
  const h = harness();
  const publishing = h.ctx.publishMusicStatus();
  await h.land(); await publishing;
  assert.deepEqual(h.sent, ['Song · Station']);
  assert.ok(h.ctx.statusLast, 'the published status was not recorded');
  assert.ok(h.timers.some((t) => t.ms > 60000), 'a station status is not scheduled for renewal');
});
