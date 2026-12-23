'use strict';

// NIP-98 HTTP auth (kind 27235) approval card against the REAL extension, on BOTH
// approval surfaces: the side panel card (#approval-preview) and the popup window
// (prompt.html?id=..., #preview). Verifies:
//   - same-origin request shows "Signs a request to <host> (<METHOD>)" with no origin note
//   - cross-origin request shows the destination AND the calm origin note naming the page
//   - missing u/method tags say so plainly
//   - neither surface overflows horizontally at panel/popup width

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startExtension, CHROME } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 120000 };

const readCard = (root) => `(() => {
  const box = document.querySelector(${JSON.stringify(root)});
  if (!box) return null;
  const summary = box.querySelector('.http-auth-summary');
  const dest = summary ? summary.querySelector('.http-auth-dest') : null;
  const origin = summary ? summary.querySelector('.http-auth-origin') : null;
  return {
    rows: [...box.querySelectorAll(':scope > .row')].map((r) => [r.children[0].textContent, r.children[1].textContent]),
    dest: dest ? dest.textContent : null,
    origin: origin ? origin.textContent : null,
    overflow: summary ? summary.scrollWidth > summary.clientWidth + 1 : false,
  };
})()`;

async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out waiting for HTTP-auth approval card');
}

test('HTTP auth approval shows destination, calm cross-origin line, and missing-tags copy on both surfaces', opts, async (t) => {
  const site = http.createServer((_q, r) => {
    r.setHeader('content-type', 'text/html');
    r.end('<!doctype html><title>http-auth-test</title><p>http-auth-test');
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const port = site.address().port;
  const pageHost = `127.0.0.1:${port}`;
  let x;
  try { x = await startExtension(); } catch (e) { site.close(); if (e.skip) return t.skip(e.message); throw e; }

  try {
    await x.reload();
    const page = await x.openPage(`http://${pageHost}/`);
    await page.evaluate('new Promise((r) => { const t = setInterval(() => { if (window.nostr) { clearInterval(t); r(true); } }, 50); })');
    const cardUp = () => x.waitFor(`(() => { const v = document.getElementById('view-approval'); return !!v && !v.classList.contains('hidden'); })()`, 10000);
    const settle = async (btnId = 'approval-reject') => {
      await new Promise((r) => setTimeout(r, 700)); // a card takes no yes for its first 0.6 s
      await x.evaluate(`document.getElementById(${JSON.stringify(btnId)}).click()`);
      await x.waitFor(`document.getElementById('view-approval').classList.contains('hidden')`, 8000);
    };

    // Connect the page first so subsequent signEvent requests show sign cards.
    await page.evaluate('window.nostr.getPublicKey().then(() => 0, () => 0)', { wait: false });
    await cardUp();
    await settle('approval-allow');

    const checkBothSurfaces = async (tags, expectedDest, expectedOrigin, label) => {
      await page.evaluate(
        `window.nostr.signEvent({ kind: 27235, content: '', tags: ${JSON.stringify(tags)}, created_at: Math.floor(Date.now() / 1000) }).then(() => 0, () => 0)`,
        { wait: false }
      );
      await cardUp();

      const assertCard = async (evaluate, root, who) => {
        const c = await until(async () => {
          const v = await evaluate(readCard(root));
          return v && v.dest ? v : null;
        });
        assert.deepEqual(c.rows[0], ['Kind', '27235 · HTTP auth'], `${label} (${who})`);
        assert.equal(c.dest, expectedDest, `${label} (${who}) dest`);
        assert.equal(c.origin, expectedOrigin, `${label} (${who}) origin note`);
        assert.equal(c.overflow, false, `${label} (${who}) must not overflow horizontally`);
      };

      await assertCard((e) => x.evaluate(e), '#approval-preview', 'panel');

      const pending = (await x.message({ type: 'SIDECAR_GET_PENDING' })).result;
      assert.ok(pending && pending.head && pending.head.id, `${label}: no pending request for popup`);
      const popup = await x.openPage(`chrome-extension://${x.extId}/prompt.html?id=${pending.head.id}`);
      await assertCard((e) => popup.evaluate(e), '#preview', 'popup');
      await popup.close();

      await settle('approval-reject');
    };

    // 1. Same-origin request: destination shown, no cross-origin note.
    await checkBothSurfaces(
      [['u', `http://${pageHost}/api/upload`], ['method', 'post']],
      `Signs a request to ${pageHost} (POST)`,
      null,
      'same-origin'
    );

    // 2. Cross-origin request: destination shown + calm cross-origin note naming the page.
    await checkBothSurfaces(
      [['u', 'https://nostr.build/api/v2/nip96/upload'], ['method', 'POST']],
      'Signs a request to nostr.build (POST)',
      `This goes to nostr.build, which isn’t this page’s origin (${pageHost}).`,
      'cross-origin'
    );

    // 3. Same host, different scheme (https vs http): calm cross-origin note names both origins.
    await checkBothSurfaces(
      [['u', `https://${pageHost}/api/upload`], ['method', 'GET']],
      `Signs a request to ${pageHost} (GET)`,
      `This goes to https://${pageHost}, which isn’t this page’s origin (http://${pageHost}).`,
      'scheme-mismatch'
    );

    // 4. Missing u and method tags: stated plainly.
    await checkBothSurfaces(
      [],
      'No destination URL or HTTP method is named.',
      null,
      'missing-tags'
    );

    assert.deepEqual(x.errors, []);
  } finally {
    x.close();
    site.close();
  }
});
