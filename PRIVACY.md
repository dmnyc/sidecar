# Sidecar Privacy Policy

_Last updated: 2026-12-17_

Sidecar is a browser extension that acts as a Nostr signer (NIP-07) and a
Lightning wallet client (Nostr Wallet Connect / NIP-47). It is designed so that
your secrets stay on your own device. This policy explains what Sidecar stores,
what it sends, and what it does not do.

## The short version

- Sidecar has **no backend servers**. The developer does not operate any service
  that receives your data.
- Your **private keys (nsecs) never leave your device**. They are encrypted at
  rest and used only locally to produce signatures.
- Sidecar collects **no analytics, no telemetry, and no tracking** of any kind.
- The only servers Sidecar contacts are ones tied to an action you take: the
  **Nostr relays you configure** (or the default bootstrap relays and public
  metadata indexers named below), **your own Lightning wallet** (via the Nostr
  Wallet Connect string you provide), and a few services described below (link
  previews, media uploads, live video, radio, and @-mention search). Nothing is sent to
  the developer.

## What is stored, and where

All data is stored **locally on your device** using the browser's extension
storage. None of it is transmitted to the developer.

- **Accounts / private keys** — encrypted at rest (PBKDF2 key derivation →
  AES-GCM encryption, via the Web Crypto API) and unlocked with your PIN or
  passphrase. Decrypted keys exist only in memory while unlocked and are cleared
  when the extension locks.
- **Wallet connection** — your Nostr Wallet Connect string is stored encrypted
  with the same protection as your keys.
- **Settings and preferences** — auto-lock timer, relay list, per-site
  permissions, per-site spending budgets, default web client, and similar.
  Preferences that follow your account (theme, zap amount and message, quick
  reactions, default client, language, the auto-lock timer, the payment size that
  asks for confirmation, whether Sidecar answers WebLN on pages, and display, wallet
  and composer choices) are also
  published to your relays as one event per account (kind 30078), encrypted to
  your own key, so another browser signed in as you can restore them. The event
  says which of your browsers wrote it only inside the encrypted content. This is
  on by default; turn it off, or remove the copy from your relays, under
  Settings › Security & backup. Keys, PIN, wallet connections, site permissions,
  spending budgets, Auto Zaps and your relay list are never in it.
- **Saved streams and radio stations** — streams and music tracks you bookmark
  in the live video and radio directory are kept in the browser's extension
  storage on your device; if you back them up, an encrypted copy is published to
  your relays (see Live video below). Favorite songs and radio stations are kept the
  same way: on your device, unless you choose **Save to account**, which publishes an
  encrypted copy to your relays (see Music and Radio below).
- **Podcasts** — the shows you add (each one's feed address, title, author, artwork
  and website), the newest few episodes of each, where you stopped in each episode
  you have played, and your playback speed are kept in the browser's extension
  storage on your device. None of it is published, synced or backed up. **Export
  OPML** saves your shows to a file on your device.
- **Local activity log** — a capped, on-device history of signing/permission
  events, shown in the Activity tab. It never leaves your device and can be
  cleared at any time.
- **Site records** — for each site you use: which of your accounts it signs in
  as, its permission tier (ask / read-only / trusted), and which of your
  accounts have signed in there. Kept so a returning site doesn't re-ask who
  you are. These persist until you erase them — "Forget site" per site, or
  "Forget all sites" in the Activity tab, which also clears the activity log.
- **Unsent drafts and payment notes** — compose drafts you haven't published,
  and the counterparties and notes of payments you've made, are stored locally
  so they survive restarts, **encrypted at rest** under the same PIN-derived
  key that protects your keys: readable only while Sidecar is unlocked, and
  unreadable from the browser profile alone. Drafts saved by an earlier
  version are migrated to the encrypted store on first access after update
  (the old plaintext copy is removed once the encrypted one is written).
  Forgetting sites or clearing the activity log does not erase drafts.

There is **no account recovery**: if you forget your PIN/passphrase, your data
cannot be recovered. Back up your nsecs.

## What is sent over the network, and to whom

Sidecar only talks to services **you choose**:

- **Nostr relays** — to read your profile/metadata and to publish events you
  sign (e.g. your kind 0 profile, or backups you choose to store). You control
  the relay list. For an account that has not yet configured or published its
  own relay list, Sidecar starts with five default bootstrap relays:
  **relay.primal.net**, **relay.ditto.pub**, **relay.nostr.net**, and
  **nostr.data.haus** (read and write), plus **relay.nos.social** (read-only).
  During new-account setup, Sidecar offers a starter NIP-65 (`kind:10002`)
  relay list so other Nostr apps can find your profile and deliver replies. It
  offers a pool of nine open read/write relays (**relay.btcforplebs.com**,
  **nostr.data.haus**, **relay.snort.social**, **relay.nostr.net**,
  **relay.primal.net**, **relay.ditto.pub**, **relay.damus.io**,
  **nostr.bitcoiner.social** and **relay.coinos.io**) and ticks three of them,
  chosen from your public key so new accounts spread across them; you choose
  two to four. Nothing is published until you tap Publish, and from then on
  Sidecar posts for that account to its own relays instead of the bootstrap
  relays above. Skip it and the account keeps using the bootstrap relays, with
  no relay list published. You can edit or replace your relays at any time on
  the Profile tab or in Settings.
- **Public metadata indexers** — to discover NIP-65 (`kind:10002`) relay
  lists, profiles (`kind:0`), and follow lists (`kind:3`) reliably across
  accounts, Sidecar queries a small set of public Nostr indexers:
  **purplepag.es**, **profiles.nostr1.com**, and **user.kindpag.es** (for
  profiles, follow lists, and relay lists), plus **indexer.coracle.social**
  (for `kind:10002` relay lists). When you publish a relay list, Sidecar also
  sends that `kind:10002` event to those NIP-65 indexers so other clients can
  discover your relays, unless you turn off **Use bootstrap relays** for that
  account.
- **Your Lightning wallet** — payments and invoices go to the wallet you connect
  via Nostr Wallet Connect. Sidecar never holds your funds. One thing worth
  naming: a Podcasting 2.0 boost carries the message you write and the name you
  send it under to the recipient's node, because that is what a boostagram is.
  The approval card shows you both before anything is sent.
- **Web pages you use** — when you sign in to a Nostr web app, Sidecar provides a
  signature or a public key to that page, with your approval. Pages receive
  signatures and your public key — **never your private key**.
- **Link previews** — when a note you compose or view contains a URL, Sidecar
  fetches that page through the extension to read its preview (title,
  description, image) tags. This contacts the linked site directly; no
  third-party preview service is involved, and requests to private or local
  network addresses are blocked.
- **Relay icons** — the relay list on the Profile tab shows each relay's icon.
  Sidecar loads that image from the relay's own web host, trying the icon the
  relay declares in its NIP-11 document and then the usual favicon paths. It is
  a plain image request with no referrer and no credentials, made to hosts
  already named in your relay list. Successful icons are cached locally for a
  month so the request is not repeated.
- **NIP-05 domain marks** — a verified NIP-05 shows its domain's favicon beside
  it. Sidecar loads that image from the domain's own web host, trying the usual
  favicon paths. It is a plain image request with no referrer and no credentials,
  and it is made **only after that domain has already answered the verification
  request** for the same identifier, so it discloses nothing new: a domain that
  could not be reached, or that did not vouch for the name, is never asked for an
  image. Results are cached locally for a month.
- **Media uploads** — when you attach an image or video to a note, it is
  uploaded so it can be included. Uploads go to your own Blossom media
  server(s) (from your kind:10063 list) when you have them configured, and
  otherwise fall back to **nostr.build**. Only the media you choose to attach is
  sent.
- **GIF search** — when you open the GIF picker in the composer, Sidecar searches
  **nostr.build**'s GIF index (gifs.nostr.build). It sends what you type in the
  picker's search field, the chips you tap, and Sidecar's own API key, which
  identifies the app and not you, and it loads the previews from nostr.build's
  servers. Nothing is sent until you open the picker. A GIF you pick is attached by
  its nostr.build link, so nothing is uploaded.
- **Live video** — nothing is sent until you open the Live streams list or play a
  stream, and **Enable live video** in Settings turns the feature off. Browsing
  reads public stream announcements (NIP-53) without signing in, from a fixed set
  of public relays (relay.damus.io, relay.primal.net and relay.ditto.pub), which are not
  limited to the relays you configure. Playing a stream loads its video from the
  address in the announcement, so that host sees your IP address and which stream
  you are watching, as with any video link; stream artwork and host pictures load
  from their own addresses the same way, with no referrer. A stream's zap total is
  read from public relays (those three, the stream's own, the public profile
  indexers purplepag.es, profiles.nostr1.com, and user.kindpag.es, plus
  nostr.wine and relay.snort.social), then, once the player is up, from up to ten
  more: nostr21.com, relay.ditto.pub, nostr-01.yakihonne.com, relay.nostr.net,
  soloco.nl, and the five most requested in the zap receipts already read. Each
  of these relays sees your IP address and which stream's receipts you ask for.
  Sidecar asks the host's Lightning provider for its LNURL details to decide
  which zap receipts to trust, which shows that provider your IP address. Stream chat reads from and posts to the
  stream's relays and those same public relays; a message you send is signed by
  your account and published. Saved streams stay on your device. A backup, if you
  make one, is encrypted to your own key before it is published to your relays.
  From December 18 through Christmas Day, the **Yule log** plays a fireplace video
  from nostr.build when you start it, which shows nostr.build your IP address; its
  crackle is made on your device.
- **Music and Radio** — nothing is sent until you open the Music or Radio tab, search
  tracks or stations, or open a track/station link or bookmark, and **Enable live
  video** in Settings turns both tabs off. Browsing tracks reads public Nostr music tracks
  (`kind:36787`) and releases (`kind:34139`) without signing in from
  **relay.wavlake.com** (and the public live-video relays above for Following or
  address lookups). Searching tracks sends your query to **search.wavlake.com**
  (no public key is sent). Opening or searching the **Radio** tab queries
  the public **Radio Browser** directory (**de1.api.radio-browser.info** /
  **fi1.api.radio-browser.info**) with no account information or public key.
  Adding a `.pls` or `.m3u` playlist link fetches that playlist over HTTPS with
  no cookies and no referrer (private and local network addresses are refused,
  and a playlist that redirects to one is discarded).
  Playing a track or radio station loads its audio directly from the track's or
  station's stream host (such as **stream.wavlake.com** or the radio station's
  server; manually pasted or imported `http://` streams try HTTPS first and fall
  back to plain HTTP if needed). Track artwork loads from its image host with no
  referrer. A radio station's icon is loaded from the address listed for it in Radio
  Browser, which may be the station's own site or a content delivery network or image
  host it uses, or another station directory such as TuneIn, also over HTTPS only and
  with no referrer. Stream and artwork hosts see your IP address and what you are
  listening to; an icon host sees your IP address whenever the station list or player
  shows its icon. Track comments (`kind:1111`) and zaps (`kind:9735`) read
  from and publish to **relay.wavlake.com**, the track's relays, and the public
  relays used for live video; a comment or zap you send is signed by your
  account. Favorite tracks and radio stations stay in your browser's local
  extension storage on your device unless you choose **Save to account** in Favorites,
  which encrypts them to your own key (NIP-44) and publishes them to your write relays
  as an app-data event (`kind:30078`); **Restore from account** reads it back. Your
  recently played stations (cleared with **Clear** in the Radio tab), the
  player volume, and your Music genre and length filters with the genre sets you
  recently played stay on your device. The genre and country lists
  in Radio come from the same Radio Browser directory. To show what a station is
  playing, Sidecar reads the song titles an HLS stream carries, and for other HTTPS
  streams asks the station's own server for its Icecast status page
  (`/status-json.xsl`) every 30 seconds while the station plays and the panel is open.
  That is the same server already sending the audio, so no one new is contacted. A
  server without that page is not asked again while the panel stays open; one that
  answered before is asked again on the same 30-second beat.
- **Podcasts** — nothing is sent until you add a show, and **Enable live video** in
  Settings turns the tab off. Sidecar reads each show's RSS feed straight from the
  host in its address, over HTTPS only, with no cookies and no referrer; private and
  local network addresses are refused, and a feed that redirects to one is discarded.
  No podcast directory or search service is asked, and no account information or
  public key is sent. Feeds are checked for new episodes while the panel is open and
  the Podcasts tab is shown, at most once every 30 minutes per show unless you press the
  refresh button; opening a show reads its feed again. A feed that says it has moved
  (`itunes:new-feed-url`) is read at its new address, and kept there only if that
  address answers with a feed. Importing an OPML file reads it on your device; the
  shows in it are then checked like any other. Playing an episode loads its audio from
  the address in the feed; an `http://` address is tried over HTTPS first and falls
  back to plain HTTP if that fails. That address is chosen by the podcast, and often passes
  through a measurement or advertising service before it reaches the file. Feed,
  audio, artwork and any such service see your IP address and what you are listening
  to; artwork loads with no referrer. Nothing about podcasts is published to Nostr.
- **Now playing status** — off unless you turn on **Share what I’m playing** in
  Settings. While it is on, what you play in Music or Radio (a track's title and artist, or a
  station's name and current song) is signed by your active account and published to
  your write relays as a public NIP-38 status (`kind:30315`, `d` tag `music`), with
  a link to the track or the station's homepage. Each status expires when the track
  would end (about 15 minutes for a station, renewed while it plays). Stopping, or
  pausing for a minute, publishes an empty status, which clears it; so does turning the
  setting off. If you switch accounts, Sidecar locks, or you close the panel while
  something plays, the status already published stays until it expires, since clearing
  it needs that account's key and the open panel. Anyone reading your
  relays can see it while it lasts. Podcast episodes are never published as a status.
- **@-mention search** — when you type `@` in the composer to mention someone,
  Sidecar searches your follows locally. To find people beyond your follows it asks a
  search relay, and which one is your choice in Settings ("Global name search"): the
  search relays on your own published search relay list, the default (Brainstorm,
  search.brainstorm.world), a relay you type in, or none. An account that has published
  search relays uses them without being asked, since it named them for this. The default
  is offered once, the first time you search a name, and nothing is sent to it until you
  agree. You can change the answer later from the search bar's scope icon or in
  Settings. Whichever relay answers, Sidecar sends it the text you are typing, and
  nothing else: no public key goes with it. It answers with signed profiles, which
  Sidecar checks before showing them. If the default does not answer, Sidecar asks the
  search relays on your own list instead, when you have one; a relay you chose is never
  replaced by another. Names your relays did not
  return for people you follow are asked of the public profile indexers
  (purplepag.es, profiles.nostr1.com, and user.kindpag.es) Sidecar reads from
  everywhere else.

- **Bitcoin price** — to show your balance in a local currency, and the price
  chart, Sidecar asks **mempool.space** or **Coinbase** for the price, whichever
  lists your currency, with the other as a fallback. At most the request names the
  currency; nothing about your keys or your wallet is sent. Prices are cached for
  five minutes. With **Bitcoin only** turned on in Settings, no price is fetched.
- **On-chain balance** — if you turn on on-chain balance in Settings, Sidecar
  asks **mempool.space** for the balances and confirmed outputs of the two
  Bitcoin addresses this account's key can spend, so coins sent there can be
  swept back out. Those addresses are publicly derivable from your Nostr public
  key, so each request tells mempool.space which addresses you are checking, and
  shows it your IP address. Nothing is looked up until the switch is on, and a
  sweep broadcast is an ordinary, public Bitcoin transaction.
- **Data recovery** — a recovery scan asks your own relays, plus a fixed set of
  well-known public relays that keep long histories, for earlier versions of the
  data you chose to scan. The request is a read for your public key's events of
  that kind; nothing is published unless you pick a version to restore.
- **Wallet quick-start** — if you choose to set up a wallet through **Rizful**,
  Sidecar exchanges the one-time code you enter for a wallet connection with
  rizful.com. Nothing is sent there unless you use that option.
- **Withdraw links** — if you cash an LNURL-withdraw link or an LNURLcash note
  from the Receive sheet, Sidecar contacts the service the link names, with no
  cookies and no referrer, which shows that service your IP address. It sends the
  service an invoice from your own wallet, and nothing else about you or your
  wallet. Links to private or local network addresses are refused. Nothing is
  sent until you paste a link and press Continue.
- **Uninstalling** — when you remove Sidecar, your browser opens
  sidecar.top/uninstall in a new tab. The address carries nothing about you or
  your browser: no version, no install ID. The page asks why you left, and
  sends what you write only if you submit it.

Sidecar does not send any of this data to the developer. The services above are
the only ones it contacts — those you configure (relays, wallet), those a display
you choose depends on (relay icons, NIP-05 marks, the Bitcoin price), and those you
invoke by a specific action (a link preview, a media upload, an @-mention search, a
recovery scan, a wallet quick-start, a withdraw link) — and there
is no analytics or tracking of any kind.

## Permissions

Sidecar requests only the permissions it needs to function:

- **Storage** — to keep your encrypted keystore, settings, and local activity.
- **Side panel** — to show the Sidecar interface.
- **Alarms** — to auto-lock the keystore after a period of inactivity.
- **Idle** — to tell whether you are away from your computer, so auto-lock counts
  time away rather than time since the last signature. Sidecar reads only whether
  the computer is active, idle or locked.
- **Context menus** — for the right-click "Pay with Sidecar" option.
- **Notifications** — to confirm payment results.
- **Scripting** — to reconnect tabs that were already open when Sidecar updated or
  restarted, by adding its own bundled script back to them, so a client you keep
  open doesn't stop signing. It adds nothing else and reads no page content.
- **Host access (all sites)** — to provide the Nostr signer
  (`window.nostr`/`window.webln`) to whatever Nostr web client you visit. Sidecar
  only acts when a page requests signing/payment and you approve; it does not
  read or collect page content.

## Remote code

Sidecar does not load or execute remote code. All code, including the Nostr
cryptography library, is bundled in the extension package.

## Changes

If this policy changes, the updated version will be posted here with a new
"last updated" date.

## Contact

Questions about this policy can be directed to the project maintainer via the
project's repository.
