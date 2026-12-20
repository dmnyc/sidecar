'use strict';

// THE DIRECTORY'S FILTER AND SEARCH, as data. `filterItems` keeps every stream, only video, or
// only audio rooms, and narrows by the words of a search across title, summary, categories and
// the host's name, in any case.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterItems } = require('../stream-core.js');

const items = [
  { key: 'a', title: 'Morning talk at the pier', room: true, summary: '', categories: ['coffee'] },
  { key: 'b', title: 'Harbor cam at dusk', summary: 'Boats coming in', categories: ['boats'], host: 'h' },
  { key: 'c', title: 'Night radio hour', summary: '', categories: [] },
];
const keys = (list) => list.map((i) => i.key);

test('all keeps every item, in order', () => {
  assert.deepEqual(keys(filterItems(items, {})), ['a', 'b', 'c']);
  assert.deepEqual(keys(filterItems(items)), ['a', 'b', 'c']);
});

test('rooms keeps only rooms, video only the rest', () => {
  assert.deepEqual(keys(filterItems(items, { type: 'rooms' })), ['a']);
  assert.deepEqual(keys(filterItems(items, { type: 'video' })), ['b', 'c']);
});

test('isRoom decides for items that do not carry the mark, such as bookmarks', () => {
  const isRoom = (item) => item.key === 'c';
  assert.deepEqual(keys(filterItems(items, { type: 'rooms', isRoom })), ['c']);
  assert.deepEqual(keys(filterItems(items, { type: 'video', isRoom })), ['a', 'b']);
});

test('search matches title, summary and categories, case-insensitively', () => {
  assert.deepEqual(keys(filterItems(items, { query: 'HARBOR' })), ['b']);
  assert.deepEqual(keys(filterItems(items, { query: 'boats coming' })), ['b']);
  assert.deepEqual(keys(filterItems(items, { query: 'coffee' })), ['a']);
  assert.deepEqual(keys(filterItems(items, { query: '  ' })), ['a', 'b', 'c']);
});

test('every word of the search must match, in any order', () => {
  assert.deepEqual(keys(filterItems(items, { query: 'dusk harbor' })), ['b']);
  assert.deepEqual(keys(filterItems(items, { query: 'dusk pier' })), []);
});

test('the host name matches when it is known', () => {
  const hostName = (item) => (item.host === 'h' ? 'Captain Ana' : '');
  assert.deepEqual(keys(filterItems(items, { query: 'captain', hostName })), ['b']);
  assert.deepEqual(keys(filterItems(items, { query: 'captain' })), []);
});

test('search and type combine', () => {
  assert.deepEqual(keys(filterItems(items, { type: 'rooms', query: 'harbor' })), []);
  assert.deepEqual(keys(filterItems(items, { type: 'video', query: 'night' })), ['c']);
});

test('hostile input does not throw', () => {
  assert.deepEqual(filterItems(null, { query: 'x' }), []);
  assert.deepEqual(keys(filterItems([null, { key: 'z', title: 7, categories: 'no' }], { query: '' })), ['z']);
  assert.deepEqual(keys(filterItems([{ key: 'z', title: 7, categories: 'no' }], { query: '7' })), []);
});
