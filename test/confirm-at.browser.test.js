'use strict';

// A copy says it worked on the button that was tapped, not in a toast over the panel
// (issue: fewer toasts). confirmAt is the one place that does it: the words or the icon
// change for a moment and come back, the button keeps its width, a second tap does not
// take "Copied" as the text to go back to, and a screen reader hears it.
// Against the real extension.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const announced = `(document.getElementById('sc-announce') || {}).textContent || ''`;

test('confirmAt changes the button for a moment, keeps its width, and is read out', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const ev = (s) => x.evaluate(s);

    // A text button: the words change, the width holds, and the words come back.
    await ev(`(() => {
      const b = document.createElement('button');
      b.id = 'ca-text'; b.className = 'secondary'; b.style.position = 'fixed'; b.style.top = '0';
      b.textContent = 'Copy a rather long label';
      document.body.append(b);
      window.__w = b.getBoundingClientRect().width;
      window.SidecarCore.confirmAt(b, { label: 'Copied', ms: 400 });
    })()`);
    assert.equal(await ev(`document.getElementById('ca-text').textContent`), 'Copied');
    assert.equal(await ev(`document.getElementById('ca-text').getBoundingClientRect().width === window.__w`), true, 'the button changed width');
    // The live region fills a beat after it empties; a background page's timers run late.
    await x.waitFor(`${announced} === 'Copied'`);

    // A second tap mid-moment, then the end: the original words, not "Copied".
    await ev(`window.SidecarCore.confirmAt(document.getElementById('ca-text'), { label: 'Copied', ms: 400 })`);
    // Waited for rather than slept on: a background page's timers run late.
    await x.waitFor(`document.getElementById('ca-text').textContent !== 'Copied'`);
    assert.equal(await ev(`document.getElementById('ca-text').textContent`), 'Copy a rather long label');
    assert.equal(await ev(`document.getElementById('ca-text').style.minWidth`), '', 'the held width was left behind');

    // An icon button: the icon becomes a check, with the class, and both go back.
    await ev(`(() => {
      const b = document.createElement('button');
      b.id = 'ca-icon'; b.className = 'icon-btn sm';
      b.append(window.SidecarCore.icon('copy'));
      document.body.append(b);
      window.__before = b.innerHTML;
      window.SidecarCore.confirmAt(b, { cls: 'is-copied', ms: 300 });
    })()`);
    assert.equal(await ev(`document.getElementById('ca-icon').innerHTML === window.__before`), false, 'the icon did not change');
    assert.equal(await ev(`document.getElementById('ca-icon').classList.contains('is-copied')`), true);
    await x.waitFor(`!document.getElementById('ca-icon').classList.contains('is-copied')`);
    assert.equal(await ev(`document.getElementById('ca-icon').innerHTML === window.__before`), true, 'the copy icon did not come back');
    assert.equal(await ev(`document.getElementById('ca-icon').classList.contains('is-copied')`), false);

    // What the page writes into the target during the moment is left alone at its end.
    await ev(`(() => {
      const b = document.createElement('button');
      b.id = 'ca-own'; b.textContent = 'Copy';
      document.body.append(b);
      window.__done = false;
      window.SidecarCore.confirmAt(b, { label: 'Copied', ms: 300 });
      b.textContent = 'Something new';
      setTimeout(() => { window.__done = true; }, 350);
    })()`);
    await x.waitFor(`window.__done`);
    assert.equal(await ev(`document.getElementById('ca-own').textContent`), 'Something new');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('sharing that falls back to a copy says so on the button, with no toast', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    const ev = (s) => x.evaluate(s);
    await ev(`(() => {
      window.__copied = [];
      navigator.share = undefined;
      navigator.clipboard.writeText = (s) => { window.__copied.push(s); return Promise.resolve(); };
    })()`);
    await ev(`document.getElementById('share-sidecar-btn').click()`);
    await sleep(200);
    assert.equal((await ev(`window.__copied`)).length, 1, 'nothing was copied');
    assert.equal(await ev(`document.querySelector('#share-sidecar-btn span').textContent`), 'Copied ✓');
    assert.equal(await ev(`document.querySelectorAll('#toasts .toast').length`), 0, 'a toast still came up');
    await x.waitFor(`${announced} === 'Message copied. Share it with a friend.'`);
    await x.waitFor(`document.querySelector('#share-sidecar-btn span').textContent !== 'Copied ✓'`);
    assert.equal(await ev(`document.querySelector('#share-sidecar-btn span').textContent`), 'Share with a friend');
    assert.equal(await ev(`!!document.querySelector('#share-sidecar-btn svg')`), true, 'the share icon was lost');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('unlocking says nothing in a toast: the panel coming up is the news', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    await x.reload();
    await x.message({ type: 'SIDECAR_LOCK' });
    await x.waitFor(`!document.getElementById('view-lock').classList.contains('hidden')`, 10000);
    await x.evaluate(`(() => {
      document.getElementById('unlock-pin').value = ${JSON.stringify(_internals.PIN)};
      document.getElementById('unlock-form').requestSubmit();
    })()`);
    await x.waitFor(`!document.getElementById('view-main').classList.contains('hidden')`, 10000);
    await x.waitFor(`${announced} === 'Unlocked'`);
    assert.equal(await x.evaluate(`document.querySelectorAll('#toasts .toast').length`), 0, 'a toast still said Unlocked');
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});
