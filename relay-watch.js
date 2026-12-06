// Sidecar — the periodic check of an account's own relays (isolated module).
//
// WHAT IT DECIDES. Every few hours the panel probes the relays the account has published
// (relay-health.js) and hands the verdicts here. This keeps, per account and relay, the
// run of failed checks, and says which relays have been failing long enough to mention.
//
// CALM ON PURPOSE. A relay that misses one check is usually restarting, or the network
// blinked. So a relay is named only after it has failed at least MIN_FAILS checks spread
// over at least WARN_AFTER, and one answer clears its record. Only 'down' and
// 'not-serving' count as failures (blocksAdd's verdicts): a relay that asks for sign-in,
// or for payment, is answering, and calling it down would be wrong. "Keep it" puts a
// relay's current run aside; a new run, after it has answered again, is a new story.
//
// Pure functions over a plain object, stored by the panel under sidecar_relay_watch:
//   { [pubkey]: { checkedAt, relays: { [url]: { first, last, fails, kept } } } }
(function () {
  'use strict';
  const CHECK_EVERY = 6 * 60 * 60 * 1000;
  const WARN_AFTER = 12 * 60 * 60 * 1000;
  const MIN_FAILS = 2;
  // A relay that fails a round is asked once more this long after, and counts as failing
  // only if it fails again: a blip, a slow wake from sleep, a VPN coming up, or one timeout
  // on a poor connection gets its second chance; a dead relay fails both.
  const RECHECK_MS = 60 * 1000;
  const FAILING = new Set(['down', 'not-serving']);

  function accountOf(store, pubkey) {
    const s = store && typeof store === 'object' ? store : {};
    const a = s[pubkey] && typeof s[pubkey] === 'object' ? s[pubkey] : {};
    return { checkedAt: Number(a.checkedAt) || 0, relays: a.relays && typeof a.relays === 'object' ? a.relays : {} };
  }

  // Whether this account's relays are due a check.
  function due(store, pubkey, now) {
    const at = accountOf(store, pubkey).checkedAt;
    return !at || now - at >= CHECK_EVERY; // never checked is due at once
  }

  // A new store with one round of verdicts ([{ url, verdict }]) recorded. Relays no longer
  // on the list are forgotten, so an old run cannot come back with a relay re-added later.
  function record(store, pubkey, results, now) {
    const prev = accountOf(store, pubkey).relays;
    const relays = {};
    for (const r of results || []) {
      if (!r || !r.url) continue;
      if (!FAILING.has(r.verdict)) continue; // one answer clears the record
      const p = prev[r.url];
      relays[r.url] = p ? { first: p.first, last: now, fails: (p.fails || 0) + 1, kept: !!p.kept } : { first: now, last: now, fails: 1, kept: false };
    }
    return Object.assign({}, store, { [pubkey]: { checkedAt: now, relays } });
  }

  // The relays worth naming, longest failing first, from those still on `urls`.
  function failing(store, pubkey, urls) {
    const relays = accountOf(store, pubkey).relays;
    return (urls || [])
      .filter((u) => {
        const r = relays[u];
        return r && !r.kept && r.fails >= MIN_FAILS && r.last - r.first >= WARN_AFTER;
      })
      .sort((a, b) => relays[a].first - relays[b].first);
  }

  // "Keep it": this run is set aside.
  function keep(store, pubkey, url) {
    const a = accountOf(store, pubkey);
    if (!a.relays[url]) return store;
    const relays = Object.assign({}, a.relays, { [url]: Object.assign({}, a.relays[url], { kept: true }) });
    return Object.assign({}, store, { [pubkey]: { checkedAt: a.checkedAt, relays } });
  }

  // YOUR CONNECTION OR THEIRS. A round where every relay on the list failed may say more
  // about the connection than about the relays (a laptop on hotel Wi-Fi fails them all at
  // once). Such a round asks a control relay as well (needsControl), and counts only if
  // the control answered (roundCounts); a round where any relay answered always counts.
  // The round as it stands after the second try: a relay that answered either time answered.
  function mergeRetry(first, second) {
    const again = new Map((second || []).filter((r) => r && r.url).map((r) => [r.url, r]));
    return (first || []).map((r) => {
      if (!r || !FAILING.has(r.verdict)) return r;
      const s = again.get(r.url);
      return s && !FAILING.has(s.verdict) ? s : r;
    });
  }
  // Which of a round's relays failed, for the second try.
  function failedUrls(results) {
    return (results || []).filter((r) => r && r.url && FAILING.has(r.verdict)).map((r) => r.url);
  }

  function needsControl(results) {
    const rs = (results || []).filter((r) => r && r.url);
    return rs.length > 0 && rs.every((r) => FAILING.has(r.verdict));
  }
  // `controls`: the control relays' verdicts (several, so one control's own outage cannot
  // silence the check). Any one answering shows the connection works.
  function roundCounts(results, controls) {
    const rs = (results || []).filter((r) => r && r.url);
    if (!rs.length) return false;
    if (!needsControl(rs)) return true;
    return [].concat(controls || []).some((c) => c && c.verdict && !FAILING.has(c.verdict));
  }

  // When the run began, for the card's "since".
  function since(store, pubkey, url) {
    const r = accountOf(store, pubkey).relays[url];
    return r ? r.first : 0;
  }

  const api = { CHECK_EVERY, WARN_AFTER, MIN_FAILS, RECHECK_MS, CONTROLS: 3, due, record, failing, keep, since, mergeRetry, failedUrls, needsControl, roundCounts };
  if (typeof self !== 'undefined') self.SidecarRelayWatch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
