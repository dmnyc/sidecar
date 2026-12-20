'use strict';

// AUDIO ROOMS ARE NOT STREAMS. Some apps announce their talk rooms as live activities, labeled
// `l` "audiospace", with the room's web page as the streaming address. The player cannot play a
// web page, so a room keeps that page as its link, marked as a room: it is live only while its
// announcement is fresh (a web page is never probed as a playlist), and an ended room with no
// recording stays out of Past, where it would have nothing to open. Shaped like a real
// announcement from such an app.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Directory, parse } = require('../stream-core.js');

const room = (time = 1000, status = 'live', extra = []) => ({
  kind: 30311, id: 'r' + time + status, pubkey: 'b'.repeat(64), created_at: time,
  tags: [['d', 'pier'], ['title', 'Morning talk'], ['service', 'https://rooms.example/pier'],
    ['streaming', 'https://rooms.example/pier'], ['status', status], ['L', 'com.example'],
    ['l', 'audiospace', 'com.example'], ...extra],
});

test('an audiospace announcement is a room, linked to its page', () => {
  const item = parse(room(), 1000);
  assert.equal(item.room, true);
  assert.equal(item.url, 'https://rooms.example/pier');
});

test('the room page comes from service before streaming, and only over https', () => {
  const e = room();
  e.tags = e.tags.map((t) => t[0] === 'service' ? ['service', 'https://rooms.example/the-room'] : t[0] === 'streaming' ? ['streaming', 'https://cdn.example/x'] : t);
  assert.equal(parse(e, 1000).url, 'https://rooms.example/the-room');
  e.tags = e.tags.map((t) => t[0] === 'service' ? ['service', 'javascript:alert(1)'] : t[0] === 'streaming' ? ['streaming', 'http://rooms.example/pier'] : t);
  assert.equal(parse(e, 1000).url, null, 'a room with no https page kept a link');
  const d = new Directory(); d.accept(e, 1000);
  assert.equal(d.live(1000).length, 0, 'a room with nothing to open was listed as live');
});

test('a video stream is not a room', () => {
  const e = { kind: 30311, id: 'v', pubkey: 'a'.repeat(64), created_at: 1000, tags: [['d', 'v'], ['status', 'live'], ['streaming', 'https://example.com/live.m3u8'], ['l', 'cornychat.com', 'com.example']] };
  assert.equal(parse(e, 1000).room, false);
});

test('a live room is listed while its announcement is fresh, and never kept by a playlist check', () => {
  const d = new Directory(); d.accept(room(), 1000);
  assert.equal(d.live(1000).length, 1);
  d.verified.set('https://rooms.example/pier', 4600);
  assert.equal(d.live(4700).length, 0, 'a stale room stayed live on a playlist check of its web page');
});

test('an ended room without a recording stays out of Past; one with a recording is kept', () => {
  const d = new Directory(); d.accept(room(1000, 'ended'), 1000);
  assert.equal(d.past().length, 0, 'an ended room with nothing to open was listed in Past');
  const r = new Directory(); r.accept(room(1000, 'ended', [['recording', 'https://cdn.example/talk.mp3']]), 1000);
  assert.equal(r.past().length, 1);
});
