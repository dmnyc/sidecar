# Podcasts: plan

Status: a plan. Nothing here is built yet. The decisions below were agreed with the
maintainer. The open questions at the end are still open. Code references were
checked against `main` at 1.20.5 (#836), and the NIP texts were read from
`nostr-protocol/nips` on 18 December 2026.

## Why

Sidecar's wallet already pays the Podcasting 2.0 boosts that web players ask for.
A boost is one keysend for each recipient in the show's value split, with the
boostagram in TLV record 7629169. If podcasts play in Sidecar's own player,
Sidecar can boost and stream sats itself.

Streaming sats means paying a show a few sats for every minute listened. Few apps
offer it, so it ships in the first release, even though that makes the release
take longer.

## Background: Fountain's GitHub

The [fountain-fm](https://github.com/fountain-fm) organization does not publish
the Fountain app. It has four forks of Flutter plugins and one original repository,
[`fountain-skills`](https://github.com/fountain-fm/fountain-skills) (MIT). That
repository is an AI-agent plugin that helps podcasters cut episodes into social
clips. Its API (`api.fountain.fm/v1`) needs a Fountain sign-in or a `fountain_` API
key, so it cannot be a keyless source for Sidecar users.

One lesson carries over. Its `build-time-map.py` and `verify-content-alignment.py`
exist because shows insert ads into the audio differently on each download, so the
same second can hold different words each time. A saved position, chapter times and
time-based payment splits can therefore land a few minutes off on those feeds.
Nothing can fix that, so the player must not promise exact timing.

## What Sidecar already has

- **The player dock** (`streams.js`): one media element above the panel. Playback
  continues while you move around Sidecar, lock it or approve a signature. Closing
  the panel document stops playback (`docs/streaming/README.md`). hls.js loads on
  the first HLS play.
- **Keysend** (`background.js`, `payKeysendLocked`): builds its own preimage,
  encodes the TLV records as hex for NIP-47, confirms the payment, books the
  routing fee against the budget, and reserves the budget before spending, so a
  multi-recipient split cannot overrun it.
  - `boostagramFrom` reads the blip-0010 `action`.
  - Stream ticks (`action: 'stream'`) already stay out of the payment captions.
- **Wallet capability:** Sidecar offers keysend only when the wallet advertises
  `pay_keysend`.
- **Spending limits** (`wallet-budgets.js`): per account and per site, refilling
  daily.
- **Popup windows:** approvals open with `chrome.windows.create({ type: 'popup' })`.
- **NIP-78 records:**
  - Stream bookmarks are saved and restored explicitly
    (`d=sidecar:stream-bookmarks`, merged by `mergeBookmarks` in `stream-core.js`).
  - The unified settings sync (`settings-sync.js`, `d=sidecar:settings`) is
    capped at 65,536 bytes. It syncs allowlisted preferences only, and by design
    it never syncs WebLN budgets.
- **NIP-38 status:** Sidecar writes only the `general` status. The comment above
  `STATUS_KIND` in `sidepanel.js` says it skips `music` because "a signer has no
  media player to read". With a podcast player, it has one.

## Gaps

- **Audio files take the HLS path.** The `isHls` test in `streams.js` treats any
  URL that does not end in `.mp4`, `.webm` or `.ogv` as HLS. An `.mp3` or `.m4a`
  enclosure is handed to hls.js as a playlist instead of being set as the
  element's `src`.
- **The panel cannot send a keysend payment.** The panel pays invoices with its
  own NWC client (`client.payInvoice`). Keysend exists only in `payKeysendLocked`,
  which assumes a website is asking: it checks `isInvoicesDisabled(host)` and
  reserves from that site's budget.
- **Closing the panel stops playback.** That is fine for a livestream, but bad for
  an hour-long episode.
- **The wallet cannot pay while Sidecar is locked.** `getSwNwc` calls `KS.getNwc`,
  which requires the keystore to be unlocked. Playback continues while locked;
  payments cannot.

## Decisions

1. **Playback.** Playback continues while Sidecar is locked, as it does today.
   Closing the panel stops it, unless the user pops the player out into its own
   window first. Sidecar saves each episode's place, so the user can resume after
   closing.
2. **Finding shows.**
   - Users paste a feed address, or import an OPML file. Sidecar can also export
     OPML.
   - Apple's podcast search is an opt-in, disclosed in `PRIVACY.md`.
   - Podcast Index is explored with the maintainer's own key, within its terms
     (see below).
   - There is no Google equivalent. Google Podcasts shut down in 2024.
3. **Checking for new episodes** happens only while the panel is open, plus a
   manual refresh. Nothing polls in the background.
4. **Streaming sats ships in the first release.**

## Phases

Phases 1–4 are proposed as the first release.

### 1. Groundwork

- **Audio routing.** Choose the player path from the enclosure's declared MIME
  type, falling back to the file extension. Audio files are set as `src`
  directly. Add a test that runs the routing code and fails on today's code.
- **Audio layout.** Show the show or episode artwork instead of a black frame.
  Add skip back, skip forward and a speed control.
- **One shared keysend function.** Both the web-page path and the panel call it,
  so the preimage, confirmation, fee and budget handling exist in one place, not
  two.
- **Saving the place.** Save the position every few seconds, on pause and when the
  document closes (`pagehide`). Resume a few seconds back.

### 2. Feeds and playback

- **Adding shows.** Add a show by its feed address, and import and export OPML.
- **A feed reader**, `podcast-core.js`, kept free of UI code like `stream-core.js`,
  so tests can run it directly.
  - It reads:
    - the enclosure and its type;
    - `podcast:alternateEnclosure` (HLS goes to the bundled hls.js);
    - `podcast:guid` and `itunes:image`;
    - `podcast:chapters`, `podcast:transcript` and `podcast:person`;
    - `podcast:value`;
    - `podcast:valueTimeSplit`, parsed now and used later.
  - Parsing uses `DOMParser`, so it runs in the panel or the pop-out window, not
    in the service worker, which has no DOM. No new library is needed.
- **Hostile feeds.** A feed is input written by someone else:
  - cap the size, the number of items and the fetch time;
  - show descriptions as text, never as HTML;
  - put `dir="auto"` on show and episode text, which is user-written content.
- **Fetching.** Feeds come straight from their own hosts (the extension already has
  `https://*/*`), never through Podcast Index.
- **A Podcasts tab** in the radio-tower directory, playing in the same dock, so
  lock, approvals and layout behave as they already do.
- **Settings and privacy.** An **Enable podcasts** switch in Settings, and a
  `PRIVACY.md` section. Feed and audio hosts see the user's address, and many
  enclosures pass through tracking redirects.
- **The panel's rules apply.** All text goes through `t()` and `tn()`. Numbers,
  dates and durations go through `I18N`. Rows follow the narrow-panel rules in
  `CLAUDE.md`.

### 3. Boosts and streaming sats

**Boosts**

- Split the amount over the feed's `podcast:value` recipients.
  - Each `split` is a number of shares.
  - A `fee="true"` recipient's percentage, calculated from its shares, is taken off
    the top of the whole amount.
  - A lone recipient gets everything, whatever its `split`.
- Pay `type="node"` recipients by keysend. A `type="lnaddress"` recipient is
  resolved through `https://<domain>/.well-known/keysend/<username>`, and the
  result is cached.
- Send each recipient's `customKey`/`customValue`, and a blip-0010 boostagram with
  `app_name: "Sidecar"`.
- One approval covers the whole split. The confirm screen lists the recipients,
  because the feed chooses where the money goes.

**Streaming sats**

- **Limits.** A sats-per-minute rate for each show, under a daily cap across all
  shows. The feed's `suggested` amount, a suggestion for each one-minute payment,
  can prefill the rate. Rates and caps stay on the device and never sync: like
  WebLN budgets, they are spend authorizations.
- **A budget key for the panel.** `wallet-budgets.js` is keyed by site host, so
  payments the panel makes need a key that cannot collide with a hostname.
- **What counts as a minute.** The value spec calculates payments once per minute
  of the episode's runtime, so playback speed is not a factor: at 2× speed, one
  real minute pays for two. Count only minutes actually played, not time spent
  paused, buffering or skipped over.
- **Small payments added up.** Accumulate each recipient's share in millisats, and
  send it in batches once it passes a threshold, which the spec allows. A comment
  in `payKeysendLocked` records a 1-sat routing fee on a 1-sat payment.
- **While locked**, the wallet cannot pay (see Gaps). Recommended: pause streaming
  and show that it is paused. This is an open question.
- **Visibility.** An always-visible indicator while sats flow, beside the existing
  auto-sign and mining bars. One summary row in history per listening session;
  individual ticks already stay out of the captions.
- **Failures.** If the wallet refuses or times out, stop streaming and say so. Do
  not retry in a loop. The existing rule refunds a budget only on an explicit
  wallet denial.
- **Time-based splits** (`podcast:valueTimeSplit`, for example paying a featured
  musician during their song) need remote feeds looked up by GUID, so they wait on
  the Podcast Index decision. Until then, pay the show's own split, and check that
  fallback against the spec.
- **Wallets.** Offered only when the wallet advertises `pay_keysend`.
- **Tests.** Run the accumulator and the split arithmetic with a fake clock.

### 4. Pop-out player

- A popup window running a player page, opened the way approvals are.
  `windows.create` also exists in Firefox, but this is untested there.
- The panel hands over the episode and position, then shows "Playing in pop-out".
- Only one window plays at a time. This coordination is new work:
  `docs/streaming/README.md` says none exists.
- Streaming sats run in whichever window is playing.

### 5. Search

- Apple search as an opt-in, disclosed in `PRIVACY.md`.
- Podcast Index, by one of the routes its terms allow (next section).

### 6. Nostr extras

- An optional NIP-38 `music` status while playing. NIP-38 says its expiry should
  be when the track will stop.
- Episode comments as NIP-22 kind 1111 events, scoped with NIP-73 IDs
  (`podcast:item:guid:<guid>`, `podcast:guid:<guid>`).
- NIP-F4 shows as a second source alongside RSS. Their episodes are kind 54
  events with `audio` tags, and they carry no value split, so paying them would
  mean zaps, not keysend.

## Podcast Index: terms we work under

These are the [Podcast Index Terms of Service](https://api.podcastindex.org/tos_accept),
version 2.0, effective 4 October 2026. Podcast Index does not announce changes, so
re-read the terms before any change that touches its API, and update the version
here.

**The rules:**

- **No proxying (§3).** No public-facing service that "simply proxies, re-serves,
  or routes requests" to the API, whether a public API, an MCP server or any
  similar layer.
- **No scraping (§3).** No walking IDs or paging through all results. The API is
  for "targeted, on-demand lookups in response to user activity". Bulk data comes
  from the public data dumps.
- **Credentials stay confidential (§4).** Never share them publicly, and never
  embed them "in client-side code or open-source repositories". Sidecar is both.
- **Registration (§4).** Use an address on a domain you control: free email
  providers are refused.
- **User-Agent (§4).** Every request must identify the application honestly, such
  as `Sidecar/1.20.5`. A generic library string or a browser string gets the
  traffic rate-limited or blocked, and impersonating a browser is prohibited.
- **Rate limits (§5)** are unpublished. Cache results.
- **The dumps are free to use (§2).** Download, store and redistribute them, and
  run your own index or API from them.

**What this means for Sidecar:**

- **The maintainer's key is for development only.** Keep it in a local, untracked
  file and never commit it. Add an ignore rule when the dev tooling that reads it
  lands.
- **The key never ships in the extension, and Sidecar never runs a pass-through
  server.** Shipping options that stay within the terms:
  1. **A static search file** built from the weekly dump, hosted as plain files and
     searched inside Sidecar. Nothing a user types leaves the browser. Its size
     needs measuring. One way to bound it: only shows with a value split, which
     are the only shows streaming sats can pay. The music feeds that time-based
     splits point to are among them.
  2. **A search service of the maintainer's own**, built from the dumps. That
     means a server to run.
  3. **Users' own keys.** The key lives in the user's storage, not in the code.
     This suits power users only, because registration refuses free email
     addresses.
- **The User-Agent has to be set with a browser rule.** In Chromium, `fetch`
  silently drops a custom `User-Agent` header (see Verification). A
  `declarativeNetRequest` session rule can set it. The rule must be scoped with
  `initiatorDomains: [chrome.runtime.id]`, so web pages' requests to Podcast Index
  never carry Sidecar's name. This needs a manifest permission:
  `declarativeNetRequestWithHostAccess` is expected to add no install warning,
  because Sidecar already has `https://*/*`, but that is unconfirmed.
- **Lookups happen only when a user acts.** Results are cached, and checks for new
  episodes go to the feed hosts, never to Podcast Index.

## Apple search

Apple's archived documentation limits the Search API to about 20 calls per minute
([Apple](https://performance-partners.apple.com/resources/documentation/itunes-store-web-service-search-api/)).
A search with `media=podcast` returns a `feedUrl`. The current terms of use were
not found, so read them before shipping. Search is an opt-in, and `PRIVACY.md` says
that queries go to Apple.

## Lists, sync and other apps

**Importing from other apps.** OPML carries subscriptions only (show names and
feed addresses). No shared format carries queues, played status or positions, and
each app's backup format is private and changes, so Sidecar does not import those.
Known OPML sources:

- **Overcast:** since September 2024, from the website: Account → Export Your Data
  → OPML ([Metacast](https://metacast.app/blog/podcasting/opml-import-export)).
- **Pocket Casts:** imports OPML
  ([help](https://support.pocketcasts.com/article/opml-import/)), and exports
  according to Metacast.
- **AntennaPod:** exports OPML. Not yet checked against its documentation.
- **Apple Podcasts:** has no built-in export. Third-party tools read the Mac app's
  database ([example](https://root.packagist.org/packages/kasparsd/podcasts-tools)).
- **Google Podcasts:** exported subscriptions before it shut down in 2024
  ([9to5Google](https://9to5google.com/2024/03/06/how-to-export-subscriptions-google-podcasts/)).
- **Spotify and Fountain:** not confirmed either way.

**Nostr records.**

- **Subscriptions: recommended in kind 10054 (open question).** NIP-51 now
  defines kind 10054, "Favorite podcasts", with `url` tags for RSS feeds and `p`
  tags for NIP-F4 shows. NIP-51 lets list entries be private, as NIP-44-encrypted
  `.content`.
  - Using it lets lists move between Nostr podcast apps, which also answers
    "import from other apps" for those apps.
  - This changes the earlier answer, which was to keep lists in NIP-78.
- **Queue and progress** have no standard, so they go in NIP-78 records
  (`d=sidecar:podcast-queue`, `d=sidecar:podcast-progress`).
  - They are separate records because progress changes constantly while the queue
    rarely does, and each record is last-write-wins.
  - Merge them the way `mergeBookmarks` does.
  - Keep each record under the 65,536 bytes that settings sync caps at. NIP-44
    now allows longer plaintexts, and the bundled nostr-tools 2.23.11 supports
    them, but other clients may not, and relays limit event size.
- **Preferences** (Enable podcasts, the search opt-in) join the unified settings
  sync allowlist in `settings-sync.js`.
- **Streaming rates and caps never sync.**
- **Publishing needs the key unlocked,** so progress syncs on unlock.
- **Draft kinds.** NIP-F4 is `draft` `optional`. Its Authored Podcasts kind is
  10164 in the NIP-F4 heading and in nostr-tools 2.23.11, but 10064 in the
  NIP-F4 example and in NIP-51. Sidecar does not depend on that kind.

## Risks to design for

- **Dynamic ad insertion** shifts timing (see Background).
- **The feed chooses where payments go.** A feed can change its value split
  between fetches, so the boost sheet shows the recipients.
- **Feeds and enclosures are hostile input:** size limits, text-only rendering, and
  no markup from a feed reaching `innerHTML`.
- **Privacy:** feed hosts, audio hosts and tracking redirects see the user's
  address. Apple and Podcast Index see whatever is sent to them.
- **Locked wallet:** streaming cannot pay while Sidecar is locked.

## Open questions

1. **Streaming sats while locked:** pause (recommended), or keep a running tab and
   pay on unlock?
2. **Podcast Index:** a static search file, the maintainer's own search service, or
   users' own keys?
3. **The `declarativeNetRequestWithHostAccess` permission:** is it acceptable, as
   the only way found for Chrome to send an identifying `User-Agent`?
4. **Subscriptions:** kind 10054 (recommended), or a Sidecar-only NIP-78 record?
5. **Scope:** are phases 1–4 the first release?

## Verification so far

- **The User-Agent test** ran in Chromium 158.0.8127.88, headless under
  Playwright, with a test MV3 extension whose page was open in a tab:
  - `fetch` with `User-Agent: Sidecar/1.20.5` arrived with the browser's own
    User-Agent, from the extension page and from a web page alike. A custom
    `X-Probe` header on the same request arrived intact.
  - A `declarativeNetRequest` session rule with `initiatorDomains:
    [chrome.runtime.id]` set `Sidecar/1.20.5` on the extension page's request and
    left the web page's request unchanged.
  - Not tested: the side-panel document, Firefox, and real Podcast Index requests.
- **Code references** were checked against `main` at 1.20.5 (#836).
- **NIP-F4, NIP-51, NIP-73, NIP-22, NIP-38 and NIP-44** were read from
  `nostr-protocol/nips` on 18 December 2026.
- **The value-split rules** (shares, fees, the one-minute interval, playback
  speed, `lnaddress` recipients and `valueTimeSplit`) come from
  `Podcastindex-org/podcast-namespace` at d4036dc (10 October 2026):
  `docs/examples/value/value.md`, `docs/tags/value.md`,
  `docs/tags/value-recipient.md` and `docs/tags/value-time-split.md`.
- **The boostagram fields** (`action`, `app_name`) come from blip-0010 in
  `lightning/blips`.
