'use strict';

// The web-of-trust set behind notification filtering.
//
// Sidecar's existing notification filtering is a DENYLIST in every branch — muted
// pubkeys, threads, hashtags, words, display names — and a denylist cannot win against
// key rotation: fresh keys arrive faster than anyone can mute them, and dictionary text
// defeats word mutes without also eating real conversation. This is the allowlist.
//
// Almost everything below pins the FAIL-OPEN direction. The dangerous failure here is not
// letting a stranger through; it is hiding someone real because a relay was slow, and
// doing it invisibly. The follow-list code already carries that scar.

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const hex = (c) => String(c).repeat(64).slice(0, 64);
const ME = hex('a');

let W;
before(() => {
  const ctx = { self: {}, Set, Promise, String, Array };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'wot.js'), 'utf8'), ctx, { filename: 'wot.js' });
  W = ctx.globalThis.SidecarWot;
  assert.ok(W, 'SidecarWot loaded');
});

test('one vote is not enough, ten is', async () => {
  // THE WHOLE DESIGN. Taking anyone your follows follow is a weak signal — one careless
  // follow launders a stranger in. On a real 1,066-follow list the raw two-hop set runs to
  // about 48.9k people and only ~9.3k clear the bar.
  const follows = Array.from({ length: 12 }, (_, i) => hex('0').slice(0, 62) + String(i).padStart(2, '0'));
  const popular = hex('d');
  const obscure = hex('e');
  const r = await W.build({
    me: ME, follows, chunkSize: 4,
    fetchFollowsOf: async (chunk) => {
      const out = chunk.map(() => popular);          // every seed follows this one
      if (chunk.includes(follows[0])) out.push(obscure); // exactly one follows this one
      return out;
    },
  });
  assert.equal(W.inNetwork(r.set, popular), true, '12 vouches clears a threshold of 10');
  assert.equal(W.inNetwork(r.set, obscure), false, 'one vouch does not');
  assert.equal(r.seen, 2, 'both were seen');
  assert.equal(r.qualified, 1, 'one qualified — reporting both is the point');
});

test('you and your own follows are in unconditionally', async () => {
  // A follow is a louder vote than ten strangers' follows; no threshold should overrule
  // the people you chose yourself.
  const r = await W.build({ me: ME, follows: [hex('b')], fetchFollowsOf: async () => [] });
  assert.equal(W.inNetwork(r.set, ME), true);
  assert.equal(W.inNetwork(r.set, hex('b')), true, 'a direct follow needs no vouching');
});

test('muted people do not get in through the back door', () => {
  const follows = Array.from({ length: 12 }, (_, i) => hex('0').slice(0, 62) + String(i).padStart(2, '0'));
  const creep = hex('c');
  return W.build({
    me: ME, follows, chunkSize: 4,
    muted: new Set([W.short(creep)]),
    fetchFollowsOf: async (chunk) => chunk.map(() => creep),
  }).then((r) => {
    // The denylist and the allowlist compose rather than sitting side by side.
    assert.equal(W.inNetwork(r.set, creep), false, 'muted, however many vouch for them');
    assert.equal(r.qualified, 0);
  });
});

test('EVERY follow is expanded, not the first N', async () => {
  // An earlier version capped seeds at 300 and quietly covered 28% of a real 1,066-follow
  // list while reporting a confident total. The cap that matters is per REQUEST.
  const follows = Array.from({ length: 400 }, (_, i) => hex('0').slice(0, 61) + String(i).padStart(3, '0'));
  let touched = 0;
  const r = await W.build({
    me: ME, follows, chunkSize: 50,
    fetchFollowsOf: async (chunk) => { touched += chunk.length; return []; },
  });
  assert.equal(touched, 400, 'all of them');
  assert.equal(r.expanded, 400);
  assert.equal(r.follows, 400);
});

test('AN EMPTY SET LETS EVERYONE THROUGH', () => {
  // The fail-open contract. No follow list, a failed fetch, a fresh account — none of
  // those are evidence about anybody, and treating them as such hides real replies.
  assert.equal(W.inNetwork(new Set(), hex('9')), true);
  assert.equal(W.inNetwork(null, hex('9')), true);
  assert.equal(W.inNetwork(undefined, hex('9')), true);
});

test('an account with no follows filters nothing', async () => {
  const r = await W.build({ me: ME, follows: [], fetchFollowsOf: async () => [hex('d')] });
  assert.equal(r.set.size, 0, 'the set must be EMPTY, not just small — see inNetwork');
  assert.equal(W.inNetwork(r.set, hex('9')), true, 'a fresh account filters nobody');
});

test('a chunk that fails narrows the set, it does not empty it', async () => {
  // One relay timing out must not turn the panel into a wall of "filtered".
  let call = 0;
  const follows = Array.from({ length: 4 }, (_, i) => hex('0').slice(0, 63) + String(i));
  const r = await W.build({
    me: ME, follows, chunkSize: 1,
    fetchFollowsOf: async () => { call++; if (call === 1) throw new Error('relay timeout'); return []; },
  });
  assert.equal(W.inNetwork(r.set, follows[0]), true, 'hop one never depended on the fetch');
  assert.ok(r.expanded < follows.length, 'and the caller can see it was partial');
});

test('the progress counts every chunk asked, read or not, and only reads count as expanded', async () => {
  // Only reads used to move it, so a build whose chunks were all failing sat at 0 of 873 for
  // minutes and looked hung. Whether the set is whole is still told by `expanded`.
  const follows = Array.from({ length: 4 }, (_, i) => hex('0').slice(0, 63) + String(i));
  const seen = [];
  const r = await W.build({
    me: ME, follows, chunkSize: 1,
    fetchFollowsOf: async (chunk) => { if (chunk[0] === follows[1] || chunk[0] === follows[2]) throw new Error('no relay answered'); return []; },
    onProgress: (done, total) => seen.push(done + '/' + total),
  });
  assert.deepEqual(seen, ['0/4', '1/4', '2/4', '3/4', '4/4']);
  assert.equal(r.expanded, 2);
  assert.equal(r.follows, 4);
});

test('keys are stored truncated, and that only ever fails open', () => {
  // A collision lets a stranger through as in-network, which is the safe direction; the
  // reverse cannot happen, since a real member always matches its own prefix.
  assert.equal(W.KEY_LEN, 16);
  assert.equal(W.short(hex('b')).length, 16);
  assert.equal(W.THRESHOLD, 10, "Wisp's tuned figure, a better start than one invented here");
});

test('junk never narrows the set', async () => {
  const r = await W.build({
    me: 'not-a-key',
    follows: [hex('b'), 'nope', '', null, 123],
    fetchFollowsOf: async () => ['garbage', null],
  });
  assert.equal(W.inNetwork(r.set, hex('b')), true);
  assert.equal(W.inNetwork(r.set, 'not-a-key'), true, 'a malformed pubkey is no reason to bury it');
});

test('partition keeps everything, and judges the right person', () => {
  // A zap receipt is authored by the LNURL service, so filtering on ev.pubkey would judge
  // the wrong party entirely — the caller passes zapSender for exactly this reason.
  const set = new Set([W.short(hex('b'))]);
  const events = [
    { id: '1', pubkey: hex('b') },
    { id: '2', pubkey: hex('9') },
    { id: '3', pubkey: hex('f'), zapper: hex('b') },
  ];
  const { inn, out } = W.partition(set, events, (e) => e.zapper || e.pubkey);
  assert.deepEqual([...inn].map((e) => e.id), ['1', '3']);
  assert.deepEqual([...out].map((e) => e.id), ['2']);
  assert.equal(inn.length + out.length, events.length, 'nothing may be discarded');
});

// ---- how the panel drives it ------------------------------------------------------

const panel = fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

test('the module loads before the panel that reads it', () => {
  assert.match(html, /<script src="wot\.js"><\/script>/);
  assert.ok(
    html.indexOf('<script src="wot.js">') < html.indexOf('<script src="sidepanel.js">'),
    'wot.js must load first — the panel reads self.SidecarWot'
  );
});

test('NOTHING IS DROPPED, ONLY MOVED', () => {
  // The one property that separates this from every content filter that has ever
  // annoyed anybody. Out-of-network rows go into a collapsed, counted group.
  // sortArrivals splits what it is given into the list (inn) and the group (out), every time.
  const sort = panel.slice(panel.indexOf('function sortArrivals('), panel.indexOf('const opened = sortArrivals(shown);'));
  assert.match(sort, /inn: evs\.filter\(\(e\) => !part\.out\.includes\(e\) \|\| j\.lift\.has\(e\.id\)\), out: part\.out\.filter\(\(e\) => !j\.lift\.has\(e\.id\)\)/,
    'what nspam lifts out of the group goes into the list, never nowhere');
  assert.match(sort, /inn: evs\.filter\(\(e\) => !j\.spam\.has\(e\.id\)\), out: evs\.filter\(\(e\) => j\.spam\.has\(e\.id\)\)/,
    'what the spam check sets aside without a network goes into the group');
  assert.match(sort, /return \{ inn: evs, out: \[\] \};/, 'filter off: everything in the list');
  assert.match(panel, /const events = opened\.inn;\s*const offNet = opened\.out;/);
  assert.match(panel, /function showOffNet\(\)/);
  assert.match(panel, /tn\('\{\{count\}\} from outside your network', '\{\{count\}\} from outside your network', n\)/);
  // And they are still rendered with the same builder as everything else.
  // Inserted before the explanatory note, which lives at the foot of the group.
  assert.match(panel, /offNet\.forEach\(\(ev\) => inner\.insertBefore\(buildItem\(ev\), note\)\)/);
  // Never filtered out of the list up front.
  assert.doesNotMatch(panel, /\.filter\(\(e\) => inNetwork/);
});

test('it judges the sender, not the event author', () => {
  // A zap receipt is authored by the LNURL service. Partitioning on ev.pubkey would sort
  // by the wrong person entirely, which is the same bug isMutedNotif already carries a
  // comment about.
  assert.match(panel, /partition\(sortingSet, evs, zapSender\)/);
  // And without a network, your follows are matched on the sender too.
  assert.match(panel, /!follows\.has\(zapSender\(ev\)\)/);
});

test('no warm set means the spam check sorts alone, and the bell sorts again when one lands', () => {
  // Building costs a kind:3 per follow, so the bell must never wait on it. No set, or an
  // empty one, sorts nobody by network; the spam check still sets aside what it is sure of
  // (bell-spam-without-network.browser.test.js runs it).
  assert.match(panel, /_wotPubkey === a\.pubkey \? _wotSet : null/);
  assert.match(panel, /const sortingSet = wotSet && wotSet\.size \? wotSet : null;/);
  assert.match(panel, /const spamOnly = notifWotFilter && !sortingSet;/);
  assert.match(panel, /showNotifModal\(a, notifPlace\(\), list\)/, 'the open bell is not sorted again when the set lands');
  // Warmed, not awaited — and deferred past first paint. At four concurrent chunks it
  // crowded the relay pool hard enough that the bell's own profile lookups failed and
  // every name in it fell back to an npub.
  assert.match(panel, /setTimeout\(\(\) => \{ getWotSet\(\)\.catch\(\(\) => \{\}\); (warmNspam\(\); )?\}, \d+\)/,
    'the build must not race first paint');
});

test('a set belongs to one account and expires', () => {
  // It is a social graph. Keeping one per account would put megabytes on disk for
  // accounts you are not looking at, and keeping it forever would be worse.
  // Read back through wot.js, by the panel and the watch tab alike.
  const now = 1_800_000_000_000;
  const good = { pubkey: ME, algo: W.ALGO, keys: ['k'], ts: now - 1000 };
  assert.equal(W.TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(W.isKept(good, ME, now), true);
  assert.equal(W.isKept(good, hex('b'), now), false, 'a cached set must match the active account');
  assert.equal(W.isKept({ ...good, ts: now - W.TTL_MS - 1 }, ME, now), false, 'a set more than a day old was used');
  assert.equal(W.keptEntry({ sets: { [ME]: good } }, ME, now), good);
  assert.equal(W.keptEntry(good, ME, now), good, 'the one-set store from before 1.19.2 is not read');
  assert.equal(W.keptEntry({ sets: { [ME]: good } }, hex('b'), now), null);
  assert.match(panel, /self\.SidecarWot\.isKept\(saved, pubkey\)/, 'the panel does not read its kept set through wot.js');
  assert.match(panel, /function forgetWot\(\)/);
  assert.match(panel, /forgetWot\(\);/, 'dropped when the follow list is');
  // An empty set is the fail-open signal and is not worth persisting, and neither is a
  // partial one: a chunk no relay answered narrows the set, and keeping that for a day left
  // the bell sorting nearly everyone outside a half-read network.
  assert.match(panel, /if \(res\.expanded < res\.follows\) \{[\s\S]*?_wotSet = null;[\s\S]*?return null;/, 'a partial set is neither kept nor sorted by');
  // Each may log first (the debug trace); what matters is that it throws.
  assert.match(panel, /if \(!answered\) (\{[^}\n]*?)?throw new Error\('no relay answered'\);/, 'a chunk no relay answered must count as unread');
  // A relay silent on both asks is left out of the rest of the build rather than failing it
  // (network-relays.browser.test.js runs it).
  assert.match(panel, /for \(const u of silentTwice\) leaveOut\(u, 'silent on both asks'\);/);
});

test('the build fails open', () => {
  const fn = panel.slice(panel.indexOf('async function getWotSet(force)'));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));
  assert.match(body, /catch \((_|err)\) \{[\s\S]*?return \(_wotSet = null\);/, 'any failure means no filter');
});

test('there is a switch, and it is on by default', () => {
  // Default on because it SORTS. If it hid things, the honest default would be off.
  assert.match(panel, /let notifWotFilter = true;/);
  assert.match(panel, /notifWotFilter = wotFilterFor\(settings, state\.activePubkey\);/);
  assert.match(html, /id="wotfilter-toggle"/);
  // Its own section: sorting the bell by who you follow is not a matter of how the panel
  // looks, and someone sent here from the bell must arrive somewhere that names what they
  // came for. It first landed under Appearance, next to Reduce motion, which is why the
  // jump was useless even once the link worked.
  assert.match(html, /data-section="notifications"/);
  const notifSec = html.slice(html.indexOf('data-section="notifications"'));
  assert.match(notifSec.slice(0, notifSec.indexOf('</section>')), /id="wotfilter-toggle"/,
    'the toggle must live in the section the link opens');
  // Titled for the network, since everything in it is about the network; the setting
  // inside names what it sorts.
  const secHead = notifSec.slice(0, notifSec.indexOf('settings-section-body'));
  assert.match(secHead, /data-i18n="Your network">Your network</, 'the section is titled Your network');
  assert.match(notifSec, /<h4 id="wotfilter-scope" data-i18n="Notifications">Notifications<\/h4>/);
  // Two blocks: the choice, and what the network is (its size, its build, Rebuild).
  const sec = notifSec.slice(0, notifSec.indexOf('</section>'));
  const statusAt = sec.indexOf('id="wot-status-block"');
  assert.ok(statusAt > 0, 'the network has a block of its own');
  assert.ok(sec.indexOf('id="wotfilter-toggle"') < statusAt, 'the sort stays in the first block');
  const statusBlock = sec.slice(statusAt);
  assert.match(statusBlock, /<h4 data-i18n="Network status">Network status<\/h4>/);
  for (const id of ['wot-status', 'wot-progress', 'wot-rebuild']) assert.match(statusBlock, new RegExp(`id="${id}"`));
  assert.match(html, /Nothing is hidden\./, 'the copy must say so');
  // Matched loosely on purpose: what this guards is that the toggle is styled at all, not
  // that it keeps a rule to itself. Joining it to a selector list one day is not this
  // test's business, and a strict match would report that as the switch losing its styling.
  assert.match(css, /\.notif-offnet-toggle[^{};]*\{/, 'the collapsed group needs its toggle styled');
});

test('LIVE ARRIVALS ARE SORTED TOO', () => {
  // The gap: a notification landing while the bell was open was prepended straight to the
  // list, so a stranger went to the top and was only sorted the next time you reopened —
  // which is exactly when someone is most likely to be watching.
  assert.match(panel, /_openNotifBell\.addLive\(ev\);/);
  assert.doesNotMatch(panel, /_openNotifBell\.list\.prepend/, 'never prepended blind');
  const fn = panel.slice(panel.indexOf('function addLive(ev)'));
  const body = fn.slice(0, fn.indexOf('\n      }'));
  assert.match(body, /sortArrivals\(\[ev\], offNet\.filter\(\(x\) => x\.pubkey === ev\.pubkey\)\)\.out\.length/, 'same sort, same sender');
  assert.match(body, /offNet\.unshift\(ev\)/, 'out-of-network joins the group');
  assert.match(body, /list\.prepend\(buildItem\(ev\)\)/, 'in-network still goes to the top');
  // Collapsed, the count is the only thing that should move.
  // `> 1` because the note is always in there: one child means no rows yet.
  assert.match(body, /if \(inner && inner\.children\.length > 1\) inner\.prepend/);
});

test('the group cannot end up below the end note', () => {
  // A live arrival can create the group after "you're all caught up" is already on screen.
  const fn = panel.slice(panel.indexOf('function showOffNet()'));
  const body = fn.slice(0, fn.indexOf('\n      }'));
  assert.match(body, /if \(endNote\) scroll\.insertBefore\(offNetBox, endNote\);/);
});

test('THE FILTER SAYS WHAT IT IS DOING', () => {
  // A filter that fails open is silent by design, which makes "it isn't working"
  // unanswerable: you cannot tell a set that decided everyone is in-network from one that
  // never built. Four states, and the two fail-open ones say so plainly.
  assert.match(panel, /let _wotState = 'idle';/);
  assert.match(panel, /function renderWotStatus\(\)/);
  assert.match(html, /id="wot-status"/);
  // The two fail-open states each have a line; building is carried by the bar and its
  // own caption in renderWotStatus.
  const fn = panel.match(/function wotStatusText\(st\) \{[\s\S]*?\n  \}/)[0];
  for (const st of ['empty', 'failed']) {
    assert.match(fn, new RegExp("st === '" + st + "'"), 'no copy for state: ' + st);
  }
  assert.equal((fn.match(/Showing everything/g) || []).length, 2, 'the fail-open states must say what the bell is doing');
  assert.match(panel, /t\('Working out your network…'\)/, 'no copy for state: building');
  // And every transition repaints it, or the row lies.
  assert.ok((panel.match(/renderWotStatus\(\);/g) || []).length >= 5, 'every state change must repaint');
});

test('the group explains itself and offers the way out', () => {
  // The question gets asked HERE, and the switch lived in Settings with nothing pointing
  // at it — so the honest answer to "is there an opt-out" was "yes, and you would never
  // find it". Expanded only: collapsed, the count is doing its job.
  assert.match(panel, /className: 'notif-offnet-note'/);
  assert.match(panel, /t\('Sorted by who you follow, and who they follow\. Nothing is hidden\.'\)/);
  assert.match(panel, /className: 'notif-offnet-settings', textContent: t\('Settings'\)/);
  // Settings is a VIEW, not a tab, and its sections are collapsed by default. The first
  // version called showTab('settings') — which is a local function inside
  // webCommentModal that flips the composer between write and preview, so it threw and
  // the link silently did nothing. Same four steps the auto-lock jump uses.
  const jump = panel.slice(panel.indexOf("toSettings.addEventListener"));
  // Comments stripped: the one in there names showTab precisely to explain why it is
  // wrong, and it tripped the doesNotMatch below on the first run.
  const body = jump.slice(0, jump.indexOf('});')).replace(/\/\/[^\n]*/g, '');
  assert.match(body, /closeModal\(\);/);
  assert.match(body, /hide\(\$\('view-main'\)\);/);
  assert.match(body, /show\(\$\('view-settings'\)\);/);
  assert.match(body, /openSettingsSection\('notifications'\);/, 'or it lands on collapsed headers');
  assert.match(body, /renderSettings\(\);/);
  assert.doesNotMatch(body, /showTab\(/, 'showTab is the composer\'s, not the panel\'s');
  // No jargon in the bell's own strings. Comments are stripped first: the comment there
  // says "web of trust" precisely to explain why the UI does not, and it tripped this
  // check on the first run.
  const bell = panel
    .slice(panel.indexOf('function showOffNet()'), panel.indexOf('function addLive(ev)'))
    .replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(bell, /\bWoT\b|web of trust/i, 'no jargon in what the user reads');
});

test('the panel reports both numbers, and composes with mutes', () => {
  // One number hides the work: "9.3k in your network" could be anything, while
  // "9.3k from 48.9k your follows follow" says what the threshold actually did.
  assert.match(panel, /let _wotSeen = 0;/);
  assert.match(panel, /_wotSeen = res\.seen;/);
  assert.match(panel, /from \{\{seen\}\} your follows follow\.'[\s\S]{0,120}\{ seen: fmtSats\(_wotSeen\) \}/);
  // Persisted alongside the keys, or a cached set would claim numbers it does not have.
  assert.match(panel, /seen: res\.seen, qualified: res\.qualified/);
  assert.match(panel, /_wotSeen = saved\.seen \|\| 0;/);
  // And the mute list is handed in, so the denylist and allowlist compose.
  assert.match(panel, /muted: mutedShort,/);
  assert.match(panel, /mute\.pubkeys\.forEach\(\(pk\) => mutedShort\.add\(self\.SidecarWot\.short\(pk\)\)\)/);
});

test('the seed cap is gone', () => {
  // It capped a real 1,066-follow list at 300 and reported a confident total anyway.
  const wot = fs.readFileSync(path.join(ROOT, 'wot.js'), 'utf8');
  assert.doesNotMatch(wot.replace(/\/\/[^\n]*/g, ''), /MAX_SEEDS/, 'no seed cap should remain');
  assert.match(wot, /const CONCURRENCY = \d+;/, 'chunks run in parallel instead');
});

test('ONE VOTE PER PERSON, NOT PER COPY OF THEIR LIST', () => {
  // The bug that doubled the qualified count. A kind:3 is replaceable and a pool query
  // spans relays, so the same person's list comes back once per relay holding it —
  // counting every copy multiplied each vote by however many relays answered. Measured
  // against a real account: ~17.7k qualified where a correct count gives ~9.3k.
  const a = hex('a'), b = hex('b'), x = hex('e');
  const evs = [
    { pubkey: a, created_at: 100, tags: [['p', x]] },
    { pubkey: a, created_at: 90, tags: [['p', x]] },   // same person, older copy
    { pubkey: a, created_at: 100, tags: [['p', x]] },  // same person, same list, other relay
    { pubkey: b, created_at: 50, tags: [['p', x]] },
  ];
  const out = W.followsFromEvents(evs);
  assert.equal(out.filter((k) => k === x).length, 2, 'two people vouched, not four');
});

test('the newest list wins, and duplicates inside one list count once', () => {
  const a = hex('a'), old = hex('c'), fresh = hex('d');
  const out = W.followsFromEvents([
    { pubkey: a, created_at: 10, tags: [['p', old]] },
    { pubkey: a, created_at: 20, tags: [['p', fresh], ['p', fresh]] },
  ]);
  assert.deepEqual([...out], [fresh], 'unfollowed people do not linger, and following twice is one endorsement');
});

test('junk events cannot cast votes', () => {
  const out = W.followsFromEvents([
    null,
    { pubkey: 'nope', tags: [['p', hex('d')]] },
    { pubkey: hex('a'), tags: [['p', 'garbage'], ['e', hex('d')], ['p', hex('d')]] },
  ]);
  assert.deepEqual([...out], [hex('d')]);
});

test('A CACHED SET CANNOT OUTLIVE THE ALGORITHM THAT BUILT IT', () => {
  // After the vote-counting fix the panel kept serving a day-old set built the wrong way
  // and reported byte-identical numbers, which looked exactly like the fix not working.
  // A cache that cannot say which algorithm filled it is a trap.
  assert.ok(Number.isInteger(W.ALGO) && W.ALGO > 0);
  const now = 1_800_000_000_000;
  const saved = { pubkey: ME, algo: W.ALGO - 1, keys: ['k'], ts: now - 1000 };
  assert.equal(W.isKept(saved, ME, now), false, 'a stale algorithm must miss the cache');
  assert.match(panel, /const WOT_ALGO = self\.SidecarWot && self\.SidecarWot\.ALGO;/);
  assert.match(panel, /algo: WOT_ALGO,/, 'and be stamped on write');
});

test('the set can be rebuilt on demand', () => {
  // A day is right for something this expensive and wrong when you have just changed your
  // follows, fixed your relays, or want to know whether the number is real.
  assert.match(panel, /async function rebuildWot\(\)/);
  const fn = panel.slice(panel.indexOf('async function rebuildWot()'));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  assert.match(body, /forgetWot\(\);/, 'the in-memory copy goes too');
  assert.match(body, /wotWrite\(pubkey, null\)/, 'and the stored one, for this account only');
  assert.match(body, /getWotSet\(true\)/, 'then build it again, past the wait after a failed build');
  assert.match(html, /id="wot-rebuild"/);
});

test('IN FLIGHT IS NOT A CACHE ENTRY', () => {
  // Writing '' into _notifProfiles to mean "asking" made one map answer three questions —
  // cached name, no name, currently asking — and every bug here came from two callers
  // reading it differently. The batch skipped anything has() reported while the page
  // filter passed anything get() reported falsy, so pubkeys mid-flight were handed to the
  // batch and dropped by it, and never fetched at all.
  assert.match(panel, /const _notifProfileInflight = new Set\(\);/);
  assert.match(panel, /const notifProfileNeeded = \(pk\) => !!pk && !_notifProfiles\.get\(pk\) && !_notifProfileInflight\.has\(pk\);/);
  // One predicate, used by every caller, so they cannot disagree again.
  assert.ok((panel.match(/notifProfileNeeded/g) || []).length >= 4, 'every caller must share it');
  assert.doesNotMatch(panel, /_notifProfiles\.set\([^,]+, ''\)/, 'the map holds names and nothing else');
  // A failed lookup leaves no entry, so the next render asks again. The single fetch
  // joins the batch, which writes a name only when there is one and always clears the mark.
  const fn = panel.slice(panel.indexOf('function prefetchNotifProfile(pubkey, relays)'));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));
  assert.match(body, /if \(!notifProfileNeeded\(pubkey\)\) return Promise\.resolve\(\);/);
  assert.match(body, /prefetchNotifProfiles\(\[\.\.\.q\.pubkeys\], relays\)/);
  const batch = panel.slice(panel.indexOf('async function prefetchNotifProfiles('));
  const batchBody = batch.slice(0, batch.indexOf('\n  }\n'));
  assert.match(batchBody, /if \(rec && rec\.name\) _notifProfiles\.set\(pk, rec\.name\);/);
  assert.match(batchBody, /finally \{\s*\n\s*need\.forEach\(\(pk\) => _notifProfileInflight\.delete\(pk\)\);/);
});

test('the build yields to what the user is looking at', () => {
  const wot = fs.readFileSync(path.join(ROOT, 'wot.js'), 'utf8');
  const c = Number(wot.match(/const CONCURRENCY = (\d+);/)[1]);
  assert.ok(c <= 2, 'four at a time starved the bell of its profile lookups: ' + c);
});

test('the build reports progress', () => {
  // On a large follow list this runs for a while, and a line that says "working" for that
  // long is indistinguishable from a hang.
  const wot = fs.readFileSync(path.join(ROOT, 'wot.js'), 'utf8');
  assert.match(wot, /o\.onProgress\(settled, follows\.length\)/, 'per chunk, from the build, read or not');
  assert.match(wot, /try \{ o\.onProgress[\s\S]{0,60}catch/, 'a throwing callback must not kill the build');
  assert.match(panel, /onProgress: \(done, total\) => \{/);
  assert.match(panel, /getElementById\('wot-progress'\)/, 'the panel drives the bar');
  assert.match(html, /id="wot-progress"/, 'and the markup provides it');
  // The count is in the copy too, so the bar is not the only thing carrying it.
  assert.match(panel, /\{\{done\}\} of \{\{total\}\} follows\.', \{ done: fmtSats\(_wotDone\), total: fmtSats\(_wotTotal\) \}/);
  // Shown only while building, and reset with the rest of the state.
  assert.match(panel, /st === 'building' && _wotTotal > 0/);
  assert.match(panel, /_wotDone = 0;\s*\n\s*_wotTotal = 0;/);
});

test('the bell resolves names in ONE query, not one per row', () => {
  // The bell opens with ~25 rows and fired a subscription per sender, all at once, across
  // every relay. Enough concurrent REQs that a good proportion fail — and the failures
  // were cached as "no name", so every row showed an npub. Relays take multiple authors in
  // one filter, which is how resolveMentions has always done the @-mention list.
  assert.match(panel, /async function prefetchNotifProfiles\(pubkeys, relays\)/);
  assert.match(panel, /prefetchNotifProfiles\(uncached, relays\)/, 'the page uses the batched one');
  assert.doesNotMatch(panel, /uncached\.map\(\(pk\) => prefetchNotifProfile\(/, 'never one per row');
  const fn = panel.slice(panel.indexOf('async function prefetchNotifProfiles'));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));
  // Through profilesFor: one filter for many authors, asked of purplepag.es as well as
  // the configured relays, newest kind:0 per author.
  assert.match(body, /await profilesFor\(need\)/, 'the bell asks through profilesFor');
  const pf = panel.slice(panel.indexOf('async function profilesFor('));
  const pfBody = pf.slice(0, pf.indexOf('\n  }\n'));
  assert.match(pfBody, /authors: need\.slice\(i, i \+ 100\)/, 'one filter, many authors');
  assert.match(pfBody, /'wss:\/\/purplepag\.es'/);
  assert.match(pfBody, /ev\.created_at > cur\.created_at/);
  // And the same fail-open caching rule: a name only when there is one, marks cleared.
  assert.match(body, /if \(rec && rec\.name\) _notifProfiles\.set\(pk, rec\.name\);/);
  assert.match(body, /finally \{\s*\n\s*need\.forEach\(\(pk\) => _notifProfileInflight\.delete\(pk\)\);/);
});
