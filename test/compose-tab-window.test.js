'use strict';

// THE FULL-SIZE COMPOSER OPENS WHERE YOU ARE.
//
// There is one composer tab. It used to stay in the window it was first opened in, so
// pressing Expand in a second window switched to the first one, and with that one on
// another desktop or minimized, nothing seemed to happen. showComposeTab moves the open
// tab into the window you pressed in, and opens a new one there. These run the helper
// against a pretend browser with two windows.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(ROOT, 'composer-core.js'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const thread = fs.readFileSync(path.join(ROOT, 'thread.js'), 'utf8');

function fnSource(src, head) {
  const at = src.indexOf(head);
  assert.ok(at > -1, head + ' is missing');
  let d = 0;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') d++;
    else if (src[i] === '}' && --d === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced');
}

// Two normal windows; the caller sits in `current`. `popup` marks windows tabs cannot move out of.
function browser({ current, lastFocused = current, currentType = 'normal', popup = [] }) {
  const log = [];
  const tabs = new Map([[7, { id: 7, windowId: 1 }]]);
  const chrome = {
    windows: {
      getCurrent: async () => ({ id: current, type: currentType }),
      getLastFocused: async () => ({ id: lastFocused, type: 'normal' }),
      update: async (id, p) => { log.push(['focus', id, p.focused]); },
    },
    tabs: {
      move: async (id, p) => {
        const t = tabs.get(id);
        if (popup.includes(t.windowId)) throw new Error('Tabs can only be moved to and from normal windows.');
        t.windowId = p.windowId; log.push(['move', id, p.windowId]);
      },
      update: async (id, p) => { log.push(['activate', id, p.active]); },
      create: async (p) => { log.push(['create', p.url, p.windowId]); },
    },
  };
  const c = { chrome };
  vm.createContext(c);
  vm.runInContext(fnSource(core, 'async function hereWindow(') + '\n' + fnSource(core, 'async function showComposeTab('), c);
  return { c, log, tabs };
}

test('AN OPEN TAB IN ANOTHER WINDOW IS BROUGHT TO THIS ONE', async () => {
  const { c, log, tabs } = browser({ current: 2 });
  await c.showComposeTab({ tabId: 7, windowId: 1 });
  assert.equal(tabs.get(7).windowId, 2);
  assert.deepEqual(log, [['move', 7, 2], ['activate', 7, true], ['focus', 2, true]]);
});

test('AN OPEN TAB ALREADY HERE IS ONLY SHOWN', async () => {
  const { c, log } = browser({ current: 1 });
  await c.showComposeTab({ tabId: 7, windowId: 1 });
  assert.deepEqual(log, [['activate', 7, true], ['focus', 1, true]]);
});

test('A NEW TAB OPENS IN THIS WINDOW, NAMED, NOT WHEREVER IS CURRENT', async () => {
  const { c, log } = browser({ current: 2 });
  await c.showComposeTab(null, 'chrome-extension://x/compose.html?reply=abc');
  assert.deepEqual(log, [['create', 'chrome-extension://x/compose.html?reply=abc', 2]]);
});

test('FROM A WINDOW THAT IS NOT A NORMAL ONE, THE LAST BROWSER WINDOW IN USE', async () => {
  const { c, log } = browser({ current: 9, currentType: 'popup', lastFocused: 2 });
  await c.showComposeTab(null, 'u');
  assert.deepEqual(log, [['create', 'u', 2]]);
});

test('A TAB THAT CANNOT MOVE IS STILL SHOWN WHERE IT IS', async () => {
  const { c, log } = browser({ current: 2, popup: [1] });
  await c.showComposeTab({ tabId: 7, windowId: 1 });
  assert.deepEqual(log, [['activate', 7, true], ['focus', 1, true]]);
});

test('EVERY ROUTE TO THE COMPOSER TAB GOES THROUGH IT', () => {
  // Comments stripped: they mention the old calls while explaining the new one.
  const bare = (s) => s.replace(/^\s*\/\/.*$/gm, '');
  const routes = [
    fnSource(bare(panel), 'async function handOffToTab('),
    fnSource(bare(panel), 'async function openComposer('),
    fnSource(bare(panel), 'async function openLongformInTab('),
    fnSource(bare(thread), 'async function replyTo('),
  ];
  for (const r of routes) {
    assert.match(r, /showComposeTab\(/);
    assert.doesNotMatch(r, /chrome\.tabs\.create\(|chrome\.windows\.update\(open\.windowId/);
  }
});
