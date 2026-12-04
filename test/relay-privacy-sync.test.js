'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadPolicy() {
  const ctx = {};
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'relay-policy.js'), 'utf8'), ctx);
  return ctx.SidecarRelayPolicy;
}

function hostOf(url) {
  return new URL(url).hostname.toLowerCase();
}

describe('relay-policy.js <-> PRIVACY.md sync', () => {
  const policy = loadPolicy();
  const privacy = fs.readFileSync(path.join(ROOT, 'PRIVACY.md'), 'utf8').toLowerCase();

  it('documents every default bootstrap relay in PRIVACY.md', () => {
    for (const url of Object.keys(policy.DEFAULT_RELAYS)) {
      const host = hostOf(url);
      assert.ok(privacy.includes(host), `DEFAULT_RELAYS host ${host} (${url}) is missing from PRIVACY.md`);
    }
  });

  it('documents every starter relay in PRIVACY.md', () => {
    for (const url of policy.STARTER_RELAYS) {
      const host = hostOf(url);
      assert.ok(privacy.includes(host), `STARTER_RELAYS host ${host} (${url}) is missing from PRIVACY.md`);
    }
  });

  it('documents every metadata and NIP-65 indexer in PRIVACY.md', () => {
    for (const url of [...policy.INDEXER_RELAYS, ...policy.NIP65_INDEXER_RELAYS]) {
      const host = hostOf(url);
      assert.ok(privacy.includes(host), `Indexer host ${host} (${url}) is missing from PRIVACY.md`);
    }
  });

  it('keeps STARTER_RELAYS within NIP-65 2-4 write-enabled defaults', () => {
    assert.ok(policy.STARTER_RELAYS.length >= 2 && policy.STARTER_RELAYS.length <= 4);
    for (const url of policy.STARTER_RELAYS) {
      const def = policy.DEFAULT_RELAYS[url];
      assert.ok(def && def.read && def.write, `Starter relay ${url} must be a read+write default relay`);
    }
  });
});
