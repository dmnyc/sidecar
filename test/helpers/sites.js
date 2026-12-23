'use strict';
// The extension running with two https sites open to it, one.test and two.test, both served
// from this machine.
const { startExtension, sleep, _internals } = require('./real-extension.js');

async function startWithSites(options = {}) {
  const server = await _internals.startRelay({
    tls: _internals.localCert(),
    http: (q, r) => { r.writeHead(200, { 'content-type': 'text/html', ...(q.url === '/sandboxed' ? { 'content-security-policy': 'sandbox allow-scripts' } : {}) }); r.end('<!doctype html><title>site</title><h1>' + q.headers.host + '</h1>'); },
  });
  // The same first site over plain http, and a page either can serve sandboxed.
  const plain = await _internals.startRelay({ http: (q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>plain</title>'); } });
  const x = await startExtension({
    ...options,
    chromeArgs: ['--host-resolver-rules=MAP one.test:80 127.0.0.1:' + plain.port + ', MAP one.test 127.0.0.1:' + server.port + ', MAP two.test 127.0.0.1:' + server.port + (options.hosts ? ', ' + options.hosts : ''), ...(options.chromeArgs || [])],
  }).catch((e) => { server.close(); plain.close(); throw e; });
  const close = x.close;
  x.close = () => { close(); server.close(); plain.close(); };
  x.ok = async (m) => {
    const r = await x.message(m);
    if (!r || !r.ok) throw new Error(m.type + ': ' + JSON.stringify(r));
    return r.result;
  };
  // A test site that Chrome could not load shows an error page, which counts as loaded but has no signer in it.
  // Say why, and load it again.
  const open = x.openPage;
  x.openPage = async (url) => {
    const page = await open(url);
    for (let i = 0; /^https:/.test(url) && i < 3 && await page.evaluate(`!window.nostr && (document.documentElement.innerText.match(/ERR_\\w+/) || [location.href + ' has no signer'])[0]`).then((why) => { if (why) console.error('test site ' + url + ' did not load: ' + why); return why; }); i++) {
      await page.evaluate(`location.href = ${JSON.stringify(url)}`).catch(() => {});
      await sleep(1500);
    }
    return page;
  };
  // Start a request in a page without waiting for it, then read what came back.
  x.ask = async (page, expression) => {
    await page.evaluate(`window.__r = null; (async () => { try { __r = { ok: await (${expression}) }; } catch (e) { __r = { error: String(e && e.message || e) }; } })(); 0`);
    return async (ms = 10000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
        const r = await page.evaluate('window.__r');
        if (r) return r;
      }
      throw new Error('the page got no answer to ' + expression);
    };
  };
  return x;
}
module.exports = { startWithSites, sleep, PIN: _internals.PIN, SK: _internals.SK, startRelay: _internals.startRelay };
