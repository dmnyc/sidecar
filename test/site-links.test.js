'use strict';

// The Nostr apps and wallets lists are on sidecar.top. Every way to them opens the right address
// in the language chosen in Sidecar, and no page still points at the ones that used to ship.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

async function load(lang, links = []) {
  const ctx = { SidecarI18n: { lang, ready: Promise.resolve() }, document: { querySelectorAll: () => links } };
  ctx.self = ctx;
  vm.runInNewContext(read('site-links.js'), ctx);
  await null; await null;
  return ctx.SidecarSite;
}

test('the address carries the language chosen in Sidecar, and nothing else', async () => {
  assert.equal((await load('de')).listUrl('apps'), 'https://sidecar.top/apps?lang=de');
  assert.equal((await load('pt-BR')).listUrl('wallets'), 'https://sidecar.top/wallets?lang=pt-BR');
  assert.equal((await load('en-XA')).listUrl('apps'), 'https://sidecar.top/apps?lang=en', 'the test language is not one the site has');
});

test('release notes open at the version asked for, and none ship in the guide', async () => {
  assert.equal((await load('de')).releaseUrl('1.22.1'), 'https://sidecar.top/releases#v1.22.1');
  assert.doesNotMatch(read('help.html'), /whats-?new/i);
  assert.doesNotMatch(read('sidepanel.js'), /#whats-new/);
});

test('a page’s own links get the language too', async () => {
  const a = { dataset: { siteList: 'wallets' }, href: 'https://sidecar.top/wallets' };
  await load('ar', [a]);
  assert.equal(a.href, 'https://sidecar.top/wallets?lang=ar');
});

test('every link to a list works before the script runs, and is marked for it', () => {
  for (const page of ['welcome.html', 'help.html']) {
    const html = read(page);
    const links = [...html.matchAll(/<a\b[^>]*href="https:\/\/sidecar\.top\/(apps|wallets)"[^>]*>/g)];
    assert.ok(links.length >= 4, page + ' does not link the lists');
    for (const [tag, list] of links) {
      assert.match(tag, new RegExp(`data-site-list="${list}"`), page + ': ' + tag);
      assert.match(tag, /target="_blank" rel="noopener"/, page + ': ' + tag);
    }
    assert.ok(html.indexOf('src="i18n.js"') < html.indexOf('src="site-links.js"'), page + ' loads site-links.js before i18n.js');
  }
  const panel = read('sidepanel.html');
  assert.ok(panel.indexOf('src="i18n.js"') < panel.indexOf('src="site-links.js"') && panel.indexOf('src="site-links.js"') < panel.indexOf('src="sidepanel.js"'));
});

test('nothing opens a page that no longer ships', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'wallets.html')));
  for (const f of fs.readdirSync(ROOT).filter((n) => /\.(js|html)$/.test(n))) {
    assert.doesNotMatch(read(f), /['"]wallets\.html/, f);
    assert.doesNotMatch(read(f), /icons\/apps\//, f);
  }
});
