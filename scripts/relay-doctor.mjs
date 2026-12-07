#!/usr/bin/env node
// relay-doctor — audit a pubkey's NIP-65 relay list for liveness and write viability,
// then print a recommended replacement list.
//
// Why this exists: a NIP-65 write set is the single point of failure for posting in
// any outbox-model client (Jumble, Coracle, noStrudel). A relay that has gone dark,
// started charging, or begun gating writes behind a subscription looks identical to a
// working one in every client's relay editor — you only find out when a note silently
// fails to land. This measures each relay instead of trusting the list.
//
// KEY SAFETY: this tool never asks for, reads, or handles a private key. It only
// reads from relays. To publish a corrected list it prints a `nak event` command for
// you to run yourself, so your key stays in whatever you already trust with it.
//
// Usage:
//   node scripts/relay-doctor.mjs <npub-or-hex>            audit the current list
//   node scripts/relay-doctor.mjs <npub> --candidates      also probe the candidate pool
//   node scripts/relay-doctor.mjs <npub> --json            machine-readable
//   node scripts/relay-doctor.mjs --defaults [--json]      pre-release check of relay-policy.js
//   node scripts/relay-doctor.mjs --defaults --write-test  also post from a throwaway key to each starter relay
//   node scripts/relay-doctor.mjs --pool-review [--json]   before a release: what to drop from the starter pool, and what to add
//
// Dev-only: scripts/ is stripped from the packaged extension by scripts/package.sh.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function loadRelayPolicy() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'relay-policy.js'), 'utf8');
  const ctx = { self: {}, globalThis: {} };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.runInNewContext(src, ctx);
  return ctx.SidecarRelayPolicy;
}
const POLICY = loadRelayPolicy();

const CONNECT_TIMEOUT = 6000;
const READ_TIMEOUT = 7000;
const NIP11_TIMEOUT = 6000;
const CONCURRENCY = 8;

// Bootstrap relays used only to FIND the kind:10002. Broad on purpose: if the list
// itself is unreachable we still need to read it from somewhere.
const BOOTSTRAP = [...new Set([
  ...POLICY.NIP65_INDEXER_RELAYS,
  ...Object.keys(POLICY.DEFAULT_RELAYS),
])];

// Reach tiers. Latency is a terrible sole ranking for a WRITE relay: what matters is
// how many people's clients read from it. A 55ms fediverse bridge is a worse write
// target than a 330ms relay half of Nostr subscribes to. Tier 1 = broad general-purpose
// reach, tier 2 = solid but narrower, tier 3 = niche/special-purpose (bridges, AI,
// single-community). Latency only breaks ties within a tier.
const REACH = new Map([
  ['wss://nos.lol', 1],
  ['wss://relay.damus.io', 1],
  ['wss://relay.primal.net', 1],
  ['wss://relay.snort.social', 1],
  ['wss://purplepag.es', 1],
  ['wss://relay.nostr.band', 1],
  ['wss://nostr.mom', 2],
  ['wss://relay.noswhere.com', 2],
  ['wss://nostr.bitcoiner.social', 2],
  ['wss://relay.nostrplebs.com', 2],
  ['wss://nostr.oxtr.dev', 2],
  ['wss://relay.nostr.bg', 2],
  ['wss://offchain.pub', 2],
  ['wss://relay.mostr.pub', 3],
  ['wss://relay.poster.place', 3],
]);
const tierOf = (url) => REACH.get(url) ?? 2;

// Widely-used open relays worth considering as write targets. Probed, never assumed —
// the point of this tool is that any of these can be down on any given day.
const CANDIDATES = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://nostr.mom',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://purplepag.es',
  'wss://nostr21.com',
  'wss://relay.nostr.band',
  'wss://relay.noswhere.com',
  'wss://offchain.pub',
  'wss://relay.mostr.pub',
  'wss://nostr.bitcoiner.social',
  'wss://relay.nostr.bg',
  'wss://nostr.oxtr.dev',
  'wss://relay.nostrplebs.com',
];

// ---------- bech32 (npub decode only; no deps) ----------
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Decode(str) {
  const pos = str.lastIndexOf('1');
  if (pos < 1) throw new Error('not bech32');
  const data = [];
  for (const ch of str.slice(pos + 1).toLowerCase()) {
    const v = CHARSET.indexOf(ch);
    if (v === -1) throw new Error('bad bech32 char');
    data.push(v);
  }
  // drop the 6-symbol checksum, convert 5-bit groups to bytes
  let acc = 0, bits = 0;
  const out = [];
  for (const v of data.slice(0, -6)) {
    acc = (acc << 5) | v;
    bits += 5;
    while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
  }
  return Buffer.from(out).toString('hex');
}
function toHexPubkey(input) {
  const s = String(input || '').trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return s.toLowerCase();
  if (/^npub1/i.test(s)) return bech32Decode(s);
  throw new Error(`Not an npub or 64-char hex pubkey: ${s}`);
}

// ---------- relay primitives ----------
function httpFromWss(url) {
  return url.replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://').replace(/\/+$/, '');
}

// NIP-11 relay information document. Tells us payment/auth/write gating BEFORE we
// misread a subscriber-only relay as simply healthy.
async function nip11(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), NIP11_TIMEOUT);
  try {
    const res = await fetch(httpFromWss(url), {
      headers: { Accept: 'application/nostr+json' },
      signal: ctl.signal,
    });
    const body = await res.text();
    if (!res.ok) return { ok: false, status: res.status, note: body.slice(0, 120).trim() };
    try {
      const j = JSON.parse(body);
      const lim = j.limitation || {};
      return {
        ok: true,
        status: res.status,
        name: j.name || '',
        paymentRequired: lim.payment_required === true,
        authRequired: lim.auth_required === true,
        restrictedWrites: lim.restricted_writes === true,
      };
    } catch (_) {
      return { ok: false, status: res.status, note: body.slice(0, 120).trim() };
    }
  } catch (e) {
    return { ok: false, status: 0, note: e.name === 'AbortError' ? 'timeout' : String(e.message || e) };
  } finally {
    clearTimeout(t);
  }
}

// Open a socket, ask for one event, and time how long until EOSE. Proves the relay
// both accepts a connection and actually serves queries — a relay can complete the
// handshake and then never answer, which reads as "up" to a naive connect check.
function probe(url, authorHex, kinds = [1]) {
  return new Promise((resolve) => {
    const started = Date.now();
    let ws, settled = false, sawEvent = false, opened = 0;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(connTimer);
      clearTimeout(readTimer);
      try { if (ws) ws.close(); } catch (_) {}
      resolve(r);
    };
    const connTimer = setTimeout(() => done({ up: false, reason: 'connect timeout' }), CONNECT_TIMEOUT);
    let readTimer;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      return done({ up: false, reason: `bad url (${e.message || e})` });
    }
    ws.onopen = () => {
      opened = Date.now();
      clearTimeout(connTimer);
      readTimer = setTimeout(
        () => done({ up: true, served: false, connectMs: opened - started, reason: 'no EOSE' }),
        READ_TIMEOUT
      );
      const filter = authorHex ? { kinds, authors: [authorHex], limit: 1 } : { kinds, limit: 1 };
      try { ws.send(JSON.stringify(['REQ', 'rd', filter])); } catch (_) {}
    };
    ws.onmessage = (m) => {
      let msg;
      try { msg = JSON.parse(String(m.data)); } catch (_) { return; }
      if (msg[0] === 'EVENT') sawEvent = true;
      // Some relays demand NIP-42 AUTH before serving; that's a write blocker too.
      if (msg[0] === 'AUTH') {
        return done({ up: true, served: false, authChallenge: true, connectMs: opened - started, reason: 'demands AUTH' });
      }
      if (msg[0] === 'CLOSED') {
        return done({ up: true, served: false, connectMs: opened - started, reason: `CLOSED: ${msg[2] || ''}`.trim() });
      }
      if (msg[0] === 'EOSE') {
        return done({ up: true, served: true, hasAuthorData: sawEvent, connectMs: opened - started, readMs: Date.now() - opened });
      }
    };
    ws.onerror = () => done({ up: false, reason: `handshake refused (${httpFromWss(url)} may 403 or be offline)` });
    ws.onclose = () => done({ up: false, reason: 'closed before serving' });
  });
}

async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    })
  );
  return out;
}

// Fetch the newest kind:10002 across the bootstrap set (newest created_at wins).
function fetchRelayList(authorHex) {
  return new Promise((resolve) => {
    let best = null, pending = BOOTSTRAP.length;
    const finish = () => resolve(best);
    const overall = setTimeout(finish, READ_TIMEOUT + 2000);
    for (const url of BOOTSTRAP) {
      let ws, closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try { if (ws) ws.close(); } catch (_) {}
        if (--pending === 0) { clearTimeout(overall); finish(); }
      };
      const t = setTimeout(close, READ_TIMEOUT);
      try { ws = new WebSocket(url); } catch (_) { clearTimeout(t); close(); continue; }
      ws.onopen = () => {
        try { ws.send(JSON.stringify(['REQ', 'rl', { kinds: [10002], authors: [authorHex], limit: 1 }])); } catch (_) {}
      };
      ws.onmessage = (m) => {
        let msg;
        try { msg = JSON.parse(String(m.data)); } catch (_) { return; }
        if (msg[0] === 'EVENT' && msg[2]) {
          const ev = msg[2];
          if (!best || ev.created_at > best.created_at) best = ev;
        } else if (msg[0] === 'EOSE') { clearTimeout(t); close(); }
      };
      ws.onerror = () => { clearTimeout(t); close(); };
      ws.onclose = () => { clearTimeout(t); close(); };
    }
  });
}

function parseRelayTags(ev) {
  const out = [];
  for (const t of (ev && ev.tags) || []) {
    if (t[0] !== 'r' || !t[1]) continue;
    const marker = (t[2] || '').toLowerCase();
    out.push({
      url: t[1].replace(/\/+$/, ''),
      read: marker === '' || marker === 'read',
      write: marker === '' || marker === 'write',
    });
  }
  return out;
}

// A relay is a viable WRITE target only if it serves queries AND doesn't gate writes.
// Paid / restricted-write / AUTH-demanding relays may still work for the subscriber,
// so they're flagged rather than condemned — the tool can't verify a subscription.
function classify(p, n11) {
  if (!p.up) return { verdict: 'down', writeSafe: false, why: p.reason };
  if (p.authChallenge) return { verdict: 'auth-gated', writeSafe: false, why: 'demands NIP-42 AUTH' };
  if (!p.served) return { verdict: 'not-serving', writeSafe: false, why: p.reason || 'connected but never answered' };
  const gates = [];
  if (n11.ok) {
    if (n11.paymentRequired) gates.push('payment required');
    if (n11.restrictedWrites) gates.push('restricted writes');
    if (n11.authRequired) gates.push('auth required');
  }
  if (gates.length) return { verdict: 'gated', writeSafe: false, why: gates.join(', ') };
  return { verdict: 'healthy', writeSafe: true, why: '' };
}

async function audit(urls, authorHex, kinds = [1]) {
  return mapLimited(urls, CONCURRENCY, async (url) => {
    const [p, n11] = await Promise.all([probe(url, authorHex, kinds), nip11(url)]);
    return { url, probe: p, nip11: n11, ...classify(p, n11) };
  });
}

const ICON = { healthy: '✓', gated: '$', 'auth-gated': 'A', 'not-serving': '~', down: '✗' };
function line(r) {
  const ms = r.probe.up && r.probe.served ? `${r.probe.connectMs}ms/${r.probe.readMs}ms` : '—';
  const extra = r.why ? `  ${r.why}` : '';
  const name = r.nip11.ok && r.nip11.name ? `  (${r.nip11.name})` : '';
  return `  ${ICON[r.verdict] || '?'} ${r.url.padEnd(34)} ${String(r.verdict).padEnd(12)} ${ms.padEnd(14)}${extra}${name}`;
}

// NIP-65: "Clients SHOULD guide users to keep kind:10002 lists small (2-4 relays of
// each category)." Read relays matter most here — every client publishing a note that
// tags you is told to send it to ALL of them, so an oversized read list taxes everyone
// who mentions you and gives you more places to poll for the same mentions.
function sizeAdvice(writeCount, readCount) {
  const out = [];
  const judge = (n, kind, why) => {
    if (n < 2) out.push(`  ⚠ ${n} ${kind} relay${n === 1 ? '' : 's'} — below NIP-65's 2-4. ${why}`);
    else if (n > 4) out.push(`  ⚠ ${n} ${kind} relays — above NIP-65's 2-4. ${why}`);
    else out.push(`  ✓ ${n} ${kind} relays — within NIP-65's 2-4.`);
  };
  judge(writeCount, 'write', 'One bad day and posts silently fail.');
  judge(readCount, 'read', 'Every client that mentions you fans out to all of them.');
  return out.join('\n');
}

// --check "wss://a,wss://b=write,wss://c=read" — audit a set you're considering,
// instead of the one currently published. No marker means read+write.
function parseCheckSpec(spec) {
  return String(spec)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^(.*?)(?:=(read|write))?$/i.exec(s);
      const url = m[1].replace(/\/+$/, '');
      const marker = (m[2] || '').toLowerCase();
      return { url, read: marker === '' || marker === 'read', write: marker === '' || marker === 'write' };
    });
}

// One kind:10002 from a key minted here and thrown away, to each relay, then read back.
// Never the user's key: this tool still never touches one.
async function freshKeyWrites(urls) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'nostr-tools.js'), 'utf8');
  const ctx = { crypto: globalThis.crypto, TextEncoder, TextDecoder, console };
  ctx.globalThis = ctx; ctx.self = ctx; ctx.window = ctx;
  vm.runInNewContext(src + ';globalThis.__NT = NostrTools;', ctx);
  const NT = ctx.__NT;
  const one = (url) => new Promise((resolve) => {
    // A key per relay: some relays copy events from others, and one that already holds
    // the same key's list from elsewhere refuses this one as old.
    const sk = NT.generateSecretKey();
    const pk = NT.getPublicKey(sk);
    // Built inside the bundle's realm: its serializer checks the arrays it is handed.
    ctx.__tpl = JSON.stringify({ kind: 10002, created_at: Math.floor(Date.now() / 1000), tags: [['r', url]], content: '' });
    const ev = NT.finalizeEvent(vm.runInContext('JSON.parse(__tpl)', ctx), sk);
    let ws; let stage = 'publish';
    const end = (v) => { clearTimeout(timer); try { ws.close(); } catch (_) {} resolve(v); };
    const timer = setTimeout(() => end(stage === 'publish' ? 'no answer to the post' : 'accepted, but not served back'), 10000);
    try { ws = new WebSocket(url); } catch (_) { return end('could not connect'); }
    ws.onerror = () => end('could not connect');
    ws.onopen = () => ws.send(JSON.stringify(['EVENT', ev]));
    ws.onmessage = (m) => {
      let d; try { d = JSON.parse(m.data); } catch (_) { return; }
      if (d[0] === 'OK' && stage === 'publish') {
        if (!d[2]) return end('refused: ' + (d[3] || 'no reason given'));
        stage = 'read';
        ws.send(JSON.stringify(['REQ', 'w', { kinds: [10002], authors: [pk] }]));
      } else if (d[0] === 'EVENT' && stage === 'read') end('accepted');
      else if ((d[0] === 'EOSE' || d[0] === 'CLOSED') && stage === 'read') end('accepted, but not served back');
    };
  });
  return Promise.all(urls.map(async (u) => [u, await one(u)]));
}

// ---------- --pool-review: keeping the starter pool honest, once per release ----------
//
// The starter pool (relay-policy.js) is what new accounts are offered at setup and what the
// Profile tab suggests. Relays die, start charging or start turning strangers away, and new
// ones earn their place, so the pool is reviewed before every release rather than trusted.
// This probes the pool and a wider candidate list, posts from a throwaway key to each relay
// that answers, and counts how many published relay lists name each one (reach: where other
// people's apps will actually look). It reports; the pool changes only in a release's own
// pull request, with the reason written into docs/relay-pool.md.
const POOL_CANDIDATES = [
  ...CANDIDATES,
  'wss://relay.btcforplebs.com', 'wss://nostr.data.haus', 'wss://relay.nostr.net',
  'wss://relay.ditto.pub', 'wss://relay.coinos.io', 'wss://relay.nos.social',
  'wss://nostr-pub.wellorder.net', 'wss://relay.westernbtc.com', 'wss://relay.0xchat.com',
];
// A candidate named by fewer published lists than this is too little read to offer.
const MIN_REACH = 20;

function sampleReach(indexers, pages = 6) {
  const one = (url, filter) => new Promise((resolve) => {
    const out = []; let ws;
    const done = () => { clearTimeout(timer); try { ws.close(); } catch (_) {} resolve(out); };
    const timer = setTimeout(done, 12000);
    try { ws = new WebSocket(url); } catch (_) { return done(); }
    ws.onopen = () => ws.send(JSON.stringify(['REQ', 'r', filter]));
    ws.onmessage = (m) => {
      let d; try { d = JSON.parse(m.data); } catch (_) { return; }
      if (d[0] === 'EVENT') out.push(d[2]);
      else if (d[0] === 'EOSE' || d[0] === 'CLOSED') done();
    };
    ws.onerror = done;
  });
  return (async () => {
    const latest = new Map();
    for (const ix of indexers) {
      let until = Math.floor(Date.now() / 1000);
      for (let i = 0; i < pages; i++) {
        const evs = await one(ix, { kinds: [10002], limit: 500, until });
        if (!evs.length) break;
        for (const e of evs) { const prev = latest.get(e.pubkey); if (!prev || prev.created_at < e.created_at) latest.set(e.pubkey, e); }
        until = Math.min(...evs.map((e) => e.created_at)) - 1;
      }
    }
    // Read relays only (marker absent or "read"): reach is where other apps look for you.
    const reach = new Map();
    const norm = (u) => String(u).trim().toLowerCase().replace(/\/+$/, '');
    for (const e of latest.values()) {
      const seen = new Set();
      for (const tg of e.tags || []) if (tg[0] === 'r' && tg[1] && tg[2] !== 'write') seen.add(norm(tg[1]));
      for (const u of seen) reach.set(u, (reach.get(u) || 0) + 1);
    }
    return { lists: latest.size, reach: (u) => reach.get(norm(u)) || 0 };
  })();
}

async function poolReview(asJson) {
  const pool = [...POLICY.STARTER_RELAYS];
  // Indexers keep profiles and lists, not notes: one would take this kind:10002 test post and
  // still be no place to post to.
  const urls = [...new Set([...pool, ...POOL_CANDIDATES])].filter((u) => pool.includes(u) || !POLICY.isIndexerUrl(u));
  const [results, sample] = await Promise.all([audit(urls, null, [1]), sampleReach([...POLICY.NIP65_INDEXER_RELAYS])]);
  const up = results.filter((r) => r.writeSafe).map((r) => r.url);
  const writes = new Map(await freshKeyWrites(up));
  const rows = results.map((r) => ({
    url: r.url,
    inPool: pool.includes(r.url),
    verdict: r.verdict,
    why: r.why || '',
    newKey: writes.get(r.url) || (r.writeSafe ? 'not tried' : 'skipped'),
    reach: sample.reach(r.url),
  }));
  const drop = rows.filter((r) => r.inPool && (r.verdict !== 'healthy' || r.newKey !== 'accepted'));
  const add = rows.filter((r) => !r.inPool && r.verdict === 'healthy' && r.newKey === 'accepted' && r.reach >= MIN_REACH)
    .sort((a, b) => b.reach - a.reach);
  if (asJson) {
    console.log(JSON.stringify({ listsSampled: sample.lists, rows, drop, add }, null, 2));
  } else {
    console.log(`\nrelay-doctor --pool-review (${sample.lists} published relay lists sampled for reach)\n`);
    console.log('  ' + 'relay'.padEnd(34) + 'pool  ' + 'verdict'.padEnd(13) + 'reach  new key');
    for (const r of rows.sort((a, b) => (b.inPool - a.inPool) || (b.reach - a.reach))) {
      console.log(`  ${r.url.padEnd(34)}${(r.inPool ? 'yes' : '').padEnd(6)}${r.verdict.padEnd(13)}${String(r.reach).padStart(5)}  ${r.newKey}`);
    }
    console.log(drop.length ? '\nDrop from the pool (or find out why):' : '\nEvery pool relay is healthy and takes a post from a new key.');
    for (const r of drop) console.log(`  - ${r.url}: ${r.verdict}${r.why ? ` (${r.why})` : ''}; new key: ${r.newKey}`);
    console.log(add.length ? `\nWorth considering (healthy, takes a new key, named by ${MIN_REACH}+ lists):` : '\nNo candidate outside the pool qualifies.');
    for (const r of add) console.log(`  + ${r.url}: named by ${r.reach} lists`);
    console.log('\nThe pool changes in relay-policy.js and PRIVACY.md, with the reason in docs/relay-pool.md.\n');
  }
  process.exitCode = drop.length ? 1 : 0;
}

async function auditDefaults(asJson) {
  const defaultEntries = Object.entries(POLICY.DEFAULT_RELAYS).map(([url, flags]) => ({
    url,
    read: flags.read !== false,
    write: flags.write !== false,
  }));
  const starterUrls = [...POLICY.STARTER_RELAYS];
  const profileIndexers = [...POLICY.INDEXER_RELAYS];
  const nip65Indexers = [...POLICY.NIP65_INDEXER_RELAYS];

  // Indexers are queried by author (replaceable kind:0 / kind:10002), not unscoped feeds.
  // Probing a ubiquitous public key verifies both liveness AND that the relay actually serves that kind.
  const INDEXER_PROBE_PUBKEY = '82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2';
  const [defaultRes, profileIdxRes, nip65IdxRes] = await Promise.all([
    // Every starter relay too, not only those that are also bootstrap relays: the pool is
    // larger than the bootstrap set, and a pool relay nobody probes is one nobody notices die.
    audit([...new Set([...defaultEntries.map((d) => d.url), ...starterUrls])], null, [1]),
    audit(profileIndexers, INDEXER_PROBE_PUBKEY, [0]),
    audit(nip65Indexers, INDEXER_PROBE_PUBKEY, [10002]),
  ]);

  const byDefault = new Map(defaultRes.map((r) => [r.url, r]));
  const failures = [];
  for (const d of defaultEntries) {
    const r = byDefault.get(d.url);
    const ok = d.write ? r.writeSafe : (r.probe.up && r.probe.served && !r.probe.authChallenge);
    if (!ok) failures.push({ group: 'default', url: d.url, verdict: r.verdict, why: r.why });
  }
  for (const url of starterUrls) {
    const r = byDefault.get(url);
    if (!r.writeSafe) failures.push({ group: 'starter', url, verdict: r.verdict, why: r.why });
  }
  // --write-test: publish one kind:10002 from a key minted for the run, and read it back.
  // The probe above cannot see a relay that answers reads but turns away keys it has never
  // seen (web-of-trust and membership relays do), and a brand-new key is exactly who the
  // starter pool is for. Opt-in, because it leaves a small event on each relay.
  const writeTests = new Map();
  if (process.argv.includes('--write-test')) {
    for (const [url, verdict] of await freshKeyWrites(starterUrls)) {
      writeTests.set(url, verdict);
      if (verdict !== 'accepted') failures.push({ group: 'starter write', url, verdict: 'refused a new key', why: verdict });
    }
  }
  for (const r of profileIdxRes) {
    const ok = r.probe.up && r.probe.served && !r.probe.authChallenge && r.probe.hasAuthorData;
    if (!ok) failures.push({ group: 'indexer(kind:0)', url: r.url, verdict: r.verdict, why: r.why || (!r.probe.hasAuthorData ? 'returned 0 kind:0 events' : '') });
  }
  for (const r of nip65IdxRes) {
    const ok = r.probe.up && r.probe.served && !r.probe.authChallenge && r.probe.hasAuthorData;
    if (!ok) failures.push({ group: 'indexer(kind:10002)', url: r.url, verdict: r.verdict, why: r.why || (!r.probe.hasAuthorData ? 'returned 0 kind:10002 events' : '') });
  }

  if (asJson) {
    console.log(JSON.stringify({
      ok: failures.length === 0,
      defaults: defaultRes,
      starters: starterUrls,
      profileIndexers: profileIdxRes,
      nip65Indexers: nip65IdxRes,
      failures,
    }, null, 2));
  } else {
    console.log('\nrelay-doctor --defaults (relay-policy.js pre-release check)\n');
    console.log('Bootstrap & starter relays (kind:1 probe):');
    for (const d of defaultEntries) {
      const tag = starterUrls.includes(d.url) ? '[starter]' : (d.write ? '[rw]' : '[read-only]');
      const w = writeTests.has(d.url) ? `  new key: ${writeTests.get(d.url)}` : '';
      console.log(`${line(byDefault.get(d.url))}  ${tag}${w}`);
    }
    for (const url of starterUrls.filter((u) => !byDefault.has(u) || !POLICY.DEFAULT_RELAYS[u])) {
      const w = writeTests.has(url) ? `  new key: ${writeTests.get(url)}` : '';
      console.log(`${line(byDefault.get(url))}  [starter]${w}`);
    }
    if (!writeTests.size) console.log('  (add --write-test to check each starter relay takes a post from a brand-new key)');
    console.log('\nProfile/follow indexers (kind:0 probe):');
    for (const r of profileIdxRes) console.log(line(r));
    console.log('\nNIP-65 relay-list indexers (kind:10002 probe):');
    for (const r of nip65IdxRes) console.log(line(r));
    if (failures.length) {
      console.log(`\n✗ ${failures.length} built-in relay check${failures.length === 1 ? '' : 's'} failed:`);
      for (const f of failures) console.log(`  - [${f.group}] ${f.url}: ${f.verdict}${f.why ? ` (${f.why})` : ''}`);
      console.log('\nUpdate relay-policy.js and PRIVACY.md if a built-in relay is dead or gated.\n');
    } else {
      console.log('\n✓ All built-in bootstrap, starter, and indexer relays are live and serving.\n');
    }
  }
  if (failures.length) process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const wantCandidates = args.includes('--candidates');
  const wantDefaults = args.includes('--defaults');
  const asJson = args.includes('--json');
  if (wantDefaults) {
    await auditDefaults(asJson);
    return;
  }
  if (args.includes('--pool-review')) {
    await poolReview(asJson);
    return;
  }
  const checkIdx = args.indexOf('--check');
  const checkSpec = checkIdx !== -1 ? args[checkIdx + 1] : null;
  // Skip --check's value when looking for the pubkey, or it gets taken as the npub.
  // The checkIdx !== -1 guard matters: without --check, checkIdx is -1, so `checkIdx + 1`
  // is 0 — which is exactly where a bare pubkey sits. The tool then found no pubkey at
  // all and printed usage unless a flag happened to come first.
  const who = args.find((a, i) => !a.startsWith('--') && !(checkIdx !== -1 && i === checkIdx + 1));
  if (!who && !checkSpec) {
    console.error('Usage: node scripts/relay-doctor.mjs <npub-or-hex> [--candidates] [--json]');
    console.error('       node scripts/relay-doctor.mjs --check "wss://a,wss://b=write,wss://c=read" [<npub>]');
    console.error('       node scripts/relay-doctor.mjs --defaults [--json]');
    console.error('       node scripts/relay-doctor.mjs --pool-review [--json]');
    process.exit(1);
  }
  const hex = who ? toHexPubkey(who) : null;

  if (!asJson) console.log(`\nrelay-doctor — ${checkSpec ? 'proposed set' : who}\n`);

  let ev = null;
  let declared;
  if (checkSpec) {
    declared = parseCheckSpec(checkSpec);
  } else {
    ev = await fetchRelayList(hex);
    if (!ev) {
      console.error('Could not find a kind:10002 relay list for that pubkey on the bootstrap relays.');
      process.exit(2);
    }
    declared = parseRelayTags(ev);
  }
  const declaredUrls = declared.map((d) => d.url);
  const results = await audit(declaredUrls, hex);
  const byUrl = new Map(results.map((r) => [r.url, r]));

  const writeDeclared = declared.filter((d) => d.write);
  const readDeclared = declared.filter((d) => d.read);
  const writeHealthy = writeDeclared.filter((d) => byUrl.get(d.url)?.writeSafe);
  const readHealthy = readDeclared.filter((d) => byUrl.get(d.url)?.writeSafe);

  let candidates = [];
  if (wantCandidates) {
    const fresh = CANDIDATES.filter((c) => !declaredUrls.includes(c));
    candidates = (await audit(fresh, hex)).filter((r) => r.writeSafe);
  }

  if (asJson) {
    console.log(JSON.stringify({
      pubkey: hex,
      listCreatedAt: ev ? ev.created_at : null,
      declared,
      results,
      candidates,
      summary: {
        writeDeclared: writeDeclared.length,
        writeHealthy: writeHealthy.length,
        readDeclared: readDeclared.length,
        readHealthy: readHealthy.length,
      },
    }, null, 2));
    return;
  }

  if (ev) {
    const age = Math.floor((Date.now() / 1000 - ev.created_at) / 86400);
    console.log(`Current list: kind:10002 from ${new Date(ev.created_at * 1000).toISOString().slice(0, 16)}Z (${age}d ago)\n`);
  }
  console.log(`WRITE relays (${writeHealthy.length}/${writeDeclared.length} usable) — these decide whether your posts land:`);
  for (const d of writeDeclared) console.log(line(byUrl.get(d.url)));
  console.log(`\nREAD relays (${readHealthy.length}/${readDeclared.length} usable):`);
  for (const d of readDeclared) console.log(line(byUrl.get(d.url)));

  console.log('\n  ✓ healthy   $ gated (paid/restricted — may work for a subscriber)   A auth-gated   ~ connected but not serving   ✗ down');
  console.log('\n  Probed WITHOUT your key, so a relay you subscribe to can look ✗/A here and still');
  console.log('  work in your signed-in client. That cuts both ways: it is also exactly what a');
  console.log('  lapsed subscription looks like. Verdicts are firm only for OPEN relays.');

  console.log('\nList size (NIP-65 guidance: 2-4 of each category):');
  console.log(sizeAdvice(writeDeclared.length, readDeclared.length));

  // The subtlest failure in a NIP-65 list. A read relay is a MAILBOX: per NIP-65,
  // other people's clients are told to publish notes that tag you to all of your read
  // relays. If a read relay charges, restricts writes, or demands AUTH, those senders
  // are not subscribers and cannot deliver — so mentions addressed to you never arrive.
  // A paid relay is a fine WRITE target (you're the one authenticating) and a poor READ
  // target for exactly the same reason.
  const undeliverable = readDeclared
    .map((d) => byUrl.get(d.url))
    .filter((r) => r && (r.verdict === 'gated' || r.verdict === 'auth-gated'));
  if (undeliverable.length) {
    console.log(`\n⚠  ${undeliverable.length} of your ${readDeclared.length} READ relays can't accept mail from strangers:`);
    for (const r of undeliverable) console.log(`     ${r.url.padEnd(32)} ${r.why}`);
    console.log('   NIP-65 tells other clients to deliver your mentions to every read relay.');
    console.log("   Those senders aren't subscribers, so mentions routed here are dropped.");
    console.log('   Read relays should be OPEN. Keep paid relays as write-only.');
    console.log('   (Relays you merely browse are a client setting, not a NIP-65 read relay.)');
  }

  if (writeHealthy.length < 3) {
    console.log(`\n⚠  Only ${writeHealthy.length} unGated write relay${writeHealthy.length === 1 ? '' : 's'}. Outbox-model clients publish here` +
      '\n   and nowhere else, so a single bad day means posts silently fail.');
  }

  if (wantCandidates) {
    // Reach tier first, latency only as a tiebreak — see REACH.
    candidates.sort((a, b) => tierOf(a.url) - tierOf(b.url) || a.probe.readMs - b.probe.readMs);
    console.log(`\nHealthy candidates to add (${candidates.length} of ${CANDIDATES.filter((c) => !declaredUrls.includes(c)).length} probed):`);
    for (const r of candidates) console.log(`${line(r)}  [tier ${tierOf(r.url)}]`);

    // Recommend: keep every healthy relay already declared, then top up with the
    // highest-reach healthy candidates until there are 4 write targets.
    const keep = writeDeclared.filter((d) => byUrl.get(d.url)?.writeSafe).map((d) => d.url);
    const add = candidates.map((r) => r.url).slice(0, Math.max(0, 4 - keep.length));
    const recommended = [...keep, ...add];
    const gated = writeDeclared.filter((d) => byUrl.get(d.url)?.verdict === 'gated').map((d) => d.url);

    console.log('\n── Recommended write set ──');
    for (const u of recommended) console.log(`  ${u}`);
    if (gated.length) {
      console.log('\n  Keep these too if your subscription is current (this tool cannot check that):');
      for (const u of gated) console.log(`  ${u}`);
    }

    // Emit tags for the user to sign THEMSELVES. No key ever touches this tool.
    const tags = [
      ...recommended.map((u) => ['r', u]),
      ...readHealthy.filter((d) => !recommended.includes(d.url)).map((d) => ['r', d.url, 'read']),
    ];
    console.log('\n── Publish it yourself (your key never enters this tool) ──');
    console.log('  nak event -k 10002 \\');
    for (const t of tags) console.log(`    -t ${t[0]}="${t.slice(1).join(';')}" \\`);
    console.log(`    --sec <your-key-source> ${recommended.join(' ')}`);
    console.log('\n  Or paste these tags into any NIP-65 editor (Sidecar: Profile → relay list).');
    console.log('  ' + JSON.stringify(tags));
  } else {
    console.log('\nRe-run with --candidates to probe replacements and get a recommended set.');
  }
  console.log('');
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
