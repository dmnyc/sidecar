// Sidecar — NIP-05 addresses: checking one, the domain's mark, and the address line in a list of
// people. Shared by the panel (profiles and search) and the composer pages (the @ list), so an
// address is checked by the same rules wherever it shows.
//
// Needs composer-core.js, i18n.js and private-host.js on the same page.

(function (root) {
  'use strict';

  const h = (...a) => root.SidecarCore.h(...a);

  const NIP05_TIMEOUT = 6000;
  const NIP05_TTL = 10 * 60 * 1000;
  // A failure we could not explain expires fast: someone on a train should not carry a
  // stale "unreachable" for ten minutes after their connection comes back.
  const NIP05_TTL_UNKNOWN = 30 * 1000;
  const _nip05Cache = new Map(); // nip05|pubkey -> { res, expiresAt }
  const _nip05Running = new Map(); // nip05|pubkey -> the check on its way, so a repaint joins it

  async function checkNip05(nip05, pubkey) {
    const id = String(nip05 || '').trim();
    const at = id.indexOf('@');
    const name = at === -1 ? '_' : id.slice(0, at);
    // A public domain and nothing else, before anything is asked: this is a stranger's text on
    // its way into a URL.
    const domain = publicDomain(id);
    if (!domain || !name) return { status: 'malformed', ok: false, known: true };
    let res;
    try {
      res = await fetch(
        'https://' + domain + '/.well-known/nostr.json?name=' + encodeURIComponent(name),
        // no-cache REVALIDATES before serving: some hosts (nodestrich.com, for one)
        // send their list with a 48-hour max-age, so a handle added to it after the
        // browser first cached the file read as "the domain doesn't list this name"
        // for two days — across every panel reload, since the HTTP cache outlives
        // the page. The in-memory cache below still rate-limits disclosures; this
        // only stops the HTTP cache from answering a check that has to be a check.
        // redirect: NIP-05 says a redirect must not be followed, since whoever controls one
        // path on a host could then answer for all of it. It reads as unreachable.
        { signal: AbortSignal.timeout(NIP05_TIMEOUT), cache: 'no-cache', redirect: 'error' }
      );
    } catch (_) {
      // Offline, DNS failure, TLS failure, or a timeout. We did not reach the domain, so
      // we know nothing about the identifier — which is NOT the same as it being wrong.
      return { status: 'unreachable', ok: false, known: false };
    }
    if (!res.ok) return { status: 'http', ok: false, known: false, code: res.status };
    let data;
    try {
      data = await res.json();
    } catch (_) {
      return { status: 'malformed', ok: false, known: false };
    }
    const names = data && data.names;
    if (!names || typeof names !== 'object') return { status: 'malformed', ok: false, known: false };
    const key = Object.keys(names).find((k) => k.toLowerCase() === name.toLowerCase());
    // Checked, and the domain does not list this name at all.
    if (!key) return { status: 'absent', ok: false, known: true };
    // Checked, and it points somewhere else. The loud one.
    if (names[key] !== pubkey) return { status: 'mismatch', ok: false, known: true, found: names[key] };
    return { status: 'ok', ok: true, known: true };
  }

  // CACHED, because the overview drawer is expanded by default: every render of the
  // Accounts tab used to fire a request at a third party, telling that host when the user
  // is active and how often. Same answer, far fewer disclosures.
  // Cached, with force as the way around it: the in-memory TTL rate-limits
  // disclosures to the domain, but the badge is also the refresh affordance — a
  // tap must mean a real check, not a re-read of the last one.
  async function verifyNip05(nip05, pubkey, opts) {
    const cacheKey = nip05 + '|' + pubkey;
    if (!(opts && opts.force)) {
      const hit = _nip05Cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) return hit.res;
    }
    if (!(opts && opts.force) && _nip05Running.has(cacheKey)) return _nip05Running.get(cacheKey);
    const run = checkNip05(nip05, pubkey).then((res) => {
      _nip05Cache.set(cacheKey, {
        res,
        expiresAt: Date.now() + (res.known ? NIP05_TTL : NIP05_TTL_UNKNOWN),
      });
      return res;
    });
    _nip05Running.set(cacheKey, run);
    try { return await run; }
    finally { if (_nip05Running.get(cacheKey) === run) _nip05Running.delete(cacheKey); }
  }
  // The last answer, at once, or null: what a list redrawn on every keystroke paints from.
  function knownNip05(nip05, pubkey) {
    const hit = _nip05Cache.get(nip05 + '|' + pubkey);
    return hit && hit.expiresAt > Date.now() ? hit.res : null;
  }

  // ---- the domain's own mark, beside a NIP-05 that verified ---------------------------
  //
  // ONLY WHEN IT VERIFIED, which is the whole design rather than a refinement of it. A
  // favicon beside a name is borrowed credibility, and beside an identifier that has just
  // FAILED to verify it would be borrowed from the very domain that declined to vouch for
  // it. "satoshi@bitcoin.org" wearing bitcoin.org's mark is a better lie than the same
  // text on its own, so a verdict of anything but ok paints nothing.
  //
  // PRIVACY: this costs no disclosure that has not already happened. Verification fetches
  // /.well-known/nostr.json from this exact host moments earlier, so the host has already
  // seen a request attributable to the same person at the same moment; the image adds no
  // new party and carries no referrer and no credentials. Gating on the verdict also means
  // a domain we could not reach is not asked a second time. Noted in PRIVACY.md.
  //
  // The host -> icon store is shared with the relay rows (sidepanel.js). A host's favicon does not depend on why we wanted it, and a relay that is also
  // somebody's NIP-05 domain should cost one lookup rather than two.
  function nip05Domain(nip05) {
    const s = String(nip05 || '').trim();
    const at = s.indexOf('@');
    const domain = at === -1 ? s : s.slice(at + 1);
    // A BARE DOMAIN OR NOTHING. This value comes from a stranger's kind 0 and is about to
    // be interpolated into a URL, so anything carrying a scheme, a path, a port, a query
    // or credentials is refused rather than cleaned up: "evil.com/a@x" must not become a
    // fetch of evil.com, and "localhost" must not become a request to the user's machine.
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i
      .test(domain) ? domain.toLowerCase() : '';
  }

  // The same, and not a name that only means something on the reader's own network.
  function publicDomain(nip05) {
    const domain = nip05Domain(nip05);
    const PH = root.SidecarPrivateHost;
    return domain && !(PH && PH.isPrivateHostname(domain)) ? domain : '';
  }

  function nip05FaviconEl(nip05) {
    const domain = nip05Domain(nip05);
    if (!domain) return null;
    // Not loading: 'lazy'. It is hidden until it loads (styles.css), and Chrome never loads a lazy
    // image that is hidden, so the mark never showed.
    const img = h('img', { className: 'nip05-favicon', alt: '', referrerPolicy: 'no-referrer' });
    let candidates = [];
    let i = 0;
    img.addEventListener('error', () => {
      if (++i < candidates.length) { img.src = candidates[i]; return; }
      // Exhausted. Remembered as having none, or every repaint walks four 404s again for
      // exactly the domains that will never answer.
      img.remove();
      rememberRelayIcon(domain, '');
    });
    img.addEventListener('load', () => {
      img.classList.add('ok');
      rememberRelayIcon(domain, candidates[i]);
    });
    // Already known: drawn at once, so a list that redraws does not blink.
    if (relayIconCache.has(domain)) {
      const icon = relayIconCache.get(domain);
      if (!icon) return null;
      candidates = [icon];
      img.classList.add('ok');
      img.src = icon;
      return img;
    }
    loadRelayIcons().then(() => {
      if (!img.isConnected) return;
      const known = relayIconCache.get(domain);
      // has(), not get(): '' is a real answer meaning "checked, has none", and it is
      // falsy, so the two must not be conflated.
      if (relayIconCache.has(domain) && !known) { img.remove(); return; }
      candidates = known ? [known] : FAVICON_PATHS.map((path) => 'https://' + domain + path);
      img.src = candidates[0];
    }, () => {});
    return img;
  }

  // ---- a host's icon, kept for a month (relay rows and NIP-05 marks share it) ----
  const RELAY_ICON_STORE = 'sidecar_relay_icons';
  const RELAY_ICON_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const relayIconCache = new Map(); // host -> url ('' = known to have none)

  // Jumble's list, in Jumble's order — most to least common.
  const FAVICON_PATHS = ['/favicon.ico', '/favicon.svg', '/favicon.png', '/apple-touch-icon.png'];

  async function loadRelayIcons() {
    if (relayIconCache.size) return;
    try {
      const all = await new Promise((res) => {
        chrome.storage.local.get(RELAY_ICON_STORE, (o) => {
          if (chrome.runtime.lastError) return res(null);
          res(o && o[RELAY_ICON_STORE]);
        });
      });
      const now = Date.now();
      Object.entries(all || {}).forEach(([host, rec]) => {
        if (rec && now - (rec.at || 0) < RELAY_ICON_TTL_MS) relayIconCache.set(host, rec.icon || '');
      });
    } catch (_) {}
  }

  let relayIconWrites = Promise.resolve(); // same read-modify-write hazard as the NIP-65 store
  function rememberRelayIcon(host, iconUrl) {
    if (relayIconCache.get(host) === iconUrl) return relayIconWrites;
    relayIconCache.set(host, iconUrl);
    relayIconWrites = relayIconWrites.then(async () => {
      try {
        const all = await new Promise((res) => {
          chrome.storage.local.get(RELAY_ICON_STORE, (o) => res((o && o[RELAY_ICON_STORE]) || {}));
        });
        all[host] = { icon: iconUrl, at: Date.now() };
        await new Promise((res) => chrome.storage.local.set({ [RELAY_ICON_STORE]: all }, () => res()));
      } catch (_) {}
    });
    return relayIconWrites;
  }

  // ---- the address line under a name, in a list of people ----
  //
  // Many people share a name and a picture, and an address anybody can type into a profile
  // proves nothing. So it is plain text until its domain has named this key, and only then
  // wears the domain's mark and the verified badge. A failed check draws nothing: no accusation in a list.
  //
  // Only something shaped like an address is shown. The field is free text, and "Verified ✓"
  // under a name would be the badge this line exists to withhold.
  const LOCAL_RE = /^[a-z0-9._+-]{1,64}$/i;
  function addressText(nip05) {
    const s = typeof nip05 === 'string' && nip05.length <= 320 ? nip05.trim() : '';
    const domain = s && publicDomain(s);
    if (!domain) return '';
    const at = s.indexOf('@');
    const name = at === -1 ? '_' : s.slice(0, at);
    if (!LOCAL_RE.test(name)) return '';
    return name === '_' ? domain : name + '@' + domain;
  }

  function addressLine(nip05, pubkey) {
    const text = addressText(nip05);
    if (!text) return null;
    const el = h('span', { className: 'ac-item-addr' }, [
      h('span', { className: 'ac-item-addr-text', dir: 'ltr', textContent: text }),
    ]);
    const id = nip05.trim();
    const paint = (res) => {
      el.querySelectorAll('.nip05-favicon, .nip05-badge').forEach((n) => n.remove());
      if (!res || !res.ok) return;
      const mark = nip05FaviconEl(id);
      if (mark) el.prepend(mark);
      const badge = h('span', { className: 'nip05-badge nip05-ok', title: root.SidecarI18n.t('Verified') });
      badge.append(root.SidecarCore.icon('verified'));
      el.append(badge);
    };
    const known = knownNip05(id, pubkey);
    if (known) paint(known);
    return { el, known: !!known, check: () => verifyNip05(id, pubkey).then((res) => { if (el.isConnected) paint(res); }) };
  }

  // CHECKED ONLY WHERE IT IS SEEN. Asking a domain tells it somebody looked, so nothing is asked
  // while the list is still changing, for a row scrolled out of sight, or twice for one answer,
  // and only a few are asked at a time. Each list has its own checker; a new list replaces the
  // last one's queue.
  const CHECK_AFTER_MS = 350;
  const CHECKS_AT_ONCE = 4;
  let checking = 0;
  const waiting = [];
  function pump() {
    while (checking < CHECKS_AT_ONCE && waiting.length) {
      const line = waiting.shift();
      if (!line.el.isConnected) continue;
      checking++;
      line.check().catch(() => {}).then(() => { checking--; pump(); });
    }
  }
  function addressChecker() {
    let timer = null;
    let seen = null;
    return function (box, lines) {
      clearTimeout(timer);
      if (seen) { seen.disconnect(); seen = null; }
      const todo = (lines || []).filter((l) => !l.known);
      if (!todo.length) return;
      timer = setTimeout(() => {
        const byEl = new Map(todo.map((l) => [l.el, l]));
        const watch = seen = new IntersectionObserver((entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            watch.unobserve(e.target);
            waiting.push(byEl.get(e.target));
          }
          pump();
        }, { root: box });
        todo.forEach((l) => watch.observe(l.el));
      }, CHECK_AFTER_MS);
    };
  }

  root.SidecarNip05 = {
    checkNip05, verifyNip05, knownNip05, nip05Domain, nip05FaviconEl, addressText, addressLine, addressChecker,
    relayIconCache, FAVICON_PATHS, loadRelayIcons, rememberRelayIcon,
  };
})(typeof self !== 'undefined' ? self : this);
