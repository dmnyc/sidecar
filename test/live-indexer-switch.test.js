'use strict';

// THE INDEXERS STAY LOCAL FOR TESTS, AND LIVE ONLY WHEN ASKED. The browser tests send every public
// indexer and starter relay to an empty local relay, so real events for the well-known test keys can
// never reach them. A store-screenshot run with a live client needs the opposite: the client in the
// same browser reads those relays, and Chrome's address rules cover every page in it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _internals: { withIndexersLocal, indexerHosts } } = require('./helpers/real-extension');

const rulesOf = (args) => (args.find((a) => a.startsWith('--host-resolver-rules=')) || '').slice('--host-resolver-rules='.length).split(', ').filter(Boolean);

test('by default every indexer and starter relay goes to the local relay', () => {
  const hosts = indexerHosts();
  assert.ok(hosts.includes('purplepag.es') && hosts.length > 3, 'the relay policy lists were not read: ' + hosts.join(','));
  const args = withIndexersLocal([], 4444);
  assert.deepEqual(rulesOf(args), hosts.map((h) => `MAP ${h} 127.0.0.1:4444`));
  assert.ok(args.includes('--ignore-certificate-errors'));
});

test('a caller\'s own rules come first, so the ones it set still win', () => {
  const args = withIndexersLocal(['--host-resolver-rules=MAP relay.example 127.0.0.1:1'], 4444);
  const rules = rulesOf(args);
  assert.equal(rules[0], 'MAP relay.example 127.0.0.1:1');
  assert.equal(rules.length, indexerHosts().length + 1);
  assert.equal(args.filter((a) => a.startsWith('--host-resolver-rules=')).length, 1, 'Chrome keeps only one rules flag');
});

test('liveIndexers leaves them on the network and the caller\'s flags as they were', () => {
  const given = ['--ignore-certificate-errors', '--host-resolver-rules=MAP relay.example 127.0.0.1:1'];
  const args = withIndexersLocal(given, 4444, { liveIndexers: true });
  assert.deepEqual(args, given);
  assert.notEqual(args, given, 'the caller\'s array was handed back to be changed');
  assert.deepEqual(withIndexersLocal([], 4444, { liveIndexers: true }), []);
});
