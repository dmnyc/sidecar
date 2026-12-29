# Sidecar 🍸

**A Classy Nostr Signer.**

A NIP-07 Nostr signing extension that lives in your browser's side panel (or Firefox sidebar). Sidecar
holds your keys locally — encrypted behind a PIN — and provides `window.nostr` to the
web apps you use, so you can sign in and sign events across Nostr clients without
pasting your nsec anywhere. It also has a built-in Lightning wallet (Nostr Wallet
Connect), a composer for posting notes directly from the panel, and a livestream player
that stays up above whatever else you are doing.

Established at Bitcoin block [954179](https://mempool.space/block/954179).

**[Website](https://sidecar.top)** · **[Chrome Web Store](https://chromewebstore.google.com/detail/sidecar-a-classy-nostr-si/moimlikilhheabdafocpmneehpblhiln)** · **[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/sidecar-a-classy-nostr-signer/)** · **[Privacy Policy](https://sidecar.top/privacy)** · **[Changelog](CHANGELOG.md)**

<img width="1280" height="800" alt="Sidecar" src="https://onlydans.blossom.band/7e91838e1fa26e27a4649338ea40a874cf5a7608733d208c3aeb15bd93e125b6.jpg" />

**The most active Nostr signer.** In [Vitor Pamplona](https://jumble.social/users/npub1gcxzte5zlkncx26j68ez60fzkvtkm9e0vrwdcvsjakxf9mu9qewqlfnj5z)’s [survey of November 19, 2026](https://jumble.social/notes/nevent1qqsqqqqqc509kf9futvddqsuyw4eyhfmf8hqhj4rmuynlt08v9vrepcpzemhxue69uhhv6t5daezumn0wd68yvfwvdhk6q3qgcxzte5zlkncx26j68ez60fzkvtkm9e0vrwdcvsjakxf9mu9qewq84u09y) covering 49 Nostr signers and key tools, Sidecar led the field with 781 commits in 90 days. Vitor is the creator of [Amethyst](https://github.com/vitorpamplona/amethyst).

## What real users are saying about Sidecar

> "Best Nostr Extension ever! Every Nostr app should take notes on this onboarding flow. This makes me want to use Nostr."
>
> — [Car](https://github.com/thrillerxx), Co-Founder of [PlebLab](https://github.com/PlebLab)


> "Very elegantly designed signer and works seamlessly. Account switching is a great feature. This will be my go to signer from now!"
>
> — [Avi Burra](https://jumble.social/users/npub1hqaz3dlyuhfqhktqchawke39l92jj9nt30dsgh2zvd9z7dv3j3gqpkt56s), on Firefox Add-ons


> “Sidecar has been the Nostr tool I use most lately, and it’s my favorite. 🍸”
>
> — [Tomek K.](https://jumble.social/notes/nevent1qqsrx6ggamwthpfl5gw42zfr7p408k0nzurwljf33ay02ctkvzlqahqpzemhxue69uhhyetvv9ujuurjd9kkzmpwdejhgq3q4wxtsrj7g2jugh70pfkzjln43vgn4p7655pgky9j9w9d75u465pqfdy0uu), head of [The Bitcoin District](https://thebitcoindistrict.com/), on Nostr


> "I just upgraded my browser signing extension to #Sidecar - you should too! So many excellent features."
>
> — [Bfgreen](https://jumble.social/notes/nevent1qvzqqqqqqypzqry7tctlhh64tm6pmteu8gvkwjwgfruu0yvkduc04e0ycpyqapctqythwumn8ghj7un9d3shjtnswf5k6ctv9ehx2ap0qy88wumn8ghj7mn0wvhxcmmv9uqzqlejyv5h6x6dyhsea8hkf8mkp7rmgf3maav0uppm046mzwe6vp4p9tlkws), on Nostr


> "It's a browser extension that…kind of makes Nostr cooler."
>
> — [Fundamentals](https://jumble.social/users/npub12eml5kmtrjmdt0h8shgg32gye5yqsf2jha6a70jrqt82q9d960sspky99g), creator of [Magic Internet Math](https://magicinternetmath.com)

More kind words, from developers and everyday users across Nostr.

<details>
<summary><strong>More from people who use it</strong></summary>

> "Best UX for a browser key signer so far. And the nsec is encrypted using PBKDF2/AES-GCM, then stored in chrome.storage.local, so other potentially malicious add-ons can't get to it. In my broad testing across multiple browser key signers last year, only Alby did this, though I don't know if others have added it since. Sidecar also has a better UX than Alby. [...] I'm thinking about replacing Alby with Sidecar in NoorNote's onboarding wizard because Sidecar is better for beginners right now."
>
> — [77elements](https://github.com/77elements), creator of [NoorNote](https://github.com/77elements/noornote)


> "I think Sidecar is the best full-fledged Nostr signer/wallet (browser extension) I've used so far! It covers all my needs [...] If you need a Nostr signer that's a browser extension, I highly recommend Sidecar."
>
> — [Hollywood stuntman & make-up artist](https://jumble.social/notes/nevent1qvzqqqqqqypzpqh68q0mpzgpvuv6aphzvdndvcshrgk9tgpcerhn0c5zshl7ptshqythwumn8ghj7un9d3shjtnswf5k6ctv9ehx2ap0qy88wumn8ghj7mn0wvhxcmmv9uqzp7uu04hygk8uk0at69k3wm89hdeecgethaxkfhfa74n9gnuz260xtatdyk), on Nostr


> "Just installed it. Work of art."
>
> — [Gustavo](https://jumble.social/notes/nevent1qvzqqqqqqypzps72hgsrzw4c53ran2h9paz775z6s32v2ay0vrsvuqf4g8uqug8jqythwumn8ghj7un9d3shjtnswf5k6ctv9ehx2ap0qy88wumn8ghj7mn0wvhxcmmv9uqzqjgwfz5ffkax7x23pf5ujnegxee52q003xgqp40g9vl63mccnyv567pttm), on Nostr


> "sidecar.top is so badass! Even my multi-agent headless-chromium powerhouse of playwrights can use it with classy ease."
>
> — [cloud fodder](https://jumble.social/notes/nevent1qvzqqqqqqypzqlxr9zsgmke2lhuln0nhhml5eq6gnluhjuscyltz3f2z7v4zglqwqyghwumn8ghj7mn0wd68ytnhd9hx2tcpz9mhxue69uhkummnw3ezumrpdejz7qpqulsle0ek7fxjeutzzmetxk0xytx3q28rjvr40r3vnrytc2y2clpsd3dg37), [relay.tools](https://relay.tools)


> “Works like a charm. Loving it 😍 😍 😍”
>
> — [noerms](https://jumble.social/notes/nevent1qvzqqqqqqypzqar2y3ddy98xj55723803fp8vmz4ldst088sptgxgzg9qdagmze5qyghwumn8ghj7mn0wd68ytnhd9hx2tcppemhxue69uhkummn9ekx7mp0qqsqw9v4zug7kt55z7hzw3thragfrn40xw8z3newl2u272nql7kc2acqf3vun)


> “After three days I’m wondering… Why didn’t [Daniel] give us #Sidecar like three years ago? Very nice app!!”
>
> — [TheGrinder](https://jumble.social/notes/nevent1qvzqqqqqqypzqmn477tj8972x227pax2p77xawwv0xlgtwha644ax7pzpj5wae6wqyt8wumn8ghj7un9d3shjtnyd968gmewwp6kytcpzamhxue69uhhyetvv9ujuurjd9kkzmpwdejhgtcqyr2alr5uqhv2gnar699azk6rq9j6y9rfqzr9n74l7a2qd8ue7phhsrpa9y3)


> “Sidecar works very nicely on my browser and lets me manage 3 nostr npubs without leaving the browser tab.”
>
> — [Aaron of Essex](https://jumble.social/notes/nevent1qvzqqqqqqypzp3z2kmhwkwswt4wgmzhg9tadpcuhhhaujgqd0k8u8ms5560f7aqvqqsymklungek73rpqg0degprhtdc0m4ph49ct4wqw87d33m3mh5rlac70wdfe), on Nostr


> “Sidecar keeps getting better! Love seeing these useful updates and new features. Excited to see what the next release brings! Great work! ⚡👏”
>
> — [muffin](https://jumble.social/users/npub1x8g6r2ae6rsvqcd9zsfdpw86pne0tkr7pkgkal5xvnv87sfn33uq2f5ctm), on Nostr

</details>

## Features

Sidecar is a signer, a Lightning wallet, a composer and a player for livestreams, music and radio in one panel. Your keys stay on your device behind a PIN, any number of accounts switch in a click, and every site you connect gets its own permissions and a prompt that shows what it is asking you to sign. Around that: notes, replies, polls, articles and recipes you can write from the panel or a full-size tab, notifications, a library of your bookmarks, highlights, comments, reactions and articles, twenty themes, and English and 21 other languages.

<details>
<summary><strong>Everything it does</strong></summary>

- **Multiple accounts** — store as many nsecs as you like, drag to reorder, switch the active one in a click. Importing shows a profile preview (name + avatar) so you can confirm the right key before saving. Generating a new key runs a quick guided setup (name, photo, bio). A key can also come from 99 die rolls or 256 coin flips, as 24 recovery words (NIP-06) you can check in [SeedSigner](https://seedsigner.com), and recovery words can be imported. Reveal a key behind your PIN — with a QR for quick sign-in on mobile clients.
- **PIN-protected** — every private key is encrypted at rest (PBKDF2 → AES-GCM, WebCrypto) under a PIN of at least 8 characters, with a live strength and match check when you set it. Nothing is stored in plaintext, and the keystore re-locks itself after 5 minutes to 24 hours of inactivity (15 minutes unless you choose otherwise) or, with **When browser closes**, only when the browser does, which still asks for your PIN once per browser session. A paste guard blocks dropping an nsec anywhere except the import field.
- **In-extension signing** — implements the full NIP-07 surface: `getPublicKey`, `signEvent`, `nip04`/`nip44` encrypt & decrypt, and `getRelays`.
- **Per-site permissions** — approve or reject each site, per method, with a clear prompt that previews what you're signing (human-readable event-kind labels, plus a heads-up on unusual or unrecognized kinds). Relay sign-in (NIP-42) is answered for your own relays, for reading as well as posting, so relays that gate reads stop returning nothing. A burst of requests queues visibly — you can see how many are waiting and clear the whole backlog in one tap — and nothing is silently lost if the panel closes or the extension restarts. The prompt appears on the browser window you're actually using, and repetitive background work — app-settings syncs, loading a DM inbox — is handled without a prompt for each, while notes, reactions, and DMs still confirm. An HTTP-auth login (NIP-98) shows the host and method the signature is for, and warns when that is not the site asking.
- **Recent activity** — every signature is logged with the site that asked for it, with a tap-through that opens the signed event in your client so you can check what was signed. What Sidecar signs for you is listed too, tagged Sidecar.
- **Per-site account binding & wrong-account guard** — each site stays pinned to the account it logged in with (no NIP-07 desync), and you can move a site to another account from **Connected Sites**. When a site is signed in with more than one of your accounts — as multi-login clients like Jumble, YakiHonne, and Primal allow — every content sign confirms who's posting, so a client's own account switcher can't silently sign as the wrong key. After you switch the active account, Sidecar offers to reload the open client so the change takes effect there.
- **Identity from your profile** — account names and avatars are imported from your kind 0 metadata; view and edit your profile, see your following count, and publish kind 0. If your profile's lightning address doesn't match your connected wallet, Sidecar offers a one-tap sync.
- **Outbox relays (NIP-65)** — view, edit, and publish your relay list (kind:10002) with per-relay read/write markers, right from your profile. A new account's last setup step shows its profile and three starter relays, ticked from a pool of eight open relays so new accounts spread out, and publishes both with one tap; you choose two to four, and from then on Sidecar posts to them instead of its default relays. Skipping publishes nothing, keeps the default relays, and leaves a card on the Profile tab to publish them later. **Suggested relays**, under the add box, lists the rest of the pool to add with one tap, each checked before it joins. Each relay carries its own icon (from its NIP-11 document), and an on-demand health check reports whether it answers, gates on payment or login, or holds none of your notes.
- **Key backup** — back up a single account's key as an `nsec` or a password-encrypted NIP-49 `ncryptsec`, each revealed behind your PIN with an auto-hiding QR.
- **Settings that follow you** — preferences that belong to you rather than to the browser (theme, zap amount, quick reactions, default client, language, auto-lock and the like) are published to your own relays as one NIP-78 event per account, encrypted to your key, so another browser signed in as you picks them up. Two browsers can edit at once: each setting keeps its newest edit, and Settings says in its top bar whether it is syncing, synced, merged from relays or waiting to retry. A change goes out once your settings have been left alone for 15 seconds, so trying on themes sends one update rather than one per theme. Keys, wallet connections, site permissions, budgets and your relay list never go in it, and one switch turns it off or removes the copy.
- **Vault backup** — export every account *and* its wallet connection into one password-encrypted file, and restore it on another device (separate from a single account's key backup).
- **Data recovery** — if a buggy client wipes or shrinks your follows, mutes, bookmarks, profile, or relay lists, scan your relay history for the older versions and restore the one you pick, on your click, with your signer. Powered by [Lazarus](https://github.com/dmnyc/lazarus).
- **Find people beyond your follows** — the search box and the composer's `@` look through your follows first, on your device. Names beyond them are asked of a search relay you pick in Settings: the one on your own published search relay list, [Brainstorm](https://brainstorm.world)'s relay (the default, offered once, with nothing sent until you say yes), a relay you type in, or none. The relay is sent the text you type and nothing else, never your key or who you follow, and every profile it returns is dropped unless its signature verifies.
- **Note composer** — post kind:1 notes directly from the panel with a send countdown you can review (the full note renders) and cancel. Drafts autosave per account, so you can close the composer and resume — or start fresh — later, and a saved draft can be kept on your own private relays, encrypted to your key, where other NIP-37 clients can open it too. Features include:
  - **@mention autocomplete** — type `@` to search your follows *and* all of Nostr (global search through a search relay you choose, [Brainstorm](https://brainstorm.world)'s web-of-trust relay by default), so you can tag anyone. In a reply, the author and the people the note tags come first. Selecting inserts an atomic pill that serializes to `nostr:npub1…` and adds a `p` tag automatically.
  - **Nostr event embeds** — paste a `note1`, `nevent1`, or `naddr1` entity and the preview renders a fetched embed card (author, timestamp, content excerpt).
  - **Link previews** — plain URLs show an OG meta card (title, description, thumbnail) fetched through the extension with no third-party service.
  - **Media upload** — attach images and video; uploads go to your own Blossom servers (from your kind:10063 list) when available, falling back to nostr.build. A photo waits in the browser until you post (or save the draft to your relays), so one you remove or never post is never uploaded; photos over 2048 pixels are scaled down first. Each picture can carry a description (alt text), and an optional BlurHash lets other clients show a soft placeholder while it loads, both in its `imeta` tag (NIP-92). The upload button beside a photo in the attachments list sends that one now, for its link. Videos upload as soon as they're added: at up to 100MB they would hold up Post for minutes and crowd the browser's storage while they waited.
  - **Lightning invoice cards** — pasting a BOLT11 invoice (`lnbc…`, `lntb…`, `lnbcrt…`, with optional `lightning:` or `nostr:` prefix) renders an interactive card with amount, memo, expiry/testnet badge, Copy, Pay, and expandable QR in composer previews and notification rows (payable directly from your connected NWC wallet in the notification bell, with a Zap fallback if already paid).
  - **Memeify:** crop, rotate, resize/compress, or superimpose up to five draggable, width- and size-resizable text boxes (with left, center, or right justification) onto any photo or animated GIF before you post it: one you add, a GIF from the picker, a pasted image link or a picture already uploaded (at least 200 × 200 px; wider than 3:1 or taller than 1:3 prompts a crop). A link stays as it is until you apply an edit, and the edited copy uploads when you post. It works in both the side panel and the full-size composer. Text starts with white caps and a black outline, snaps to center and rule-of-thirds alignment guides (hold Alt/Option to bypass), picks from 17 bundled local fonts, and lets you download the result or reset non-destructively to the original with no watermarks. Crop presets include Free, `1:1`, `4:5`, `16:9`, plus additional ratios under `…` (with ratios that cannot meet 200 × 200 px grayed out); the **Size** tab composes with text and crop/rotate to downscale dimensions or enlarge a small picture (**2×** doubles it), pick output format (`Auto`, `WebP`, `JPEG`, `PNG`) and quality — or GIF palette size (`256`/`128`/`64` colors) and `Half FPS` — with a live before/after file-size estimate and `1×–8×` full-artboard zoom/pan inspection of the encoded output. The **Adjust** tab sets brightness, contrast, saturation, warmth, vignette and sharpness, with one-tap B&W and Invert and four sepia curves (Classic, Amber, Faded and Espresso) at a strength you pick, all under the captions so the text stays crisp. In the panel, Expand moves the picture and its edits to the full-size composer.
  - **GIFs** — search [nostr.build](https://nostr.build)'s GIF index from the composer and attach one with a tap. The GIFs are already hosted on nostr.build, so nothing is uploaded.
  - **Emoji** — the Emoji button opens a picker under the toolbar: nine groups and a search across all 1,914, with the words people actually use. A tap puts the emoji in at the caret.
  - **Polls (NIP-88):** post a poll instead of a note. The text you write becomes the question, and the block below it holds the choices, whether more than one can be picked, and how long it runs. A day by default, from an hour to thirty days, or no end date at all. The tally reads back in the panel rather than sending you elsewhere: every option with its count and its share, who picked which, and the winner once it closes.
  - **Sensitive posts (NIP-36):** mark a note, reply or poll as sensitive under **More options** and it publishes with a content warning, so apps can hide it until someone chooses to see it.
  - **Proof of work (NIP-13):** optionally mine a nonce into what you post. Off by default and set per account, at 16, 18, 20 or 22 bits, each rung four times the work of the one below it. Mining runs off the panel's thread so nothing freezes, says how long it has been going and how close it has come, and can be stopped. A stopped or failed post goes back to being a draft with its text intact.
  - **Client tag, your call** — posts carry a `client` tag attributing them to Sidecar; turn it off in Settings to post untagged.
- **Articles and recipes (NIP-23)** — the full-size composer has Article and Recipe tabs beside Note and Poll, each with its own drafts. Recipes publish in [Zap Cooking](https://zap.cooking)’s format, so they open there, and both go through a review that shows the piece as it will read before it publishes. Your published pieces are listed under **Reads** in the library, where an article can be edited and republished at the same address, keeping its first date. A reply to an article or recipe is a NIP-22 comment.
- **Reply with Sidecar** — right-click a post in a Nostr client and choose **Reply with Sidecar**. The composer opens over the page you are reading, with the page dimmed behind it, or in the side panel if you prefer, and a locked Sidecar asks for your PIN first. **Quote with Sidecar**, under it, opens a new note with that post attached instead.
- **Highlights (NIP-84):** select text on any web page, right-click, and choose **Highlight with Sidecar** to publish the passage as a highlight sourced to that page, with an optional comment. The paragraph around it is shown before it posts, and can be left out.
- **Bookmarks (NIP-51):** bookmark a note from its notification, and read the list back from a button in the top bar. Saved to the flat kind:10003 list your other clients already read, and the list is read before it is written, so a replaceable event is never rebuilt from silence.
- **Status (NIP-38):** set a short line about what you are doing, published as kind:30315 and shown beside your name by clients that read it. It appears as a balloon over your banner on the Profile tab, which is also where you edit it. Clearing publishes an empty status rather than a deletion request, since an empty one overwrites the old text everywhere the old text reached.
- **Notifications** — a bell in the header shows replies, mentions, reposts, reactions, and zaps for the active account — each with the sender's name, a content preview, and a tap-through that opens the note in your preferred client. Replies and comments can be answered without leaving the panel: the composer opens with what you're answering held above the editor, through the preview and the review countdown both, and follows NIP-10 for notes and NIP-22 for page comments. Each notification also carries a row of actions: reply, repost or quote, react with any emoji, zap, and bookmark. Tabs split the list into All, Notes, Reactions, Zaps and Polls, over a 24-hour or 7-day chart of comments, likes and zaps. A web-of-trust sort puts your follows (and anyone ten of them follow) first, gathering everyone else into a counted group at the bottom rather than hiding them — a denylist can't outrun key rotation, but an allowlist that hides is how you miss the one reply that mattered. Inside that group, a spam check run on your own computer ([nspam](https://huggingface.co/barrydeen/nspam)) lifts strangers who write like people and marks the rest as likely spam. Muted users (public and private mute lists) are filtered out, and you can add to those lists from here: a notification's ⋮ menu can mute the person, the note and its replies, or the whole thread. A second tap confirms, the row leaves at once, and the mute goes into the encrypted part of your kind:10000 list, so nobody reading the list can see who you muted.
- **Follow, unfollow and mute** — every search result, and the profile card it opens, has follow and mute buttons drawn as icons: following takes one tap and the icon changes at once, muting and unmuting take a second tap. A follow or unfollow changes only that one entry of your kind:3 list, relay hints and petnames included, and nothing is written if the list can't be read first. Unmuting removes a person wherever they are on your list, including mutes made in other clients. The profile card is one row of icons under the name (follow, mute, a bolt for Zap, a link out to your client), with the lightning address above the bio.
- **Live video (NIP-53)** — watch livestreams and replays in a player above the panel. Browse streams from public relays under **Live**, as **Now**, **Replays** and **Upcoming**, in a list that loads more as you scroll to its end, and a search that folds behind a magnifier, or paste an HTTPS video address. An audio room says which site it is on and opens there in a tab. Playback keeps going while you move around Sidecar, lock it, or approve a signature, and closing the player stops it. Chat with the host (kind:1311), with replies, mentions and reactions signed by your account, and zap the stream or any comment from your own wallet. The zap total counts only receipts it can verify against the host's own Lightning provider, and it reads more relays as it goes, so it can grow for a few seconds after it appears and carries a plus only when it is hard to pin down. The chat shows the stream's zaps among the messages, and a zap row can be zapped back. The player also shows viewers, top zappers and how long the stream has run, and a stream you star as a favorite is backed up encrypted to your own key and restores on another browser. **Watch in a tab** moves the video to a Sidecar tab, where the browser's fullscreen and picture-in-picture work, and brings the chat, the zap total and the viewer count with it: a replay picks up where it was, and a live stream joins live. **Watch in the panel**, beside the tab's Close, brings the video back to the panel the same way. Nothing is requested until you open the list or play a stream, video comes from the address in the stream's announcement, a Settings switch turns the whole feature off, and playback uses a bundled, unmodified copy of [hls.js](https://github.com/video-dev/hls.js), so no remote code is loaded.
- **Music and Radio** — two more tabs in the same player. **Music** plays Nostr music tracks and releases from [Wavlake](https://wavlake.com)’s catalog: recent tracks, tracks from people you follow, and releases, with search, genre and length filters behind a filter button, and a jukebox that keeps choosing from the genres you pick. Comment on a track at a moment in it, and zap the artist from your own wallet. **Radio** plays internet stations from the [Radio Browser](https://www.radio-browser.info) directory, searchable by name, genre and country, and shows the song on air when the station says. Both keep favorites (on your device, or encrypted to your key on your relays if you choose), share what is playing as a note, and keep playing behind the lock, and an opt-in setting publishes what you are listening to as your NIP-38 status, cleared when you stop.
- **Yule log** — from December 18 through Christmas Day, a card on the home screen lights a fire in the player: a crackling hearth on a loop, with the crackle made on your device and muted with the player’s own volume.
- **Lightning wallet (NWC)** — connect any self-custody Lightning wallet over Nostr Wallet Connect. Send (BOLT11 or lightning address via LNURL-pay), receive (invoice or your lightning address, with a QR — also surfaced as a card on the wallet page, or cash an LNURL-withdraw link or LNURLcash note), view live balance (auto-updating via NIP-47 notifications) and paginated history that adds a payment as it arrives, and back up the connection to your relays — or export it (PIN-gated, with a QR) to move it to another app. Each account can keep a default zap message, filled in on every zap. New to Lightning? Built-in **wallet suggestions** point you to NWC-capable options. Sidecar never holds your funds.
- **WebLN provider** — web apps can pay and make invoices through your connected wallet (`window.webln`), gated by an approval prompt with an optional per-site daily budget you can edit or revoke any time.
- **Podcasting 2.0 boosts** — boost a show from its web player, message and all. A boost is a keysend rather than an invoice, carrying its boostagram in a TLV record, and it is several payments rather than one: a value split pays each recipient separately. Sidecar asks for each of them unless you give the site a spending limit, and then one approval covers the whole split. The approval card names the show and quotes the message instead of showing 66 characters of node key, and your history says which show a payment went to rather than a bare "Sent". Offered only when your connected wallet actually supports keysend, so a site that checks first gets an honest answer.
- **Pay invoices from any page** — when a Nostr client you're signed into shows a Lightning invoice, Sidecar offers to pay it. An invoice inside a payment panel you opened, or a `lightning:` link you tap, brings up the card; an invoice that merely turned up on the page gets a small pill in the corner you can ignore or tap to open. Nothing is offered at all unless a wallet is connected. You can also right-click a `lightning:` link, a selected BOLT11 invoice, or a QR image.
- **Auto-approve zaps** (optional, off by default) — pay zaps without a prompt up to a per-zap limit *and* a daily total you set. Verified zaps only; larger zaps, anything over the daily total, non-zaps, and a locked wallet still ask.
- **On this day** — the foot of the Accounts tab carries a line of history for today's date, from a hand-checked list with an entry for every day of the year, and a button to share it as a note.
- **English and 21 other languages** — US and UK English, Arabic, German, Greek, Spanish, Persian, French, Hebrew, Hindi, Hungarian, Italian, Japanese, Korean, Polish, Brazilian and European Portuguese, Russian, Thai, Turkish, Urdu, and Simplified and Traditional Chinese. Settings → Appearance chooses, and it follows the browser until you do. Arabic, Hebrew, Persian and Urdu read right to left.
- **Twenty themes** — ten drawn for low light and ten for daylight, chosen from a gallery that previews each one live and set per account. Each has its own typeface, textures and balance animation, one switch turns the animation off, and special editions are worn only for a few weeks of the year. Acknowledgments below says what each one is a tribute to.
- **Help & guides** — a built-in guide page, one click from the top bar, walks through accounts, how sites remember who you are, switching accounts, the client families, and the wallet.

</details>

## Install

The easiest way is the **[Chrome Web Store](https://chromewebstore.google.com/detail/sidecar-a-classy-nostr-si/moimlikilhheabdafocpmneehpblhiln)** — open the link and click **Add to Chrome**. Works in Chrome, Brave, and Edge. On Firefox, install it from **[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/sidecar-a-classy-nostr-signer/)**. Both update automatically.

Prefer not to use the Chrome Web Store? Each release is also a zip you can load yourself, though it won’t update on its own.

<details>
<summary><strong>Advanced: install from this release zip</strong></summary>

For advanced users who'd rather not use the Chrome Web Store: every tagged version is published as a **[GitHub Release](https://github.com/dmnyc/sidecar/releases)** with a ready-to-load zip attached — the exact same build submitted to the Chrome Web Store, so you can inspect it before installing.

1. **Download the zip.** Grab `sidecar-X.Y.Z-chrome.zip` from the **[latest release](https://github.com/dmnyc/sidecar/releases/latest)**, then unzip it — you'll get a folder containing `manifest.json`.

2. **Open the extensions page** in a Chromium browser:
   - Chrome / Brave: visit `chrome://extensions`
   - Edge: visit `edge://extensions`

3. **Enable Developer mode** (toggle in the top-right on Chrome/Brave, left sidebar on Edge).

4. **Click "Load unpacked"** and select the unzipped folder (the one containing `manifest.json`).

5. **Pin it (optional).** Click the puzzle-piece toolbar icon and pin Sidecar so its icon is always visible.

6. **Open the side panel.** Click the Sidecar toolbar icon. On first run you'll set a PIN, then add an account (generate a new key or import an existing `nsec`).

**Updating:** release zips don't auto-update — watch the **[releases page](https://github.com/dmnyc/sidecar/releases)** for a new version, download it, and repeat steps 1 and 4 (removing the old unpacked folder first, or pointing "Load unpacked" at the new one, is fine either way). If you'd rather updates happen automatically, use the Chrome Web Store install instead.

</details>

To read the code, change it or run the latest version, load Sidecar straight from the repository. There’s nothing to build.

<details>
<summary><strong>From source (unpacked / developer build)</strong></summary>

Sidecar has **no build step** — it's plain JavaScript loaded directly. To run it from source:

1. **Get the code.**
   ```sh
   git clone https://github.com/dmnyc/sidecar.git
   ```
   (or download the ZIP from GitHub and unzip it).

2. **Open the extensions page** in a Chromium browser:
   - Chrome / Brave: visit `chrome://extensions`
   - Edge: visit `edge://extensions`

3. **Enable Developer mode** (toggle in the top-right on Chrome/Brave, left sidebar on Edge).

4. **Click "Load unpacked"** and select the `sidecar` folder (the one containing `manifest.json`).

5. **Pin it (optional).** Click the puzzle-piece toolbar icon and pin Sidecar so its icon is always visible.

6. **Open the side panel.** Click the Sidecar toolbar icon. On first run you'll set a PIN, then add an account (generate a new key or import an existing `nsec`).

7. **Use it on a Nostr site.** Open any NIP-07 client (e.g. [Jumble](https://jumble.social), [Coracle](https://coracle.social), [noStrudel](https://nostrudel.ninja)) and choose "log in with extension" — Sidecar will prompt you to approve.

</details>

Sidecar runs in the Firefox sidebar, with the same signer and wallet. Here’s how to install and open it, and two settings to know about.

<details>
<summary><strong>Firefox</strong></summary>

Sidecar runs on Firefox **128 and later** — the same signer, wallet, and approval flow as Chrome, in the sidebar instead of the side panel.

Install it from **[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/sidecar-a-classy-nostr-signer/)**, which signs it and keeps it up to date. Each GitHub release also carries the same signed build as `sidecar-X.Y.Z-firefox.xpi`, which installs like any add-on when you open it in Firefox.

Then **open the sidebar** (View → Sidebar → Sidecar, or click the Sidecar toolbar button). On first run you'll set a PIN, then add an account, and you use it on a Nostr site the same way as on Chrome.

Two Firefox specifics: extensions stay off in private windows unless you allow them (Manage Extensions → Sidecar → Run in Private Windows), and Sidecar needs the site access it asks for at install — if you declined that, the panel shows a one-click **Grant access** banner until it's restored.

> **Developers:** to load Sidecar unpacked on Firefox, visit `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `manifest.json`. Temporary add-ons are removed when Firefox quits.

**Updating:** Chrome Web Store and Firefox Add-ons installs update automatically. On Chrome you can also trigger a check from **Settings → Updates** or the About dialog (Firefox manages updates on its own). For a source build, pull the latest code (`git pull`), then return to the extensions page and click the **reload** (↻) icon on the Sidecar card. Reloading is required after changing `background.js` or any provider script.

</details>

Sidecar isn’t available for Safari. Here’s what stands in the way.

<details>
<summary><strong>Safari</strong></summary>

Not supported, and the blocker is narrower than people expect: Safari implements
neither side-UI API, so there is nowhere for Sidecar to live. The toolbar popup it
would have to use is dismissed the moment focus leaves it, which takes the
composer, the wallet and any payment in flight with it. The signer mechanism
itself would work fine. Reasoning, compatibility table and what would change the
answer: [BROWSER_PARITY.md](BROWSER_PARITY.md#safari--asked-for-often-blocked-on-one-thing).

</details>

For developers: show the exact commit you’re running in the About dialog.

<details>
<summary><strong>Build version stamp (optional)</strong></summary>

The About dialog shows a version + git commit read from `version.js` (gitignored, generated). A `post-commit` hook keeps it current automatically — install it once with:

```sh
printf '#!/usr/bin/env bash\nexec "$(git rev-parse --show-toplevel)/scripts/stamp-version.sh" >/dev/null 2>&1 || true\n' > .git/hooks/post-commit
chmod +x .git/hooks/post-commit
```

Or regenerate it manually any time:

```sh
./scripts/stamp-version.sh
```

</details>

## Architecture

Plain JavaScript with no build step. A service worker holds the keystore and routes every request, a content script bridges `window.nostr` into the page, and the side panel, the approval prompt and a few standalone pages are ordinary HTML. Decrypted private keys live only in the worker’s memory, and are cleared when it idles.

<details>
<summary><strong>Which file does what</strong></summary>

| Area | Files |
|------|-------|
| Service worker (RPC router, permissions, prompt orchestration, auto-lock) | `background.js` |
| Page bridge / provider | `content.js`, `nostr-provider.js` |
| Crypto & keystore | `crypto.js`, `keystore.js`, `permissions.js`, `signer.js` |
| Approval prompt | `prompt.html`, `prompt.js` |
| Side panel UI | `sidepanel.html`, `sidepanel.js`, `styles.css`, `fonts.css` |
| Standalone pages | `welcome.html`/`welcome.js` (first run), `site-links.js` (links to the Nostr apps and wallets lists on sidecar.top), `help.html`/`help.js`/`help.css` (help & guides), `dice.html`/`dice.js`/`dice.css`/`dice-entropy.js` (a key from dice or coins), `compose.html` (the full-size composer), `reply-overlay.html` (Reply with Sidecar over a page), `highlight.html` (Highlight with Sidecar), `thread.html` (a web comment and its replies), `watch.html` (Watch in a tab) |
| Lightning (NWC / NIP-47) | `nwc-client.js`, `wallet-budgets.js` |
| Workers (off the panel's thread) | `nip49-worker.js` (scrypt for encrypted key export), `pow-worker.js` (NIP-13 mining) |
| Vendored | `nostr-tools.js`, `nip49.js` (encrypted key export), `nip06.js` (recovery words), `qrcode-generator.js` (receive QR), `jsqr.js` (scan QR to pay), `emoji-data.js` (reaction picker), `fonts/` (sixteen faces, mostly SIL OFL, three under their own licenses, credited under Acknowledgments). Provenance and hashes for every bundle are in [`VENDOR.md`](VENDOR.md) |
| Generated | `version.js` (build stamp), `scripts/stamp-version.sh` |

Decrypted private keys live only in the service worker's in-memory map. If the worker
is killed (MV3 idles after ~30s), that map is cleared and the keystore re-locks.

</details>

## Nostr protocol support

Sidecar signs whatever event a connected site asks for via NIP-07, so in principle it can sign any kind. Beyond that it has dedicated, named support for 41 NIPs and one Blossom convention. Between them they cover signing and identity, relays and relay lists, notes, articles, replies, comments and reactions, polls, statuses and lists, live streams, zaps and the Lightning wallet, encrypted private lists and backups, and media uploads. The table says what each one is used for.

<details>
<summary><strong>Every NIP, and what it is used for</strong></summary>

| NIP | Title | Used for |
|-----|-------|----------|
| [01](https://nips.nostr.com/1) | Basic protocol flow | Core event/profile handling (kind:0, kind:1) |
| [02](https://nips.nostr.com/2) | Follow List | Follow count, following and unfollowing from search and the profile card, recovering a wiped follow list |
| [04](https://nips.nostr.com/4) | Encrypted Direct Messages (legacy) | `nip04.encrypt`/`.decrypt` NIP-07 methods; reading legacy private lists and wallet backups |
| [05](https://nips.nostr.com/5) | Mapping Nostr keys to DNS identifiers | Verifying a profile's NIP-05 against its `/.well-known/nostr.json` |
| [06](https://nips.nostr.com/6) | Basic key derivation from mnemonic seed phrase | A key from dice rolls or coin flips as 24 recovery words, and importing recovery words |
| [07](https://nips.nostr.com/7) | `window.nostr` capability | The signer interface itself |
| [09](https://nips.nostr.com/9) | Event Deletion Request | Recognized and flagged in the signing prompt |
| [10](https://nips.nostr.com/10) | Text Notes and Threads | Reply and mention recognition in notifications, and the `e` and `p` tags, with relay hints, on the replies you write |
| [11](https://nips.nostr.com/11) | Relay Information Document | Relay icons and health verdicts in the relay editor |
| [13](https://nips.nostr.com/13) | Proof of Work | Optional mined nonce on the notes you post, per account, at 16/18/20/22 bits |
| [18](https://nips.nostr.com/18) | Reposts | Repost and quote-repost recognition |
| [19](https://nips.nostr.com/19) | bech32-encoded entities | npub/nsec/note/nevent/naddr encode & decode throughout |
| [21](https://nips.nostr.com/21) | `nostr:` URI scheme | Mention/embed rendering in the composer |
| [22](https://nips.nostr.com/22) | Comment | Commenting on any web page or music track, replying to articles and recipes, and replying to those comments from notifications |
| [23](https://nips.nostr.com/23) | Long-form Content | Writing, publishing and editing articles and recipes (kind:30023), and listing your own under Reads |
| [24](https://nips.nostr.com/24) | Extra metadata fields and tags | Hashtags written as `t` tags |
| [25](https://nips.nostr.com/25) | Reactions | Reacting to notifications and stream chat, and reaction notifications |
| [27](https://nips.nostr.com/27) | Text Note References | Inline `nostr:` mention rendering |
| [30](https://nips.nostr.com/30) | Custom Emoji | Showing `:shortcode:` reactions as their pictures |
| [31](https://nips.nostr.com/31) | Dealing with unknown event kinds | An `alt` line on highlights, for clients that don't know the kind |
| [37](https://nips.nostr.com/37) | Draft Events | Saving a draft to your private relays as an encrypted kind:31234 event, and opening drafts other clients left there |
| [38](https://nips.nostr.com/38) | User Statuses | Setting, showing and clearing your own kind:30315 status, and, if you turn it on, a status for what you are playing in Music and Radio |
| [40](https://nips.nostr.com/40) | Expiration Timestamp | Drafts saved to your relays, and the status for what you are playing, expire on their own |
| [42](https://nips.nostr.com/42) | Authentication of clients to relays | Relay AUTH challenges answered for the account's own relays, for reads as well as writes |
| [44](https://nips.nostr.com/44) | Encrypted Payloads (Versioned) | `nip44.encrypt`/`.decrypt` NIP-07 methods; preferred encryption for the wallet backup and private lists |
| [47](https://nips.nostr.com/47) | Nostr Wallet Connect | The built-in Lightning wallet |
| [49](https://nips.nostr.com/49) | Private Key Encryption (`ncryptsec`) | Password-encrypted key import/export |
| [50](https://nips.nostr.com/50) | Search Capability | Name search beyond your follows, asked of a search relay you choose (Brainstorm by default) |
| [51](https://nips.nostr.com/51) | Lists | Mute list handling, muting a person, note or thread from a notification into the private part of kind:10000; bookmarking a note to your kind:10003 list; your search relay list (kind:10007); recovering wiped lists |
| [53](https://nips.nostr.com/53) | Live Activities | Browsing live, upcoming and past streams and audio rooms (kind:30311), and stream chat (kind:1311) in the panel and in Watch in a tab |
| [57](https://nips.nostr.com/57) | Lightning Zaps | Zap notifications, automatic zaps, zapping a stream, a music track or a comment, verified stream zap totals, and a stream's zaps in its chat |
| [62](https://nips.nostr.com/62) | Request to Vanish | Recognized and flagged in the signing prompt |
| [65](https://nips.nostr.com/65) | Relay List Metadata | Outbox relay list editor |
| [73](https://nips.nostr.com/73) | External Content IDs | The `web` target a page comment is scoped to |
| [78](https://nips.nostr.com/78) | Application-specific Data | Encrypted wallet connection backup, settings that follow you to another browser, and favorite streams, songs and stations |
| [84](https://nips.nostr.com/84) | Highlights | Highlighting a passage on any web page (kind:9802), sourced to that page |
| [85](https://nips.nostr.com/85) | Trusted Assertions | Reading a web-of-trust service's kind:10040 provider list on the signing card, and warning before it is emptied |
| [88](https://nips.nostr.com/88) | Polls | Posting a poll (kind:1068), and counting the votes (kind:1018) on your own |
| [89](https://nips.nostr.com/89) | Recommended Application Handlers | `client` tag on posts |
| [92](https://nips.nostr.com/92) | Media Attachments | `imeta` tags on pictures: type, hash, size, alt text and an optional BlurHash |
| [98](https://nips.nostr.com/98) | HTTP Auth | Upload auth for Blossom and nostr.build, and showing where a site's login signature is going |
| [Blossom](https://github.com/hzrd149/blossom) (BUD-02) | Blob upload | Media uploads to a user's own Blossom servers, from their kind:10063 list |

</details>

## Acknowledgments

- Inspired by [Nostr Build Shack](https://apps.apple.com/us/app/nostr-build-shack/id6752591477) by [Fishcake](https://github.com/fishcakeday) and [Clave](https://github.com/DocNR/clave) by [Doc](https://github.com/DocNR)
- Standing on the shoulders of [nos2x](https://github.com/fiatjaf/nos2x) by [fiatjaf](https://github.com/fiatjaf), [Alby](https://github.com/getAlby/lightning-browser-extension) extension, and [Amber](https://github.com/greenart7c3/Amber) by [greenart7c3](https://github.com/greenart7c3) — the OG reliable signers most of Nostr grew up with
- Global name search runs by default on [Brainstorm](https://brainstorm.world)'s search relay, which ranks people by trust scores built from your own connections
- A key from dice or coins follows the design in [Nostr WoT](https://github.com/nostr-wot), the Nostr signer and wallet extension by [Leon Acosta](https://github.com/leonacostaok), and derives its words the way [SeedSigner](https://seedsigner.com) does for dice, so they can be checked there. Sidecar’s version is written from that design, not from its code
- The spam check in the notification bell and in a stream's chat is [nspam](https://huggingface.co/barrydeen/nspam) by [Barry Deen](https://github.com/barrydeen), an open model trained on Nostr reply spam (MIT). Sidecar runs it on your own computer, and only on messages from people outside your network

Most of the themes honor a place, a craft or a moment in design history. Here are the stories behind them.

<details>
<summary><strong>The themes, and what each is a tribute to</strong></summary>

- The Bauhaus theme is a tribute to the [Bauhaus school](https://en.wikipedia.org/wiki/Bauhaus) (1919–1933) — its principles of geometric clarity, primary color, and type as architecture echo in the author's own logo at [dmnyc.net](https://dmnyc.net)
- The Nixie theme is a tribute to the [nixie tube](https://en.wikipedia.org/wiki/Nixie_tube), the cold-cathode readout of mid-century instrument panels — neon-orange numerals behind a wire mesh, and cold steel around them
- The Metropolis theme is a tribute to [Fritz Lang's *Metropolis*](https://en.wikipedia.org/wiki/Metropolis_(1927_film)) (1927) — deco geometry taken down to the machine floor, soot and tarnished brass under shafts of light, and a balance that strikes white and cools into metal
- The Brownstone theme is a tribute to New York’s sandstone rowhouse facades — broad masonry courses, recessed floral carvings, and layered molding in warm evening light, with brass hardware and Caslon lettering
- The Werkstätte theme is a tribute to the [Wiener Werkstätte](https://en.wikipedia.org/wiki/Wiener_Werkst%C3%A4tte) (1903–1932), the Viennese design workshop founded by Josef Hoffmann and Koloman Moser out of the [Vienna Secession](https://en.wikipedia.org/wiki/Vienna_Secession) — black and white, the square as an ornament in its own right, and gold used as an applied material rather than as ink. The field is Hoffmann's *Gitterwerk*, the lattice of little squares that earned him the nickname Quadratl-Hoffmann
- The Wabi-sabi theme is a tribute to [wabi-sabi](https://en.wikipedia.org/wiki/Wabi-sabi), the Japanese aesthetic of the imperfect and impermanent, and to [kintsugi](https://en.wikipedia.org/wiki/Kintsugi), the art of mending broken pottery with gold-dusted lacquer so the repair becomes part of the object's history rather than something hidden
- The Ukiyo-e theme is a tribute to [ukiyo-e](https://en.wikipedia.org/wiki/Ukiyo-e), the Edo-period woodblock prints of Hokusai and Hiroshige — a sky graded from pale blue to a yellow horizon under a band of Prussian blue, and the yellow-green of Hokusai's cliffs — with the traditional *seigaiha* wave pattern as its field
- The Constellation theme is a tribute to the engraved [star atlas](https://en.wikipedia.org/wiki/Star_atlas) — gold printed from copper onto black paper, the sky drawn from real star positions as the engravers drew it, showing the season's evening sky on one of four plates
- The Mycelium theme is a tribute to [mycelium](https://en.wikipedia.org/wiki/Mycelium), the fungal network that runs under a forest floor and links the trees above it with no center to run it from, which is why it keeps turning up as a picture of decentralized networks like Bitcoin and Nostr — a sepia pen drawing of strands fusing into cells over graded loam, with moss, eucalyptus and the fly agaric's red
- The Ben Day theme is a tribute to the [Ben-Day dot](https://en.wikipedia.org/wiki/Ben_Day_process), the printing process that gave the comic books of the 1930s and 40s their color — four inks on newsprint, black keylines, speech balloons, a balance that bursts through a starburst, and a ZAP! when a payment lands
- The Jazz Age theme is a tribute to the music of the 1920s bandstand — a piano keyboard along the top of the frame, stage lights crossing a black floor, and the balance written on a staff, each figure played in when a payment lands
- The Departures theme is a tribute to the split-flap departures board, the Solari design of 1956 that hung in stations and airports for half a century — every figure on its own flap, destinations on wide flaps, and yellow for the platform numbers, the new balance clattering over one flap at a time
- The Turnstile theme is a tribute to the first subway stations under Manhattan (1904) and the porcelain-enamel signs that followed them — white glazed tile in running bond, station names set in mosaic on tablets framed in glazed tile, each view in its own station’s colors so you know your stop, a frieze of tesserae along the wall, and enamel signs for everything you press
- The Sleepy Hollow theme, a special edition worn only while its season lasts, is a tribute to Washington Irving's *The Legend of Sleepy Hollow* (1820) and the engravings that illustrated it — the Hollow at night in silhouette, a harvest moon behind the bare limbs of the great tulip tree, the old Dutch church on its knoll, the bridge over the brook, and the Horseman riding the ridge with his pumpkin alight
- The Phantom Bouquet theme, the special edition that follows it, is a tribute to the Victorian phantom bouquet, an arrangement of skeleton leaves under a glass dome. A phantom leaf is a leaf with everything but its veins taken away: it was soaked in rainwater for weeks until the soft tissue rotted, the pulp was brushed off to leave the lace of veins, and the skeleton was bleached ivory, dried flat between papers, and sometimes dyed — ivory skeleton leaves of maple, oak and four companions lying on linen, with madder, ochre, rust, olive and plum among them, falling slowly down the lock screen
- The Aurora Borealis theme, a special edition worn from December 7 through January 17, pairs diffuse green and violet aurora curtains with snow-covered terrain and a reflective fjord. The original scene is rendered procedurally by `scripts/gen-borealis.py` into two AVIF compositions; no photograph is embedded. Reading views keep a darker still backdrop; the brighter lock screen adds a slow aurora shimmer through emission masks with corresponding rippled light on the water while mountains stay fixed. Wallet digits blend mint into violet above softly blurred, broken water reflections. On balance updates, the ripples ease to rest after 3.2 seconds. The theme uses the already-bundled Josefin Sans display face with Manrope interface text, adding no font files. Both system and app reduced-motion settings stop the motion.

</details>

Sidecar also relies on open data, open-source software, public-domain music and the people who share them. Here are the credits and licenses.

<details>
<summary><strong>Emoji, star data, music, translations, video and fonts</strong></summary>

- **Emoji** — the picker's table is built from [unicode-emoji-json](https://github.com/muan/unicode-emoji-json) by [muan](https://github.com/muan) for the characters, names and groups, joined with search keywords from [emojibase](https://github.com/milesj/emojibase) by [Miles Johnson](https://github.com/milesj), which carries the [CLDR](https://cldr.unicode.org/) annotation keywords defined in [UTS #35](http://unicode.org/reports/tr35/tr35-general.html#Annotations). Both MIT. Those keywords are why searching "happy" or "scared" finds anything: emoji names describe the picture rather than the feeling, so the vocabulary for what they mean is Unicode's, not ours.
- **Star data** — Constellation's charts are drawn from the star positions, magnitudes and constellation figures published by [d3-celestial](https://github.com/ofrohn/d3-celestial) by [Olaf Frohn](https://github.com/ofrohn) (BSD-3-Clause), which derives them from ESA's [Hipparcos catalogue](https://en.wikipedia.org/wiki/Hipparcos). The full notice is in `NOTICE`
- **Music** — somewhere in Sidecar, if you know where to look, Scott Joplin’s *The Strenuous Life* (1902), a ragtime two-step, is playing in two voices. The score comes from the [Mutopia Project](https://www.mutopiaproject.org/) engraving by Benjamin Bloomfield, and the composition and the engraving are both public domain
- **Translations** — the Arabic translation was reviewed by [tkhumush](https://github.com/tkhumush) ([on Nostr](https://jumble.social/users/npub1nje4ghpkjsxe5thcd4gdt3agl2usxyxv3xxyx39ul3xgytl5009q87l02j)), who corrected its security wording and set its terms. The Italian translation was reviewed by [keithmeola](https://github.com/keithmeola) ([on Nostr](https://jumble.social/users/npub1ygzsm5m9ndtgch9n22cwsx2clwvxhk2pqvdfp36t5lmdyjqvz84qkca2m5)).
- **Video** — live streams play with [hls.js](https://github.com/video-dev/hls.js) by the video-dev contributors, bundled unmodified under the Apache License 2.0.
- **Fonts** — nearly every bundled face is under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL), with its license text in `fonts/`: Manrope for the UI, Oswald as Nixie's fallback, and Playfair Display, Libre Caslon Text with Libre Caslon Display (Brownstone), Bitter (fallback), Cinzel, Jost, EB Garamond, Josefin Sans, Rowdies, Limelight, Special Elite, Pinyon Script, Noto Serif Display (Film Noir), Yuji Syuku (Wabi-sabi), Kaisei Decol (Ukiyo-e), Cormorant Garamond (Constellation), Fraunces (Mycelium), Bangers with Comic Neue (Ben Day) and Fascinate with Federo (Jazz Age), Barlow Condensed (Departures), Pathway Gothic One with Archivo and Crimson Pro (Turnstile), IM FELL English SC (Sleepy Hollow) and Sorts Mill Goudy (Phantom Bouquet) as the themes' display faces. Werkstätte is set in **Syncopate** (Astigmatic), under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) rather than the OFL, with its license text in [`fonts/LICENSE-Syncopate.txt`](fonts/LICENSE-Syncopate.txt). The one exception is Cast Iron's **Impressed Metal** (GemFonts, 1998), which is freeware rather than OFL and carries its own license record in [`fonts/LICENSE-ImpressedMetal.txt`](fonts/LICENSE-ImpressedMetal.txt). The Nixie theme is set in **Nixie Gothic**, a patched build of [Routed Gothic](https://webonastick.com/fonts/routed-gothic/) by Darren Embry — renamed per the OFL's reserved-name rule, with the modifications documented in [`fonts/OFL-NixieGothic.md`](fonts/OFL-NixieGothic.md). Routed Gothic itself is a digitization of the mid-century Leroy-style lettering that engraved the instrument panels this theme is about.

</details>

## Author

- Created by The Daniel 🖖
- Mixed with Claude, GLM, Astra, and Gemini 🍸

## License

MIT. Bundled fonts are licensed under the SIL Open Font License (see `fonts/`).
The `qrious` QR library is bundled for the wallet's receive flow.

---

> “If it’s a class war, you should be a classy warrior.” — Mos Def
