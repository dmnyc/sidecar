# Podcasts: plan

Status: a plan. Nothing here is built yet. The decisions below were agreed with the
maintainer. The open questions at the end are still open.

Last checked on 21 December 2026 against:

- Sidecar `main` at 70a98d7 (#863): release 1.21.0, plus the work merged since;
- `fountain-fm/fountain-skills` 1.38.0, and Fountain's API docs and terms of use on
  `fountain.fm`;
- `nostr-protocol/nips` at 6de9d24;
- `Podcastindex-org/podcast-namespace` at d4036dc.

## Why

Sidecar's wallet already pays the Podcasting 2.0 boosts that web players ask for.
A boost is one keysend for each recipient in the show's value split, with the
boostagram in TLV record 7629169. If podcasts play in Sidecar's own player,
Sidecar can boost and stream sats itself.

Streaming sats means paying a show a few sats for every minute listened. Few apps
offer it, so it ships in the first release, even though that makes the release
take longer.

1.21.0 makes this smaller than it was. The player now has an audio side (Music and
Radio), timestamped comments, an encrypted favorites backup and a NIP-38 "now
playing" status. Podcasts add feeds, a speed control, saved places and keysend
payments on top of those.

## Background: Fountain

The [fountain-fm](https://github.com/fountain-fm) organization does not publish
the Fountain app. On 21 December 2026 it had five public repositories, the same
five as in October:

- four forks of general-purpose Flutter plugins (passkeys, a downloader, keychain
  storage and share intents);
- one original repository, [`fountain-skills`](https://github.com/fountain-fm/fountain-skills)
  (MIT, now 1.38.0, published by Fountain Labs Ltd).

`fountain-skills` is an AI-agent plugin for podcasters. Since 1.32.0 (#122) it only
sets up Fountain's own clip service. Fountain renders the clips on its servers, and
the plugin's local clip producer was removed.

- **Access:** the plugin reaches the Fountain API only through Fountain's MCP
  server, with a Fountain sign-in (OAuth). The API-key route the skills described in
  1.29.0 is gone from them.
- **Tools:** every tool it names is for creators: projects, show connection, clip
  search, and social posts and channels. It can also publish and edit episodes in
  feeds that Fountain hosts.
- **No player code.** Nothing in the skills, and nothing else in the organization,
  helps Sidecar play podcasts or pay shows.

**Fountain's API** ([docs](https://fountain.fm/docs.md), served from
`https://api.fountain.fm/v1`) is a different matter. Beside the creator endpoints,
it has listener-side ones:

- **Search Content** (`POST /search/content`): shows, episodes, albums and tracks
  by title.
- **Load Content** and **Load Content Children** (`GET /content/{id}`,
  `.../children`): a show and its episodes, each with a playable `audio` (and
  sometimes `video`) URL, artwork, duration and a `payable` flag.
- **Load Transcript** and **Search Transcripts.**
- **Lookup Podcast GUIDs** (`POST /search/lookup`): content by
  `podcast:guid:{guid}` or `podcast:item:guid:{guid}`, the same forms as NIP-73.
  This is the lookup that time-based splits need.

What it does not give, and what limits its use:

- **No value split.** A content result carries `payable`, not the split, so paying
  a show still needs its RSS feed's `podcast:value`.
- **Access.** Requests carry a Fountain API key as a Bearer token, or go through
  Fountain sign-in (OAuth) or the MCP server. Fountain's
  [terms of use](https://fountain.fm/terms-of-use) (last updated 4 November 2026,
  §11) allow apps in by any of the three and say to keep API keys secret. So, as
  with Podcast Index, a key cannot ship inside Sidecar.
- **Two endpoints answer without a key (tested 21 December 2026).** The docs'
  examples call Load Content and Lookup Podcast GUIDs with no key, and both
  answered that way. Search Content, Load Content Children and Load Transcript
  refused with `403 missing credentials`. See Verification for the requests.
  - A feed lookup returned the show with fields the documented model does not
    list: `info.rss` (the feed address) and a `value` copy of its split.
  - An episode load returned `info.rss`, the audio URL, the duration, and the
    feed's own chapters and transcript links.
  - The `value` copy has no `customKey`/`customValue`, which keysend recipients
    may need. Being a copy, it may also lag the feed. Payments must keep reading
    the feed itself.
  - `_id` came back bare (`QRT0l2EfrKXNGDlRrmjL`), not in the documented
    `show:id:…` form, though `GET /content/show:id:…` accepted the typed form.
  - No rate-limit headers came back. The API sends
    `access-control-allow-origin: *`.
  - Fountain's terms speak of apps acting on a user's account, not of keyless
    lookups, and the fields Sidecar would need are undocumented. Both are
    questions to put to Fountain before relying on them. Fountain would see each
    lookup, which says what the user is listening to.

One lesson carries over from the removed clip producer. At 1.29.0 (17e4e14), its
`skills/fountain-clip-producer/modules/media/scripts/` held `build-time-map.py` and
`verify-content-alignment.py`. They exist because shows insert ads into the audio
differently on each download, so the same second can hold different words each
time. A saved position, chapter times and time-based payment splits can therefore
land a few minutes off on those feeds. Nothing can fix that, so the player must not
promise exact timing.

## What Sidecar already has

**The player** (`streams.js`)

- One dock above the panel, with a video element and, since 1.21.0, an audio
  element (`stream-audio`) for Music and Radio.
- Playback continues while you move around Sidecar, lock it or approve a signature.
  Closing the panel document stops it.
- hls.js loads on the first HLS play. **Enable live video** in Settings turns off
  Live, Music and Radio together.
- The audio side has a queue, a seek bar, a volume saved on the device
  (`sidecar_audio_volume`) and Media Session handlers: play, pause, previous, next,
  and seek (except for radio). It has no speed control and no saved position.
- **Music** (`music-core.js`) reads Nostr music tracks (kind 36787) and releases
  (kind 34139), mostly from Wavlake.
- **Radio** (`radio-core.js`) reads the Radio Browser directory and pasted `.pls` /
  `.m3u` links. It plays HLS through hls.js and shows the song on air from ID3 tags
  or the station's Icecast status page.

**Safe fetching** (`radio-core.js`), which a feed reader should reuse:

- https only, though a pasted or imported `http://` stream tries HTTPS first;
- private and local network addresses refused (`SidecarPrivateHost`);
- a playlist size cap (`MAX_PLAYLIST_BYTES`, 256 KiB);
- requests with no cookies, no referrer and no cache.

**Favorites.** Tracks and stations stay on the device unless the user chooses
**Save to account**. That publishes one NIP-78 record, `d=sidecar:audio-favorites`
(`music-core.js`):

- the plaintext is `{ version: 1, songs, stations }`, capped at 60,000 bytes;
- the decoder rejects any version but 1;
- the encoder writes only `songs` and `stations`.

**Track comments** (`stream-chat.js`) are NIP-22 kind 1111 events.

- The root is scoped by `A`/`K`/`P` tags, the parent by `a`/`k`/`p`.
- A `timestamp` tag (whole seconds, up to 86,400) ties each comment to the moment
  it was written. Zaps on a track carry one too.

**Share what I'm playing** (1.21.0) is an opt-in setting.

- It publishes what Music or Radio is playing as the NIP-38 `music` status
  (`musicStatusFields` in `streams.js`).
- A track's status expires 30 seconds after the track would end. A station's
  expires after 15 minutes and is renewed while it plays.
- Stopping, or pausing for a minute, publishes the clear.

**Watch in a tab** (#847, merged after 1.21.0) moves the video to a tab
(`watch.html`), with fullscreen and picture-in-picture.

- The panel hands over through `storage.session` and stops its own player.
- A `BroadcastChannel` makes sure only one tab plays.
- A replay or a file keeps its place.
- It refuses Music and Radio: `watchInTab` returns early in either mode.
- `watch.js` says plainly: "Nothing here pays."

**Keysend** (`background.js`, `payKeysendLocked`):

- builds its own preimage and encodes the TLV records as hex for NIP-47;
- confirms the payment and books the routing fee against the budget;
- reserves the budget before spending, so a multi-recipient split cannot overrun it;
- `boostagramFrom` reads the blip-0010 `action`, and stream ticks
  (`action: 'stream'`) already stay out of the payment captions;
- keysend is offered only when the wallet advertises `pay_keysend`.

None of this changed in 1.21.0.

**Spending limits** (`wallet-budgets.js`) are per account and per site, and refill
daily.

**Settings sync** (`settings-sync.js`, `d=sidecar:settings`) shipped in 1.21.0.

- Each setting keeps its newest edit across browsers (#839), and the record is
  capped at 65,536 bytes.
- It syncs allowlisted preferences only, `liveVideoEnabled` among them.
- By design it never syncs budgets, Auto Zaps or wallet connections.

## Gaps

- **The panel cannot send a keysend payment.** The panel pays invoices with its
  own NWC client (`client.payInvoice`). Keysend exists only in `payKeysendLocked`,
  which assumes a website is asking: it checks `isInvoicesDisabled(host)` and
  reserves from that site's budget.
- **The audio player has no speed control and no saved position.**
- **Closing the panel stops playback,** and Watch in a tab does not take audio yet.
- **The wallet cannot pay while Sidecar is locked.** `getSwNwc` calls `KS.getNwc`,
  which requires the keystore to be unlocked. Playback continues while locked;
  payments cannot.
- **A small, separate bug:** an audio file pasted into the Live address box still
  goes to hls.js. The `isHls` test in `play()` treats anything that is not
  `.mp4`, `.webm` or `.ogv` as HLS. Podcasts avoid it by playing through the audio
  element, as Music and Radio do.

## Decisions

1. **Playback.** Playback continues while Sidecar is locked, as Music and Radio do
   today. Closing the panel stops it, unless the user moves the player to a tab
   first. Sidecar saves each episode's place, so the user can resume after closing.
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

- **Play through the audio element** Music and Radio use, with the same seek bar,
  volume and Media Session handlers. Add a speed control (`playbackRate`) and skip
  back and forward.
- **Saving the place.** Save the position every few seconds, on pause and when the
  document closes (`pagehide`). Resume a few seconds back.
- **One shared keysend function.** Both the web-page path and the panel call it,
  so the preimage, confirmation, fee and budget handling exist in one place, not
  two.
- **Fix the Live address box** separately (see Gaps), with a test that runs the
  routing code and fails on today's code.

### 2. Feeds and playback

- **A Podcasts tab** in the stream list beside Music and Radio, with the same
  search and filter button (#856) and the same Favorites view.
- **Adding shows.** Add a show by its feed address, and import and export OPML.
- **A feed reader**, `podcast-core.js`, kept free of UI code like `music-core.js`
  and `radio-core.js`, so tests can run it directly.
  - It reads:
    - the enclosure and its type;
    - `podcast:alternateEnclosure` (HLS goes to the bundled hls.js);
    - `podcast:guid` and `itunes:image`;
    - `podcast:chapters`, `podcast:transcript` and `podcast:person`;
    - `podcast:value`;
    - `podcast:valueTimeSplit`, parsed now and used later.
  - Parsing uses a small XML reader of its own, not `DOMParser`. Chrome's
    `DOMParser` rejects a whole feed over one `&nbsp;`, one bare `&` or an
    undeclared `podcast:` prefix, all common in real feeds (checked in Chromium
    158: zero items for each). The reader tolerates those and unclosed tags, never
    expands DOCTYPE entities, and runs in Node, so the tests run it directly. No
    new library is needed.
- **Fetching** reuses Radio's safe-fetch rules (see What Sidecar already has).
  Feeds come straight from their own hosts (the extension already has
  `https://*/*`), never through Podcast Index.
- **Hostile feeds.** A feed is input written by someone else:
  - cap the size, the number of items and the fetch time;
  - show descriptions as text, never as HTML;
  - put `dir="auto"` on show and episode text, which is user-written content.
- **Privacy.** A `PRIVACY.md` section in the shape of the Music and Radio one. Feed
  and audio hosts see the user's address, and many enclosures pass through tracking
  redirects.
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
  can prefill the rate. Rates and caps stay on the device and never sync: like the
  budgets settings sync leaves out, they are spend authorizations.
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
  musician during their song) need remote feeds looked up by GUID.
  - Fountain's Lookup Podcast GUIDs does this without a key and returns the remote
    feed's address (see Background). Sidecar then reads that feed's own
    `podcast:value`, never Fountain's copy.
  - That rests on an undocumented field and on Fountain's agreement, so it is an
    open question. Podcast Index is the alternative.
  - Lookups happen during playback, so `PRIVACY.md` says that Fountain sees which
    remote items are looked up.
  - Until it is settled, pay the show's own split, and check that fallback against
    the spec.
- **Wallets.** Offered only when the wallet advertises `pay_keysend`.
- **Tests.** Run the accumulator and the split arithmetic with a fake clock.

### 4. Podcasts in a tab

This builds on Watch in a tab instead of a new popup window.

- **Extend the hand-over to the audio element.** It refuses Music and Radio today,
  so doing it for podcasts brings them along: one hand-over path for all audio.
- **Carry the episode and its place** through `storage.session`, as a replay does.
  The same `BroadcastChannel` keeps one player.
- **Payments in the tab.** Streaming sats must keep running in the tab, but
  `watch.js` is built on "Nothing here pays". The tab either pays, through the same
  shared keysend function, or hands streaming back to a panel that is still open.
  This is an open question.

### 5. Search

- Apple search as an opt-in, disclosed in `PRIVACY.md`.
- Podcast Index, by one of the routes its terms allow (next section).
- Fountain's Search Content needs credentials (tested), so it is possible only
  through Fountain sign-in, for users who have an account. Opt-in and disclosed
  like Apple's.

### 6. Nostr extras

- **Share what I'm playing for podcasts.** Add episodes to `musicStatusFields`, as
  "episode – show", with the same expiry rule as a track. The setting's text and
  the `PRIVACY.md` section say Music and Radio today, so both change.
- **Episode comments.** Reuse the track comments in `stream-chat.js`, keeping the
  `timestamp` tag. The root scope becomes an external ID (`I`/`K` with the NIP-73
  `podcast:item:guid:<guid>`) instead of an `A` address.
- **NIP-F4 shows** as a second source alongside RSS. Their episodes are kind 54
  events with `audio` tags, and they carry no value split, so paying them would
  mean zaps, as Music does, not keysend.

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
  as `Sidecar/1.21.0`. A generic library string or a browser string gets the
  traffic rate-limited or blocked, and impersonating a browser is prohibited.
- **Rate limits (§5)** are unpublished. Cache results.
- **The dumps are free to use (§2).** Download, store and redistribute them, and
  run your own index or API from them.

**What this means for Sidecar:**

- **The maintainer's key is for development only.** Keep it in a local, untracked
  file and never commit it. Add an ignore rule when the dev tooling that reads it
  lands.
- **Don't copy the GIF search pattern.** `composer-core.js` ships the
  `gifs.nostr.build` key inside the extension, by that service's own arrangement.
  Podcast Index §4 forbids doing the same with its key.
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
- **The User-Agent has to be set with a browser rule.**
  - In Chromium, `fetch` silently drops a custom `User-Agent` header (see
    Verification). That is what the comment in `composer-core.js` means by "an
    extension cannot set its own User-Agent".
  - A `declarativeNetRequest` session rule can set it, scoped with
    `initiatorDomains: [chrome.runtime.id]` so web pages' requests to Podcast Index
    never carry Sidecar's name.
  - This needs a manifest permission. `declarativeNetRequestWithHostAccess` is
    expected to add no install warning, because Sidecar already has `https://*/*`,
    but that is unconfirmed.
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

- **Subscriptions: recommended in kind 10054 (open question).** NIP-51 defines kind
  10054, "Favorite podcasts", with `url` tags for RSS feeds and `p` tags for
  NIP-F4 shows. NIP-51 lets list entries be private, as NIP-44-encrypted
  `.content`. Using it lets lists move between Nostr podcast apps.
- **Why not add shows to `sidecar:audio-favorites`.** It would match Music and
  Radio's Save to account, but the format traps it:
  - a version 2 would make every older Sidecar's restore fail, because the decoder
    rejects any version but 1;
  - a `shows` field kept at version 1 would be erased the next time an older Sidecar
    saves, because the encoder writes only `songs` and `stations`.
- **Queue and progress** have no standard, so they go in NIP-78 records
  (`d=sidecar:podcast-queue`, `d=sidecar:podcast-progress`).
  - They are separate records because progress changes constantly while the queue
    rarely does, and each record is last-write-wins.
  - Merge them the way `mergeFavoriteTracks` and `mergeBookmarks` do.
  - Keep each record under 60,000 bytes of plaintext, the cap the favorites
    backup uses. NIP-44 now allows longer plaintexts, and the bundled nostr-tools
    2.23.11 supports them, but other clients may not, and relays limit event size.
- **Preferences** (the search opt-in, and a podcasts switch if there is one) join
  the settings sync allowlist in `settings-sync.js`.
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
  address. Apple, Podcast Index and Fountain see whatever is sent to them.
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
6. **The on/off switch:** do Podcasts join **Enable live video**, which already
   covers Music and Radio (recommended), or get their own switch?
7. **Paying from a tab:** may the tab send streaming payments, which changes Watch
   in a tab's "Nothing here pays", or does moving to a tab pause streaming?
8. **Fountain's keyless lookup for time-based splits:** use it, after asking
   Fountain whether keyless app use is welcome and whether `info.rss` will stay?
   Or use Podcast Index for lookups too? Search needs a key either way.

## Verification so far

- **The User-Agent test** ran on 18 December 2026 in Chromium 158.0.8127.88,
  headless under Playwright, with a test MV3 extension whose page was open in a tab:
  - `fetch` with `User-Agent: Sidecar/1.20.5` arrived with the browser's own
    User-Agent, from the extension page and from a web page alike. A custom
    `X-Probe` header on the same request arrived intact.
  - A `declarativeNetRequest` session rule with `initiatorDomains:
    [chrome.runtime.id]` set `Sidecar/1.20.5` on the extension page's request and
    left the web page's request unchanged.
  - Not tested: the side-panel document, Firefox, and real Podcast Index requests.
- **Code references** were checked against `main` at 70a98d7 (#863).
- **Fountain:** the organization's repository list was read from GitHub on
  21 December 2026. `fountain-skills` was read at 1.38.0 (06ca98b), and its history
  back to 1.29.0 (17e4e14).
- **Fountain's docs** were read on `fountain.fm` on 21 December 2026:
  - the docs index (`docs.md`), Getting started, Connect your agent and Archive
    search;
  - the pages for Search Content, Lookup Podcast GUIDs, Load Content, Load Content
    Children and Load Transcript;
  - the ContentHit, ContentID and ContentType models;
  - the terms of use (last updated 4 November 2026).
- **Fountain's API without a key** was tested on 21 December 2026 with eight
  one-off `curl` requests to `https://api.fountain.fm/v1`, with no
  `Authorization` header:

  | Request | Result |
  | --- | --- |
  | `POST /search/lookup`, `podcast:guid:917393e3-1b1e-5cef-ace4-edaa54e1f810` (Podcasting 2.0) | 200, the show, with `info.rss` and `value` |
  | `POST /search/lookup`, `podcast:guid:c90e609a-df1e-596a-bd5e-57bcc8aad6cc` (the NIP-73 example) | 200, the show |
  | `POST /search/lookup`, `podcast:item:guid:d98d189b-dc7b-45b1-8720-d4b98690f31f` with that show as `parent` | 200, one episode |
  | `GET /content/show:id:QRT0l2EfrKXNGDlRrmjL` | 200, the show |
  | `GET /content/episode:id:z1y9TMQRuqXl2awyrQxg` | 200, the episode, with `info.rss`, audio, chapters and transcript links |
  | `GET /content/show:id:QRT0l2EfrKXNGDlRrmjL/children` | 403 `missing credentials` |
  | `POST /search/content` | 403 `missing credentials` |
  | `GET /content/episode:id:z1y9TMQRuqXl2awyrQxg/transcript` | 403 `missing credentials` |

  None of the responses carried rate-limit headers.
- **NIP-F4, NIP-51, NIP-73, NIP-22, NIP-38 and NIP-44** were read on 18 December
  2026. None had changed by 6de9d24, the head on 21 December.
- **The value-split rules** (shares, fees, the one-minute interval, playback
  speed, `lnaddress` recipients and `valueTimeSplit`) come from
  `Podcastindex-org/podcast-namespace` at d4036dc (10 October 2026), still its head
  on 21 December: `docs/examples/value/value.md`, `docs/tags/value.md`,
  `docs/tags/value-recipient.md` and `docs/tags/value-time-split.md`.
- **The boostagram fields** (`action`, `app_name`) come from blip-0010 in
  `lightning/blips`.
