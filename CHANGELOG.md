# Changelog

All notable changes to Sidecar. This project follows [Keep a Changelog](https://keepachangelog.com/)
and [Semantic Versioning](https://semver.org/).

Release practice: the panel's update card and Settings → Updates open this version's notes on
https://sidecar.top/releases, which reads them from the GitHub release. Publish the GitHub
release before either store ships the version. The newest heading is
always a shipped release: work in progress gets an `## [Unreleased]` heading only while it
has entries, and that heading becomes the version heading when the release is cut.

## [Unreleased]

### Added
- **Pasted picture links are attached for you.** Paste a picture or video link at the end of a note and it goes straight to your attachments, ready for alt text or Memeify. “Keep pasted link” puts it back as text. A link on its own line higher up gets a button to attach it, in Preview too. Turn it off in Settings, under Posting.

### Fixed
- **A private key or wallet connection can’t slip into a post.** Sidecar refuses one pasted or dropped while you write, in the panel and the full-size composer, and stops a post, comment or profile that holds one before it is signed.
- **No more extra blank line in pasted notes.** Some apps copy an invisible line separator beside an ordinary line break. The composer showed one blank line, and the preview two. Pasted text now has the lines you see, and drafts that hold the separators are corrected when you open them.
- **Name search recovers by itself, and says when it can’t.** In the @ list and the search box, a connection that went quiet could hide the list for half a minute. Sidecar now drops it after two seconds and asks again on a new one. When a search fails, it says so, and the next letter you type tries again.
- **Name search shows only names that match.** Results that share nothing with what you typed are left out, and a line says when no one is found. Accents and punctuation don’t matter.
- **People you opened lately are suggested.** Look at a profile in the panel, and you can tag that person by typing part of their name. The list is kept for each account on your device, until you close the browser.
- **The @ list comes back with you.** Click back into the note after an unfinished @name, and the suggestions open again.
- **Writing a picture description no longer jumps to the top of the page.** In the full-size composer, each autosave could scroll the description out of sight, and so could reordering pictures.

## [1.22.3] — 2026-12-30

### Added
- **Quote with Sidecar.** Under Reply with Sidecar in the right-click menu: it opens a new note with that post attached, over the page or in the side panel, whichever you chose for replies.
- **Switch between a reply and a quote.** Tap Quote instead or Reply instead under the post to change one into the other, on any reply or quote. Your text, pictures and content warning stay.
- **Say thanks for a zap.** Zaps in the bell have a heart now: pick an emoji and the person who zapped you gets it as a reaction, like any other. Not on anonymous zaps.

### Changed
- **A verified badge for confirmed Nostr addresses.** Once a domain confirms an address (NIP-05), a badge in your theme’s accent color follows it, where a green check did.
- **A calm card for secrets in your messages.** Apps open your messages when you sign in, and some hold a wallet connection or a key. Sidecar still asks before a site reads one, without the red warning. Red now means the key is to one of your own accounts here. (As in Coaster.)
- **Approval cards are easier to read.** The account is left-aligned, in the same font in every theme. Every red warning has one simpler design: a red line at the side and a single “I understand” button. A message that holds a secret shows an icon for what it is, and who it is with.
- **The card after an update stays on one line.** Its link is now “What’s new”, and the text beside it is shorter in the languages that wrapped.
- **A tidier Send sheet.** The field keeps its label and takes one line, so a pasted invoice no longer fills the sheet. The comment appears once there is someone to pay, and its box grows as you write. (As in Coaster.)
- **Send and Receive stay in reach.** Scroll down the Wallet tab, and the small balance at the top has the eye, Send and Receive beside it, like the row on your account card. (As in Coaster.)
- **Balances always fit on one line.** One too long is shortened, as 1.23M, and never rounded up. The whole amount shows when you point at it.

### Fixed
- **Recipe and article drafts from Zap Cooking show in Saved drafts.** They were counted as kinds Sidecar doesn’t draft. They open in the recipe or article form now, and the cloud on your own saves them to your relays in Zap Cooking’s format. Details only Zap Cooking uses stay in the draft, and one that updates a recipe you already published says to finish it there.
- **Room above the relay list on your Profile tab.** The line saying where the list came from sat against the box.
- **A wallet connection is no longer called a private key.** Some apps write the connection’s own key as an nsec, and the card took it for yours.
- **The panel works better from the keyboard.** An approval takes focus when it appears, so Tab goes to its buttons and not to the panel behind it. Escape closes a sheet, and Tab stays inside it.
- **A new note is ready to type in.** The cursor is there when the note opens, after a mention or above a quoted post.
- **Sidecar says so when something didn’t work.** If a lock, a setting or an action in the panel fails, it tells you, and shows what is really set.
- **Pasting text into an amount.** An amount like 5,000 or 21 sats pastes as before. A line of text with a number in it no longer turns into an amount.
- **The wallet’s row on your account card** is there as soon as the panel opens, not a moment later.

### Removed
- **Developer tools: Reply to any event.** Paste a link to the post into a note and tap Reply instead. The kind selector still sends a reply as kind 1 or 1111.

## [1.22.2] — 2026-12-27

### Added
- **Nostr addresses in search and when you tag someone.** Each person’s address (NIP-05) shows under their name, with a check and the domain’s icon once the domain confirms it.

### Changed
- **Every QR code is the same size, with a brightness slider and a button that enlarges it.** The brightness you pick is kept on this device. (As in Coaster.)
- **Fewer check marks on the active account.** Its outline already says which one it is, and its Lightning address and wallet backup say so in words. In Overview, the domain’s icon stands for a confirmed Nostr address, with a check where the domain has none.
- **Upload stripes cover only the lower third of a picture,** so you can still see it.
- **People in your network come first when you tag someone,** and are marked, as in the panel’s search.
- **Address checks no longer follow redirects,** as NIP-05 asks. An address whose domain redirects can’t be confirmed until its owner fixes that.

### Removed
- **nostr.bitcoiner.social is no longer suggested,** to new accounts or in Profile. It stopped answering. If it’s on your list, it stays until you remove it.

### Fixed
- **The domain’s icon beside a confirmed address** shows in Chrome.
- **Tagging in the full-size composer finds everyone the panel’s search does.** It looked for your follow list and your search relays on Settings’ relays only, and now asks the relays your account lists too.

## [1.22.1] — 2026-12-26

### Added
- **Meet Coaster,** Sidecar’s lighter sibling: a simple Nostr signer, out now. A card on the Accounts tab introduces it once.
- **A link in a quoted note shows as a card,** with the page’s title, description and picture, in the Quoting block and in Preview.
- **A larger full-size composer.** Four arrows in its corner make the card wider and taller, and back. It stays as you leave it, and settings sync carries it to your other browsers.

### Changed
- **Your balance, Send and Receive on the active account,** with its Overview attached below, folding as before. This replaces the optional balance row in Overview. Turn it off in Settings → Wallet & payments.
- **Overview keeps itself up to date.** It refreshes when you open it, and every five minutes while it is open, so its refresh button is gone. Full profile sits opposite its title, folded or open. Its Wallet row now says only whether the wallet is backed up to your relays. Each figure pulses in its place until it arrives, and none waits for another. Profile and the counts elsewhere load with the same pulse.
- **Manage wallet, on the Wallet tab.** One row below your transactions says whether the wallet is backed up. Behind it: back up, restore, export and disconnect. (As in Coaster.)
- **A button for the balance’s units.** Two arrows in the corner of the wallet card switch between sats, BTC and your currency, as tapping the figure does.
- **An orange slice on your Lightning address’s QR code,** wherever Sidecar shows one. Invoice codes stay plain, since they hold more. (As in Coaster.)
- **A shorter update card.** The link to what’s new sits beside the version you came from.
- **Drafts on your relays open faster the second time.** Each one is decrypted once until Sidecar locks or you switch accounts, not on every check.
- **Reply and Zap are outlines in Notifications until you use them,** then fill in, as the heart does. The screen draws one lightning bolt throughout, and Reply on the thread page is an outline too.
- **A finer lightning strike on zaps.** The bolt is thinner and paler, with a softer flash and glow, in the panel and over web pages.
- **Video moves between the panel and a tab without a break.** One plays on until the other is ready, and the volume goes with it.
- **The send countdown has its own button beside Post.** A clock shows how long you have to cancel, and a tap changes the time or turns it off. It was in the composer’s … menu.
- **Sensitive and proof-of-work pills stay on one line.** Where there isn’t room, they fold to their icons.
- **The character count sits at the end of the Write and Preview row,** in the panel and the full-size composer, instead of beside or above Post. It is just the number.
- **The floating Post bar shows whole pictures.** When some don’t fit, the last one counts the rest. Post is wider, and the bar keeps to one row in a narrow window.
- **A quieter lock screen.** “Enter your PIN to unlock” is gone, since the field already asks for it. The screen still says when an update or closing your browser locked Sidecar.
- **Release notes are on sidecar.top.** The update card and Settings open this version’s notes there, with earlier versions below, and the guide no longer carries a copy.
- **The composer opens where you last chose.** The corner button that moves a note to a tab, and the one that brings it back, now decide where the next one opens. They replace the “Always use the full-size composer” switches, and your choice carries over.
- **The full-size composer counts down along a bar.** It fills the space beside Cancel and Post now, and the note gets the room the ring took.

### Removed
- **The pinned balance bar.** The active account shows your balance, Send and Receive.

### Fixed
- **“Payment received” waits for the payment.** With some wallets, Receive and Withdraw could say it as soon as the invoice was made.
- **A poll with a custom end date opens again** from its draft, with its date. It would not open before.
- **Every picture and video loses its location and camera details before upload,** as JPEGs already did: PNG, WebP, AVIF, GIF, MP4, MOV and WebM. They look and play as before.
- **A wallet that doesn’t answer is no longer called a failed payment.** Sidecar asks it what became of the payment, and if it can’t say, tells you to check its history before you try again.
- **A double click can’t confirm a large send.**
- **Changing accounts from an approval card ends every 30-minute window,** as switching in the panel does.
- **Only a wrong PIN counts toward the limit.** Any other trouble unlocking is said as what it is.
- **Removing the active account moves you to the first one in your list,** in the order you dragged them into. It used to go to the one added first.
- **Approval cards load a note’s pictures when you ask.** Tap Show image or Show video; a link stays a link.
- **Starting with Rizful says you need an email address.**
- **Sites can name Sidecar at sign-in** even when another wallet is installed beside it.
- **Aurora Borealis keeps its scale in the panel.** Its peaks and curtains were squeezed narrow there. The panel now shows part of the scene a tab does, at the same size. Each time it opens or locks, it looks at a different part.
- **Aurora Borealis: Bitcoin only matches the balance.** The wallet card keeps its height, and the figure has its reflection.
- **The alt text field opens fully in view.** On a long note it could open under the full-size composer’s floating Post bar, or cut off at the bottom of the panel. Both now scroll to it, and its hint is shorter.
- **Video moves between the panel and a tab while Sidecar is locked.** Watch in a tab did nothing on the lock screen, and Watch in the panel waited for your PIN before the video came back.

## [1.22.0] — 2026-12-24

### Added
- **More options in the composer.** One … button holds the settings for a post: Mark as sensitive, Proof of work and Send countdown. In the panel it also opens the full-size composer for polls, articles and recipes. What is on shows as a pill with an × to turn it off, and a dot on the button.
- **Mark a post as sensitive.** Notes, replies and polls can go out with a content warning (NIP-36), so apps can hide them until someone chooses to look. The mark stays with a draft, on your relays too.
- **Adjust in Memeify,** in place of Color, matching Zap Cooking’s composer: brightness, contrast, saturation, warmth, vignette and sharpness, one-tap B&W and Invert, and the four sepia tones at a strength you pick. Double-click a slider to reset it. Pictures edited in the old Color tab keep their look.
- **Expand Memeify from the panel.** A button in its corner moves the picture to the full-size composer with your edits, applied or not.
- **Replace an article’s or recipe’s cover** with a button, or by dropping a new picture on it, and see the upload’s progress.
- **Show or hide pictures on zaps.** Settings → Wallet & payments → Zap pictures, on by default, turns off the profile pictures in the wallet’s history.
- **Your balance in Overview.** An optional row under Wallet, off by default. It follows Hide balances and steps aside while the balance is pinned.
- **Your balance on the Send sheet,** in sats, under its title. It follows Hide balances.

### Changed
- **The Nostr apps and wallets lists are on sidecar.top,** in the language you use in Sidecar, with a search for apps. Explore apps and Browse wallets open them there, so a listing can be added or fixed without waiting for a release. The download is about 0.5 MB smaller.
- **Clearer advice for changing accounts on a site.** Switch to the account there or sign in with it, where Sidecar used to say to sign out first. Some sites only need a reload.
- **A shorter welcome page,** with buttons for finding apps and a wallet.
- **Deletions on a trusted site have a limit.** A trusted site can delete up to 10 things an hour without asking; after that, a card says how many it wants to delete. A Request to Vanish always asks.
- **A plain-http site is its own site,** apart from the https one with the same name, so it has to be allowed again. Pages on your own computer are not affected. Pages with no address of their own can’t ask Sidecar for anything.
- **Allow all shows each event in full** behind Show details. Logins, deletions and events with no text get their own cards.
- **Sidecar asks before a site reads a wallet connection,** including on sites you trust, unless it is the one that site saved itself. Allow it and that site isn’t asked again. A site’s first request gets the same plain card, where it used to get the red warning.
- **Sidecar asks before a site reads a wallet’s recovery phrase.** Some client sites have a Spark wallet built in and keep its phrase encrypted to your account. Spark wallets are not part of Sidecar, but those sites use it to read that phrase back, so a plain card now asks first, on trusted sites too, and Allow covers that one phrase. One in a public note, or going to or coming from someone else, gets the red warning.
- **The clipboard is cleared only when you press the button.** After you copy a key, a card with Clear clipboard stays until you clear it or dismiss it. The timed clear could fail without saying so.
- **Only what you do counts for auto-lock.** Requests a site makes on its own no longer keep Sidecar unlocked.
- **The title of an article or a recipe has a box of its own,** like the other fields.
- **The review countdown in the full-size composer** sits level with Cancel and Post now.
- **A shorter search hint** that fits the bar in every language: “Name, npub, note, or #hashtag”.

### Fixed
- **A double click can’t approve the next card.** Approve waits 0.6 seconds after a card appears or changes.
- **Number fields hold still and read what you type.** The scroll wheel and arrow keys no longer change a budget or an amount, and “5,000” is five thousand, where a budget could be saved as 5.
- **A payment that timed out is never made later,** and the message to the site says to check your wallet before trying again.
- **Forgetting a site takes back everything it was allowed,** for every account: its budget, balance access, always-allow choices and Auto-sign window. Remove from this site does the same for one account.
- **The account you pick to pay from stays picked** when you choose it for all further payments, and the picker works in the approval window as it does in the panel.
- **Sidecar locks when the computer wakes** if it slept past your auto-lock time.
- **Changing your PIN just as Sidecar locks** leaves it properly unlocked.
- **A wallet request is tried again** when the connection to its relay fails, instead of waiting 30 seconds and blaming the wallet.
- **Relay connections no longer pile up.** Ones left half open when you move between streams, threads and searches are closed, and when no relay answers, Sidecar says your connection or browser may be the cause.
- **Quoted notes keep their line breaks** in the composer, and so does the note you are replying to.
- **Activity keeps every entry** when several arrive at once.
- **The approval window opens** when the page’s own window hangs off the edge of the screen.
- **A link to a Settings section opens at its heading,** which could end up above the top of the panel.
- **The poll form no longer shows over Saved drafts** in the full-size composer.
- **Memeify’s Size buttons fill their rows.**
- **“Review before it posts.” is translated** in the review countdown.
- **The Overview’s wallet labels are translated,** and so are the names in a zap’s details.

### Documentation
- **The guide has a section on Memeify,** in the contents, with what it can edit and what each tab does.
- **The privacy policy says how your data is used,** as the Chrome Web Store asks.

## [1.21.1] — 2026-12-22

### Added
- **Watch in a tab.** A button in the player moves the video to a Sidecar tab, in the full-size composer’s card, where the browser’s own controls can go fullscreen and picture-in-picture, which the side panel cannot. A replay or a video picks up where it was, a live stream joins live, a second hand-over plays in the same tab, and Watch in the panel, beside Close, brings the video back to the panel where it was. In Firefox the sidebar player’s fullscreen button opens the tab instead. Music and Radio don’t show the button.
- **The stream’s chat comes along.** A live stream or replay in the tab brings its chat, drawn over the video with avatars and times as in the panel, on a dark wash that deepens under the newest messages: a column at the edge of a wide window, a band across the bottom of a squarer one, and under the video in a tall or narrow one. Reading, sending, replies, reactions and mentions work as in the panel, likely spam folds away as it does there, and Zap and Mute hand over to the panel. The head shows the stream’s zap total and viewers, its LIVE badge sits in the top bar, and the panel’s broadcast icon keeps glowing while the tab plays.
- **Zaps and pictures in stream chat.** Zaps show in a stream’s chat as rows, with the top zappers, in the panel and the tab. Zap is offered only on people whose profile names a lightning address, and a zap row offers to zap its sender back. Pictures show in both chats, at once from you, your follows and your network, and from anyone else after Show image; a picture opens in the lightbox.
- **Search and filters in the stream list.** Live and Favorites have a magnifier at the end of the Now / Replays / Upcoming row that unfolds a search box, and folds it away again when you are done. Music keeps its search and Recent / Following / Releases in view, with genre and length behind a filter button and the jukebox at the end of the row; Radio puts genre and country behind the button and gains + for adding a station. A line says what a filter is showing, with Show all beside it.
- **A reel of film when a stream ends.** A live stream that ends, or stops sending video for 20 seconds, no longer leaves a spinner over a black box: a black-and-white loop runs instead, a 3, 2, 1 leader and then the Sidecar logo, with grain, scratches and a splice, and LIVE says Ended. If the stream picks up again it takes the screen back, and the watch tab runs the same reel.
- **Write in the panel.** The full-size composer has a button beside Close that takes a note or a reply back to the panel’s composer, the same draft, and closes the tab. Polls, articles and recipes stay in the tab, the only place their forms are.
- **The lock screen says when Sidecar has updated.** Until the first unlock after an update, the lock screen and the PIN field on approvals say “Sidecar updated to 1.21.1”.

### Changed
- **The Unlock button joins the PIN field** as an open-lock button at its end, like the stream chat’s Send, and no theme frames that row in a second card.
- **Upcoming and Past fold into Live** as Now, Replays and Upcoming, so the stream list’s tabs are Live, Music and Radio, and Live goes back to the view it was left on. Replays lists only streams with a replay; the ones that ended without one sit behind a row at the end of the list, with a count.
- **A star marks your favorites** on streams, songs and stations alike, where streams had a bookmark and Music and Radio a heart. They are still private lists synced to your account, never your bookmarks or a public like, and streams’ wording follows Music’s: Add to favorites, Favorite streams.
- **One pop-out mark everywhere,** a box with an arrow leaving it. The composer’s Expand, which had corner brackets, wears the player’s, and so do Open in a tab, View in client, View this event and the music player’s link out.
- **The player’s viewer count leads its buttons,** and Watch in a tab sits beside Stop.
- **The search button sits at the end of the tab bar,** and the tabs share their spare width evenly, so the gaps between labels match in every language.
- **@ suggestions find more of the people you follow,** reading their profiles in batches rather than one capped request, and suggest the people in the thread you are replying to.
- **Settings sync waits for you to stop changing things,** 15 seconds without a change, so trying themes in a row sends one copy instead of one per theme.
- **The composer’s quote tile mark is larger and centered** in the full-size composer’s attachment strip and floating bar.
- **The 1.21 strings are translated** into all 21 languages, with Watch in a tab and this release’s new strings.
- **Scruplex leaves the app directory.**

### Fixed
- **The first sign-in after an update waits for your PIN.** An update cuts every open tab off from Sidecar, and the tab told the site “Sidecar was updated — reload this page” two seconds into the PIN card, so the sign-in you then approved went nowhere. A tab now waits for the answer, however long the unlock takes. The update onto 1.21.1 can still show the old message once in a tab that was open before it: reload that tab once. Thanks to `@il_lost_` for reporting it.
- **A draft posted or deleted elsewhere no longer comes back** when an untouched composer closes, hides or unlocks; only an edit not yet saved is written.
- **Deleted relay drafts stay deleted,** and older drafts held by only one relay are read, each relay paging on until it has nothing new.
- **Memeify closes when Sidecar locks,** where it stayed open over the lock screen, and Tab keeps focus inside it.
- **Reply with Sidecar finds the note on a single-note page,** where a right-click on the main note found nothing or the reply below it.
- **The stream box’s fields and buttons show their whole focus ring,** which the list cut off at its edges.
- **The Departures and Turnstile signs stay off the reply overlay** and the watch tab, where there is no background art behind them.
- **YouTube’s newer `?is=` share tracking** is offered for removal like `?si=`.
- **A stream’s chat opens on its newest message** when its first messages come from people Sidecar doesn’t know yet, which the spam check holds back for a moment; it opened on the oldest. It also stays on the newest when the window changes size.
- **The post type selector hides while Saved drafts is open.**
- **Translated labels fit:** the Music filter row’s length menu shrinks instead of pushing the jukebox off the edge, and the Departures lock-screen board’s Track column grows to its word.

## [1.21.0] — 2026-12-18

### Added
- **Music and Radio in the player.** Two new tabs beside Live, Upcoming and Past. **Music** plays Nostr music tracks and releases from Wavlake’s catalog: Recent, Following and Releases, search, genre and length filters, and a jukebox that keeps choosing from the genres you pick, summed up in one pill under the player and remembered as recent genre sets. Comments on a track are tied to the moment you wrote them, and a zap tags the track and its release; the bolt dims when the artist has no lightning address or CLINK offer. **Radio** plays internet stations from the Radio Browser directory, with search, genre and country filters, recently played stations, a box for pasting a stream or `.pls` / `.m3u` link, and the song on air from the stream’s own tags or the station’s Icecast status page. Both keep favorites on your device, or encrypted to your key on your relays with Save to account, share what is playing as a note, set the volume, and keep playing behind the lock. The list closes with “Back to Sidecar panel”, and the player’s close button is a stop mark, since it ends playback.
- **Share what I’m playing.** An opt-in setting publishes what you play in Music and Radio as your NIP-38 music status, beside your general status. It expires when the track would end, and stopping clears it.
- **A Yule log for Christmas week.** From December 18 through Christmas Day, a card on the home screen lights a fire in the player: a crackling hearth on a loop, with the crackle made on your device and quieted by the player’s own mute and volume. The stream icon at the top becomes a flame while it burns.
- **Settings that follow you to another browser.** Preferences that belong to you rather than to the browser (theme, zap amount and message, quick reactions, default client, language, auto-lock and the like) are kept on your relays as one NIP-78 event per account, encrypted to your key, and another browser signed in as you restores them. Two browsers can edit at once: each setting keeps its newest edit, and Settings says in its top bar whether it is syncing, synced, merged from relays or waiting to retry. Keys, wallet connections, site permissions, budgets and your relay list never go in it, and one switch turns it off or removes the copy.
- **Reply with Sidecar on the page.** Right-click Reply with Sidecar opens the composer over the client tab you are reading, with the page dimmed behind it, instead of in the side panel. Settings chooses between the overlay, the side panel and off, and a locked Sidecar asks for your PIN first, then opens the reply.
- **Generate a key from dice or coins.** Use dice or coins, beside Generate new, records 99 die rolls or 256 coin flips and turns them into 24 recovery words that derive the account’s key (NIP-06), checkable in SeedSigner. Recovery words can also be imported.
- **Memeify’s Color tab.** Turn saturation down (with one-tap B&W and Muted) and tone a photo or GIF with one of four sepia curves, Classic, Amber, Faded or Espresso, applied under the captions so the text stays crisp.
- **A default zap message,** per account, in Settings → Wallet & payments, filled in on every zap and offered as a one-tap save whenever you type a different one.
- **Picture previews.** An optional setting adds a BlurHash to each picture’s `imeta` tag, so clients can show a soft placeholder while it loads.
- **Where an HTTP-auth signature is going.** The approval card for a NIP-98 login now shows the destination host and method, and warns when it is not the site asking.
- **View in client on your own Profile tab,** beside the QR button.
- **What Sidecar signs for you is in Recent activity,** tagged Sidecar, leaving out relay logins, upload auth and encrypted drafts.

### Changed
- **Fewer toasts.** Copy and share buttons confirm in place, the toasts that remain are compact pills, and unlocking or reacting no longer announces itself.
- **The full-size composer opens in the window you pressed in,** moving an open composer tab there rather than switching to another window.
- **Relative times keep counting** while the panel stays open, where “just now” used to stay just now.
- **The stream list’s category tabs stay at the top** as you scroll, on a frosted bar.
- **Snort has its new icon** in the app directory.
- **Developer tools moved into the dev-build bug menu.**
- **On this day waits for your first account,** since its Post this needs an account to post from. The welcome screen no longer shows it.

### Fixed
- **Clicking the active account in the header menu** closes the menu instead of reloading it.
- **Hashtags stay on a draft saved to your relays,** so a draft finished in another client is found by its tags.
- **Memeify captions can sit right at the bottom edge** of a picture, and arrow-key nudges respond at once after reaching an edge.

## [1.20.5] — 2026-12-14

### Added
- **Edit a published article from Reads.** An article’s ⋮ in Reads now starts with Edit article, which opens it in the full-size composer filled from what was published: title, summary, cover with its description, topics and body. A note over the form gives the date it first went out and copies its address. Publishing replaces the article at the same address and keeps that first date, so readers sorting by date don’t see it as new. An unpublished article draft of another piece is only replaced if you say so. Recipes don’t get Edit, since the recipe form can’t read its published markdown back.
- **A quoted article shows its cover, title and summary** in the composer’s Quoting block and in the preview, where before it showed only the title.
- **Memeify a picture that’s only a link.** A pasted image link, a GIF from the picker, an uploaded picture or one restored from a relay draft now has the Memeify button, in both composers. Nothing happens to the link until you apply an edit: Apply turns it into a picture kept in this browser and uploaded at Post, Cancel leaves the link as it was, and Reset puts the link back. The picture is read with the same private-network guard as link previews, with no cookies or referrer, and only a JPEG, PNG, WebP or GIF of up to 25 MB is accepted.
- **Open saved drafts on the posted receipt.** After posting from the full-size composer, the receipt offers “Open saved drafts” beside “Write another”.
- **The floating bar starts with a caret** that scrolls down to the toolbar (Media, GIF, Emoji, Poll, proof of work), so the bar is not bare before anything is attached.
- **NostrFace joins the app directory.** NostrFace (`nostrface.co`) joins Tools: an archive of open AI models and datasets indexed on Nostr relays, with no central server.

### Changed
- **The full-size editor starts shorter,** at 220px, or 160px on a screen under 820px tall, and still grows as you write, so in a reply Post is no longer a screen below an empty box.
- **The floating bar is frosted.** The card’s surface sits on a translucent layer under Post with a blur behind it, so the note reads as passing under the bar, and it stays solid where the browser can’t blur or reduced transparency is set.
- **The full-size composer’s toasts sit near the bottom of the window,** 24px up, where before they stood as high as the side panel’s, which clears a compose button the composer doesn’t have.

### Fixed
- **A pasted list of topics or categories becomes one each.** Pasting `sidecar, nostr, design` into an article’s Topics made one chip, and the article went out with a single hashtag of every word joined by hyphens. Commas (including Arabic’s `،` and the full-width `，` and `、`), line breaks and a run of `#hashtags` now split a list, in a recipe’s Categories too. Typing a comma keeps you in the box, Enter while an input method is choosing a word no longer ends the chip, and the placeholders say to separate with commas.
- **A relay draft deleted in another app is forgotten here.** A draft saved to your relays and then deleted or posted elsewhere kept its local copy, still marked “Saved to your relays”, and saving it again published the deleted draft a second time. Reading your relay drafts now notices deletions, removes a local copy you hadn’t changed, and keeps one you had as a local draft. A draft open in the composer is always kept.
- **The floating bar is one row in Firefox** with a full-size picture attached, where Firefox sized the small pictures by the image inside and pushed Post onto a second row.

## [1.20.4] — 2026-12-13

### Added
- **Activity charts for comments and likes in the notification bell.** The zap activity chart now has company: the Notes and Reactions tabs each draw their own chart, and the first tab draws comments, likes, and zaps together, one line each in its own theme color (with dashes as well in Film Noir and Cast Iron, whose colors are all one family). The counts above double as the legend. They count what the bell lists: muted accounts and the strangers it folds away are left out, so a burst of spam cannot draw a peak. On a week busier than a single fetch returns, a count reads as at least that many (“500+”), and its line starts where the fetch does rather than falling to zero across days it never reached.
- **Put a note on hold and start another.** New draft, in Saved drafts in the side panel and the full-size composer, sets the note you are writing aside there and opens an empty one. New note, On this day’s share, and the first-post tip do the same when the full-size composer is open on a note: that tab sets its note aside and opens the new one, where before they said the draft was already open and dropped their text. Saved drafts holds 50 notes set aside, with a bar at its top that shows how full it is and warns as it nears the limit.
- **Post and your attachments stay in sight on a long note in the full-size composer.** When the footer is below the window, Post and the character count float at its bottom edge on one row, with small versions of your attachments beside them; a tap on one scrolls to the full-size strip. The bar is drawn like the composer’s card in every theme, square corners included. The offer to attach a pasted image or video link stays pinned at the top of the window too.
- **“Draft saved” when you close the full-size composer** with something in it, said in the side panel, since the closed tab cannot say it.

### Changed
- **Saved drafts tells your drafts apart.** Drafts kept in this browser are listed under “In this browser”, beside “On your relays”, and a draft edited since you saved it to your relays says so on its mark until you save it again.
- **The bell’s activity chart opens and closes with motion,** as the wallet’s price chart does, and instantly when reduced motion is set.
- **Back on Firefox Add-ons.** Sidecar 1.20.4 is on Firefox Add-ons again, and this release carries a Mozilla-signed `.xpi`.

### Fixed
- **Start fresh no longer deletes your note.** In the side panel’s “Resume your draft?” prompt it sets the note aside in Saved drafts, and Saved drafts is no longer trimmed: past 20 notes it used to drop the oldest without a word.
- **A posted note no longer comes back as a draft from your relays.** When the copy on your relays cannot be cleared right after posting, Sidecar now remembers it, keeps it out of “On your relays”, and clears it the next time the list is read.
- **Memeify’s crop handles stay on screen in a short window.** Opening More sizes no longer squeezes the picture area below the picture, which clipped the crop frame’s top and bottom handles, and in a window too short for everything, Cancel and Apply stay pinned at the bottom of the dialog.
- **A wallet app reading your own wallet asks once, calmly.** The decrypt warning from 1.20.2 put up a red card each time an app restored your wallet connection from a copy encrypted to your account, one card for each backup it checked, on every login. On a site your account is logged into, that read now gets one plain card the first time, asking whether you just connected or restored a wallet there, and an Allow covers the site from then on. The card still comes up on a Trusted site, since a compromised client that never used your wallet would read it the same way. The red warning stays for a private key or signer link, a secret someone else encrypted to you, and any secret on a site you never logged into, and asks once per secret there. Reads made at the same moment share one card. Forgetting or blocking the site, or removing the account, forgets what was allowed, and Sidecar keeps only a fingerprint of it, never the secret.
- **“Zap instead” on expired invoices in the bell, and never twice after an unknown result.** A bell invoice that has expired, expires while the bell is open, or is refused by the wallet as expired now offers “Zap N sats instead” at once, with Pay kept off. A zap sent instead is remembered against the invoice, so the card reads Zapped ✓ the next time the bell opens. If the zap was sent and the wallet gave no definite answer, the offer goes away and the card asks you to check your wallet first, where before a second tap could pay again.

## [1.20.3] — 2026-12-12

### Added
- **Interactive BOLT11 Lightning invoice cards in the composer and notification bell.** Pasting a valid BOLT11 invoice (`lnbc…`, `lntb…`, `lnbcrt…`, with optional `lightning:` or `nostr:` prefix) into a note, reply, or preview renders as an interactive card showing the amount (or "Any amount"), memo, expiry countdown or expired/testnet badge, **Copy**, **Pay**, and an expandable inline QR code (while leaving URLs, fenced code, and inline code untouched). Invoices inside notification bell items are directly payable from your connected NWC wallet with a Pay-first button layout, clear inline failure feedback, and an automatic **Zap** fallback when an invoice has already been paid.
- **Composable Size & compression tab with full-artboard zoom in Memeify.** Resize and compress staged photos and local animated GIFs alongside captions, crop, and rotation. Choose longest-edge presets or aspect-locked `W × H` dimensions, reducing an image or enlarging a small one up to `2048` px (`640` px for GIFs), or press **2×** to double a small image or GIF in one step; pick output format (`Auto`, `WebP`, `JPEG` with white matte for transparency, `PNG`) and quality (`30%–95%`) — or GIF palette size (`256`/`128`/`64` colors) and `Half FPS` (preserving total loop duration) — with a live before/after file-size estimate. Zoom from `Fit` (`1×`) to `8×` across the full artboard area (via the floating zoom bar, cursor-anchored scroll wheel, double-click, drag-to-pan, or keyboard shortcuts) to inspect the actual encoded output and compression detail up close.
- **Nine new bundled fonts in Memeify.** Added **Fascinate**, **Limelight**, **Film Noir** (Noto Serif Display Condensed), **Yuji Syuku**, **Cinzel**, **IM FELL English**, **Syncopate**, **Nixie Gothic**, and **Fraunces** to Memeify's local font picker (17 bundled fonts total, zero extra bundle size; retired duplicate Barlow Condensed).

### Changed
- **Clean, watermark-free Memeify exports.** Removed the `sidecar.top` corner watermark from captioned Memeify photos and GIFs so every edited image or GIF leaves your browser completely clean.
- **The coupe, redrawn by the numbers, on a borderless square app icon.** The glass is now exact: a half-circle bowl 200 wide and 100 deep, a foot half the bowl's width, a stem and foot bar 13 thick, the drink filling two-thirds of the bowl, and the whole glass 226 tall, the height of the logotype. It appears in the app icon (a borderless full-bleed square at `16`, `32`, `48`, and `128` px, so it sits cleanly in square, rounded, and circular crops), the stock and theme logos, the page-side mark, the PDF backup, and the social card.

### Fixed
- **Notes that mention `bunker://` or `nostr+walletconnect://` no longer trip the secret warning.** The 1.20.2 signing tripwire flagged any note or repost naming one of these schemes in prose, such as Sidecar's own release notes. A connection string is now treated as a secret only when it carries the 64-character key that makes it one, so real wallet and signer URIs still stop for confirmation.
- **Accidental backdrop clicks never discard unapplied Memeify edits.** Clicking outside the Memeify modal closes immediately when nothing has changed, but keeps the modal and all unapplied text, crop, rotation, or size/compression edits intact with an inline hint when unsaved work exists (and ignores pointer drags that started inside the modal).
- **Forward Delete across line breaks preserves mention pills.** Pressing forward Delete right before a line break followed by an `@mention` pill joins the lines cleanly without deleting the mention pill.
- **Short, plain NWC invoice payment errors.** Long technical error strings from NWC wallets are shortened into concise, readable messages across invoice cards and the wallet Send view.

## [1.20.2] — 2026-12-10

### Added
- **Collapsible 24h / 7d Zap Activity graph in Notifications.** Open the notification bell to see a smooth, interactive zap activity chart on the **All** and **Zaps** views. Scrub across the chart to inspect zap counts, sats received, and time windows, toggle between **24h** and **7d** (backed by a dedicated 7-day zap backfill that respects your mute list and updates live), or collapse the card when you want more room for the feed.
- **Unified icon filter tabs in Notifications.** Switch between **All**, **Notes**, **Reactions**, **Zaps**, and **Polls** (with a live corner count badge when your account has polls) from a single flush icon tab bar matching the Library. The active tab persists across refreshes and returning from a reply or poll tally, and zap amounts stand out in bold in notification rows.
- **Scruplex and Inkan join the app directory.** Scruplex (`scruple.xyz`, by [shocknet-justin](https://github.com/shocknet-justin)) joins Commerce for trading Scruple (XSL) against Bitcoin sats over Lightning with Nostr sign-in, and Inkan (`inkan.cc`, by `npub10ukg94kvrvk4qqr3482zdekfsuaw2x56wa899mnpkxqwfxl6dlkqrux0x9`) joins Social for permanent identities, key rotation, and clean relay feeds.

### Security
- **Secret-protection gate on NIP-04 and NIP-44 decrypt and encrypt.** If a site decrypts a sensitive secret — a Nostr Wallet Connect URI, a remote signer `bunker://` URI, or an `nsec`/`ncryptsec` key — Sidecar stops before handing the plaintext back to the page and requires an explicit acknowledgement, even on a Trusted site or during a quiet signing window. Encrypting a detected secret to another account triggers the same lock, and self-decrypts are never silently bundled with other decrypt requests.
- **Suspicious script and secret tripwire on event signing.** Signing a note, comment, or article containing embedded `<script` tags, JavaScript execution primitives, or a wallet/signer/key secret always requires an explicit acknowledgement and cannot be auto-signed or trusted through (code-snippet kind `1337` events remain unaffected, as does self-encrypted app data).
- **Tighter protection for app-data events (`kind: 30078`).** App-data events whose `d` tag or payload references wallet, NWC, remote-signer, or credential subsettings no longer qualify for silent auto-signing, burst coalescing, or standing kind grants.
- **Hardened WebLN presence, budget accounting, and NIP-57 zap checks.** `window.webln.isEnabled()` now reports enabled only for sites that actually hold a WebLN permission or budget for the active account. Site budgets and daily auto-zap limits reserve atomically before payment dispatch to prevent concurrent overspending. Automatic zap payments and zap-recipient labels now require a NIP-57 `description_hash` invoice, and if a site swaps in an invoice whose amount disagrees with a zap you just signed, Sidecar refuses silent budget spend and displays a mismatch warning on the approval card.

### Fixed
- **Discovering accounts like Alby, Primal, and Snort in People search and `@`-mentions.** Follows whose NIP-05 or Lightning address merely shares a provider domain (such as `@getalby.com`, `@primal.net`, or `@snort.social`) no longer crowd out direct name matches, and global relay results promote direct name matches before trimming so official accounts returned past the initial page are never dropped. Direct follows still outrank stranger impersonators in the same match band, stronger matches rank ahead of mid-word substrings within your follows, and global matches remain reachable even when more than eight follows match the query.
- **Readable Memeify corner mark on white and bright backgrounds.** Memeify now samples the bottom-right corner behind the `sidecar.top` watermark (in live preview, static export, and animated GIFs) and switches to dark ink with a soft white halo whenever the corner is bright or white. Inactive caption-box dashed borders also carry a subtle dark drop-shadow so they stay visible on white images.

## [1.20.1] — 2026-12-09

### Added
- **Memeify: add meme text, crop, and rotate staged photos and local animated GIFs before posting.** Tap the **T | crop** pill on any staged photo or local GIF in the panel or full-size composer to add up to five draggable, width-resizable caption boxes with left, center, or right alignment across nine bundled local fonts (with magnetic center and rule-of-thirds snap guides — hold Alt/Option to place freely), crop with Free, 1:1, 4:5, 16:9, or eight extra ratios behind **…** (unusable ratios grey out automatically on small photos), or rotate in 90° steps. Edits stay non-destructive in your browser until you post or upload early, local animated GIFs stay animated, plain crops stay watermark-free, and captioned memes carry a quiet `sidecar.top` corner mark. You can also download the edited file without posting.
- **Richer payment approval cards, per-site invoice opt-out, and a configurable double-confirm threshold.** Payment approval cards (panel and popup) now decode and display the BOLT11 invoice memo (or say explicitly when it is hash-only or omitted), the payee node pubkey, matched NIP-57 zap recipients, a collapsible raw invoice viewer with **Copy**, and a banner when a payment request comes from a background tab. Unexpected requests include **Not expecting this? Disable invoices on this site.** to silence WebLN and page-detected invoice prompts for that host while keeping Nostr signing active (re-enable anytime under **Activity → Connected sites**). The large-payment double-confirm cutoff now defaults to **5,000 sats** and can be customized under **Settings → Wallet & payments → Double-confirm payments**.

### Fixed
- **No phantom blank lines when pasting links or attaching media URLs.** The composer no longer turns invisible empty blocks, trailing newlines before blocks, or cut media-URL lines into stray blank lines in Preview or published notes, and restores spacing cleanly when a link preview lookup misses.
- **Plain, wrapped Lightning payment errors.** Technical dumps from a Lightning address server, NWC wallet, or CLINK offer (CLI flags, stack traces, gRPC errors, long machine IDs) are replaced with Sidecar’s plain translated wording while keeping short human refusals intact, and error text wraps cleanly without clipping or scrolling sideways.
- **A last-season special edition comes off quietly when its season returns.** Wearing an edition from an earlier year no longer flashes an “out of season” farewell once that season is open again; the old choice clears quietly and the arrival card offers this year’s edition. The developer date preview also ignores incomplete years before 2000.

## [1.20.0] — 2026-12-07

### Added
- **Aurora Borealis, a special edition (December 7 – January 17).** Green and violet aurora curtains above snowy mountains and a reflective fjord, set in Josefin Sans. On the lock screen the aurora shimmers and its reflection ripples across the water; balance digits blend mint into violet over a fading reflection. Reduce motion, in the system or in Sidecar, keeps everything still.
- **Setup publishes your profile and relay list.** A new account’s last setup card shows the profile as others will see it and the relays it goes to, with one Publish button. The relays come from a pool of nine open relays a new key can write to, three of them picked by the account’s key so new accounts don’t all land on the same ones; choose two to four. Publishing turns the bootstrap relays off for that account, and skipping publishes nothing.
- **Suggested relays on the Profile tab.** Under the add box, a list of the starter pool minus what your list already has. Each + checks the relay before it joins, and an account with no published list gets a card offering three of them.
- **Sidecar checks your relays now and then.** Every six hours while the panel is open, it asks each relay in your list for your own events. When one has not answered for 12 hours, the Relays section says so calmly, with **Replace it** and **Keep it**.
- **Relay lists stay current.** Your relay list refreshes every ten minutes and as soon as another client signs a new one through Sidecar, and the Relays heading has a Refresh button. Adding a relay that is already in the list says so, and every relay address copies with a click.
- **Open in your client from the reply composer.** A reply started from the bell links the note being answered to its thread, in the client your account posts with.
- **The bell’s buttons move as they light.** The heart beats, the reply bubble hops, the repost arrows turn, and a reaction or repost pulses in gold while it sends. Reduce motion leaves both out.

### Changed
- **Note pictures stay in your browser until the post goes out.** A picture is prepared at once and kept locally, then uploads when you press Post, before the review countdown, as the account posting. A picture you remove never leaves the browser. Videos still upload right away.
- **Stricter rules for signing without asking.** Relay logins sign quietly only on sites you’ve connected; deletions, zap requests, logins and your replaceable lists always ask; a shared site no longer reuses another account’s Always sign grant; and a zap invoice whose amount differs from what you asked for is refused.
- **Profiles and relay lists are found through four public indexers,** not one, so an imported account whose relay list lives elsewhere is still found. Settings → Relays has **Reset to default relays**.
- **Publish relay list waits for a change.** While your list matches the published one, the button reads **Relay list published**; a change you haven’t sent shows “Not published yet” with its own Publish link.
- **You can clear your whole profile,** after a confirmation that says what goes. A profile cleared of its name drops the old name from the account too.

### Fixed
- **A zap opened while the bell re-sorts itself** is no longer thrown away.
- **Remove account stays a menu row in every theme,** where Ben Day, Jazz Age, Departures and Turnstile drew it as a filled button.
- **The first-post balloon points at the composer button in right-to-left languages.**
- **Sleepy Hollow’s and Metropolis’s accent buttons** match their primary button.
- **A cut-off note in the reply block** fades its text instead of laying a colored band over Show more.
- **Reply with Sidecar finds the post you right-clicked on a note that quotes another,** where it said it couldn’t find a post, or took the quoted note for the one you clicked.

## [1.19.4] — 2026-12-01

### Added
- **Reply to the post open in your browser tab.** When you are reading a note or thread reply in a Nostr web client (Primal, Coracle, Damus, Snort, Jumble, Iris, noStrudel, YakiHonne, Habla, Zap Cooking, and more), the compose button’s menu offers **Reply to this post** — opening the reply composer with the post quoted and the full NIP-10 root and reply tags filled in.
- **Switch accounts right inside any composer.** Choose which of your Sidecar accounts publishes a note, reply, page comment, poll, article, or recipe without leaving the editor. Switching keeps what you have written and reloads that account’s drafts, relays, and mention suggestions.
- **“Check my note” after publishing.** Both the panel’s post banner and the full-size composer’s receipt let you verify which of your write relays actually have your published note, with one-click copy of its link.
- **A saved-drafts dot on the compose button.** A small circular dot sits on the floating compose button whenever the active account has unsent local drafts, tuned for contrast across all twenty-two themes, while the exact draft count appears beside **Open saved drafts** in the menu.
- **Search finds your own Sidecar accounts.** People search lists your own accounts alongside people you follow (marked as yours, with no self-follow or self-mute button). When Brainstorm’s ranked search returns no matches, Sidecar retries unranked once so newer accounts can still be found.

### Changed
- **Reply, reaction, repost, and live-chat tags now carry relay hints and author pubkeys.** Outgoing `e` tags include a write-relay hint and the target author’s pubkey in the fifth slot per NIP-10, so other clients can resolve threads more reliably. Thanks to `@il_lost_` for reporting the missing reply relay hints.
- **Updated Help guide and screenshots** covering replying from a browser tab, composer account switching, Check my note, searching your own accounts, the Profile mute list, and the Wallet tab.
- **Ben Day’s review countdown, full-size receipt, and post banner** match its comic-panel style, and confirmation headlines use each theme’s display face consistently (bumped in Cast Iron for legibility).
- **Updated Par Avion’s lock screen** with a new engraved postage stamp and a cleaner lower-left **PAR AVION** handstamp layout.

### Fixed
- **Only one zap form stays open at a time in the bell.** Opening a zap form on a notification closes any other open zap form first.
- **Disabled secondary buttons read as disabled across themes,** and the proof-of-work stopping hint clears as soon as work finishes.
- **Tapping a mute row on the Profile tab** uses `node.matches` instead of `instanceof Element` so row actions never miss across contexts.

## [1.19.3] — 2026-11-29

### Added
- **Your mute list on the Profile tab, below Relays.** The people you’ve muted, sorted by when they were added, by name or by reason, each marked public or private; tap anyone to open their profile. A private entry shows its reason and a link to the note it was muted over. Hashtags, words and threads are counted and left to Mutable, linked at the foot.
- **A reason for a mute, if you care to give one.** As soon as a mute is confirmed, a card asks why: spam, NSFW, scam, impersonation, bot, harassment, or your own words. A mute made from a reply or a chat message keeps a link to that note, with the relay it was seen on. Reasons use Mutable’s format, so each app shows the other’s, and everything stays encrypted. Turn the question off from the card, or in Settings under Your network.
- **An offer to make public mutes private.** The Mute list says how many of your mutes are public before you open it, and moves them all into the private part in one write after a confirm that says what it means. “Not now” holds for that account until the number grows. New mutes were already private.
- **Drop a .txt or .md file on a composer** to load its words where you let go: as text in a note or reply, as markdown in an article or a recipe’s notes. A file over 1 MB, or one that isn’t text, is refused with a line saying so.
- **“Show tab” on an approval card** asked from a tab you can’t see, which brings that tab and its window forward.

### Changed
- **Auto Zaps belong to each account:** the switch, both limits and what has been spent today. Turning them on for one account no longer lets every other account’s wallet pay unasked. Whoever updates with Auto Zaps on keeps them on the account in use at the update.
- **Zap settings sit under one heading for the account on screen,** “Zaps for” its name, with the default amount and Auto Zaps beneath it.
- **Each account chooses whether the bell sorts by its network.**
- **A note opened in your client reuses a client tab only in the panel’s own window,** or opens a new tab there, so a click never lands in a window you can’t see.
- **A relay login from a tab you can’t see doesn’t ask for your PIN while Sidecar is locked.** It’s declined quietly, and the client logs in again once you’ve unlocked. From the tab in front it still asks.

### Fixed
- **“Building network…” no longer stays up after a switch** with no build running, and a build that stops moving offers Retry and Cancel in place of its count.
- **Rebuild network always starts a new build,** setting aside one that has hung, from Settings and from the bell.

### Removed
- **Nostria leaves the app directory for now.** Its site has shown its host’s “unavailable” page at two releases running. It may return once the site is back.

## [1.19.2] — 2026-11-28

### Added
- **Reply and repost light up in the bell** once you’ve replied to a note or reposted or quoted it, including from other apps, as the heart and the bolt already did. A lit button has a soft gold ground, so it stands apart from one at rest in every theme.
- **Likely spam in a stream’s chat folds into a quiet band** reading “Likely spam” and “Show message”, in place. A stranger’s message waits a moment for the spam check before it shows; people you follow or who are in your network show at once.

### Changed
- **Every account keeps its own network,** so switching back never builds one again, and a relay that stays silent is left out of a build instead of failing it. Settings → Notifications is now Your network.
- **Muting from a stream’s chat takes a second tap,** with “Tap again to mute” in the message’s own row, and the person’s messages go at the second tap.
- **A chat’s relay notes come after the last message,** so the message box no longer moves.
- **The first tap on mute or unmute in search says what the next one does,** in a toast.
- **Profile pictures are held to 1 MB and banners to 2 MB,** since every client that shows a profile downloads them, and an upload that gets no answer gives up after a minute.
- **The Overview’s follow count stays on screen while it refreshes.**
- **“Your app could be here” is as tall as an app card** when it has a row to itself.

### Fixed
- **Each account’s follow list and past reactions stay its own** across a switch, in search, @mentions and the bell.
- **A new account’s setup is quiet.** The network bar no longer comes up for an account that follows nobody, and the photo step waits for its upload.
- **The banner preview in Edit profile is a rectangle** in Turnstile and Ben Day.

### Security
- **Sidecar no longer connects to a private address from someone else’s relay list:** private IPs, localhost, .local and .onion names, and plain ws://, in the panel, the full-size composer, the highlight page, threads and a stream’s chat. Your own relays, a home relay included, work as before.

## [1.19.1] — 2026-11-27

### Added
- **Your own articles and recipes in the Library’s Reads,** newest first, with a picker for either. A row opens the piece in your client (a recipe in Zap Cooking); its ⋮ copies the link or the address, and deletes it in two taps. A piece with comments shows how many, leaving out people and words you’ve muted.
- **Copy link in every Library list.** Bookmarks, Highlights and Comments copy the place a tap on the row opens, and every bookmark row has a ⋮, private ones included.
- **Open a hashtag from search.** A tag gets a row of its own, and Enter or a tap opens it in your client instead of searching for a person by that name.
- **Use https for a link written http://.** A quiet row under the editor offers it, in both composers, the page-comment box, articles and recipes, and Post holds once over an http link, naming it.
- **Sats per unit of your currency under the price chart,** such as 1,000 sats/$, in the readout under your pointer too.
- **Restore a wallet backup that Wisp or Zap Cooking saved.** With no Sidecar backup on your relays, Restore uses theirs, newest first. Sidecar still saves only under its own name.
- **Recipe ingredients and steps drag by a grip,** as on Zap Cooking, and move with the arrow keys from the grip.

### Changed
- **A zap runs in the background from the moment you press Send.** The form steps aside, the payment bar carries it, and the note’s bolt pulses while it’s out and stays lit once it lands. A profile stays open while you zap its person.
- **The bell shows your past reactions and zaps,** read from your own relays and the zapped person’s, including ones sent from other apps.
- **The bell’s spam check runs before your network has loaded,** setting likely spam from strangers aside in a collapsed group, and the bell sorts again when the network arrives.
- **Search finds people you follow by their NIP-05 or lightning address,** in the panel and in @mentions.
- **Articles open on each client’s article route,** with the relays where the author writes, so YakiHonne, noStrudel, Zap Cooking, NoorNote and Razr can open them.
- **The full-size composer’s Poll tab keeps a draft of its own,** listed separately in Saved drafts.
- **The default relays are relay.primal.net, relay.ditto.pub, relay.nostr.net and nostr.data.haus,** with relay.nos.social for reading. Three of the old five no longer connected. A relay list you saved is left as it is.
- **Lists in the bell and the Library scroll up to their tabs,** and in Ben Day and Turnstile a tab row on a sheet is a rule rather than a box. Turnstile’s white buttons take a hairline edge, and a payment you sent is in the red of its balance tablet.
- **Keyboard focus is a solid ring at least 3:1 in every theme,** the faintest text reads at 4.5:1, and screen readers hear toasts and errors and get a name for every control.
- **An article or recipe draft asks before it’s deleted,** the way a note’s does.
- **Removing an account asks for your PIN,** on one sheet that first offers its key sheet, plain or encrypted. A wrong PIN counts toward the lockout.
- **Your network’s build shows in a bar at the foot of the panel and of Settings,** with a spinner and the count, and someone you follow joins your network straight away.

### Fixed
- **A new account can follow and mute.** An empty read of a new account’s relays was taken for relays that never answered.
- **An account can unfollow or unmute the last person on its list.**
- **A Library row’s ⋮ opens across the row,** so French, Greek, Hungarian and Russian labels fit.
- **Tab moves on from a recipe’s category box** instead of back to the top of the page, and the composer’s tabs wrap on small screens.
- **The default avatar’s slice is centered on its wheel.**
- **Receive’s button and the bell’s loading line no longer run into what is above them,** and Ben Day’s Overview refresh sits in its title strip.
- **The bell no longer sorts people from your network among strangers.** A network read while some of your relays were still quiet came out partial and was kept for a day. Now only a whole one is kept or sorted by.
- **The encrypted key sheet prints the whole npub,** as the plain one does.

## [1.19.0] — 2026-11-23

### Added
- **Write articles and recipes in the full-size composer.** Article and Recipe tabs sit beside Note and Poll, each with its own drafts. An article (NIP-23) is written like a word processor: formatted paste comes in as markdown, Cmd+B, Cmd+I and Cmd+K work, lists continue on Enter, and a picture pasted, dropped or picked goes into the body where it lands. Preview draws the whole piece, and every picture can be given a description.
- **Recipes publish in Zap Cooking’s format, so they open there.** The form matches theirs: ingredients and directions edited in place, a pasted list becomes items, photos with the first as the cover, and categories from Zap Cooking’s list with their emoji, suggested by season and as you type. Categories show in your language and are filed under their English names.
- **Articles and recipes go through a review before publishing.** The button says Review and shows the piece as it will read, then Publish or Back to editor. If the address is already one of your articles or recipes, it asks before replacing it.
- **A spam check sorts strangers’ replies in the bell.** With “Sort notifications by who you follow” on, nspam’s open model, run in Sidecar, reads replies from outside your network. A stranger who writes like a person joins your list; one who writes like a bot stays in the group, marked “Likely spam.” A reply that links to a page or names a domain is never lifted, replies mostly in a script other than Latin are not judged, and nothing is hidden either way. Nothing is sent anywhere.
- **UK English.** English (UK) joins the language list beside English (US), and is chosen for a browser set to British, Irish, Australian, New Zealand, South African or Indian English. It spells the British way and writes numbers and dates the British way.
- **Onosendai, Staircase and nspam join the app directory,** and messaging apps get a category of their own: Anagram, Armada, Cordn, Flotilla, NymChat and Staircase.
- **Developer tools: Reply to any event chooses a note or a comment** (kind 1 or 1111), in both composers.

### Changed
- **The panel composer’s poll button is now More options,** which opens the full-size composer, where polls, articles and recipes each have a tab.
- **A reply to an article or a recipe is a comment (NIP-22),** naming what it answers by its address, so it shows under the recipe on Zap Cooking. A hashtag in a note publishes a `t` tag.
- **The Accounts tab shows two accounts and a button for the rest.** From three accounts, the active one and the next are shown, with “N more accounts” for the others. The list folds again after 30 seconds unused, when you leave the tab and when the panel closes, and drag to reorder works while it is open.
- **A long account menu scrolls inside itself,** so the top bar stays in place and Add account and Manage accounts stay at its foot.
- **A payment’s amount is drawn large on the approval card,** in the panel and the popup, sized by its length so every digit stays on screen.
- **Explore Nostr apps, Share Sidecar and On this day sit at the foot of a tall panel,** clear of the compose button and of a toast. In a panel short enough to scroll, they stay under the accounts.
- **Cast Iron’s logo is the theme’s own dark iron,** and every theme’s compose feather now reads on its button, checked by a test across themes.
- **114 strings that showed in English are translated into all 21 languages.**
- **Twelve pieces of theme art are half the size,** written as short relative steps, and look the same.

### Fixed
- **A whole-bitcoin invoice reads its amount.** A 1 BTC invoice read as 0 sats and an invoice with no amount as 0. Sidecar now pays at most 99,999,999 sats at once, never an invoice that states no amount from a page, and says why on the card.
- **A note keeps its blank lines.** A line written above the lines that followed it could be published without the blank line before it.
- **Undo takes back a line break on its own,** in every editor, instead of the whole note.
- **In Arabic, Hebrew, Persian and Urdu, empty fields start at the right,** placeholder and caret both, in the note editor and every article and recipe field.
- **The caret returns to the first line after you delete everything,** instead of sitting a line below the placeholder.
- **Mention pills are easier to edit around, and paste and drop are plain text** in every editor. Two pasted paragraphs keep the blank line between them.
- **A picture uploaded from the composer carries its type, hash and size** in an imeta tag, so apps can make room for it before it loads.
- **When a wallet refuses an invoice with no amount, the message says it may be why,** before the wallet’s own words.
- **Tapping the Receive sheet’s invoice copies it,** and Cmd+C copies the whole invoice rather than its shortened text.
- **The wallet history keeps its times current** and lists payments by when they settled, Received above Sent for a payment to yourself.
- **A click on a bell row always ends with the note on screen.** Only tabs in ordinary browser windows are reused, a minimized window is restored, and a closed tab becomes a new one.

### Removed
- **YakBak leaves the app directory for now.** Its site no longer answers at yakbak.app: browsers show a security warning in its place. It may return once the site is running again.

### Documentation
- **Two working rules:** follow a change downstream before showing it, and keep Sidecar’s recipe composer in step with Zap Cooking’s through editor-matrix.

## [1.18.2] — 2026-11-21

### Fixed
- **A line that starts with a mention can be joined to the line above.** With a mention at the start of a line, the caret could not be placed in front of it: Delete at the end of the line above removed the line break and the mention with it, and Backspace took a letter of the line above. Backspace in front of the mention, or Delete at the end of the line above, now removes only the line break, in the panel and the full-size composer.
- **The Post button no longer shows over Saved drafts** when the list opens in a new full-size composer tab.
- **Saved drafts opened from the compose menu says “Go to composer”** at its foot, in the panel and the full-size composer. It said “Back to composer” when there was no composer to go back to; opened from the folder inside the composer, it still says Back.
- **Every logo in the app directory and the Wallets list ships with Sidecar.** Cards loaded their pictures from each site, or from Google, so a site that was down or answered with a bot check left its card with only an initial. Fifty-one logos are now copies kept in the extension.

### Documentation
- **The README notes Sidecar topping a survey of active Nostr signers** in November 2026.
- **The help guide’s two kinds of client sit side by side as equals.** The built-in-switchers card ran three times the length of the one-user card beside it; what happens when two of your accounts share one client now has its own part below the pair.
- **Store screenshots always show the same On this day entry,** so a new set does not change with the day it was taken.
- **Every PNG and JPEG Sidecar ships is recompressed losslessly,** about 100 KB smaller with the same pixels.
- **A script copies the directory’s logos into the extension,** for adding a card or refreshing a logo, and a test fails if a card loads its picture from the web again.

## [1.18.1] — 2026-11-20

### Added
- **nostr.build plans, through a referral link that credits Sidecar’s creator.** The help guide gains a “Photos and video” section, the nostr.build card in the app directory links its plans, and an upload nostr.build turns away for being over its free limit says so and links the plans. Each link is labeled as a referral link.
- **The composer says when your draft is saved.** A check and “Saved” appear at the end of the Write and Preview row in the panel and the full-size composer once the draft is written on this device. A write that fails shows a warning and “Not saved” instead, so text that exists only in the window is never mistaken for saved. The panel composer also shows a character count above Post, as the full-size composer does.
- **Rebuild network from the notification bell.** When nothing in the bell comes from your network but some notifications come from outside it, the bell says so at the top, offers **Rebuild network**, and shows the outside group straight away instead of an empty list. Otherwise it sits small at the foot of the bell, under Load more or under the empty state. Both say how many people your network holds, so a thin one shows where it does its damage.
- **Removing Sidecar opens a short page on sidecar.top that asks, if you so desire, why.** Its address carries nothing about you or your browser, and what you write there is sent only if you submit it. The privacy policy says so.
- **Discard the draft you are writing from Saved drafts.** Its “Open now” row has a trash button, in the panel and the full-size composer, that asks once and then clears the editor along with the saved copy, so it does not come back on the next save.
- **nostube joins the app directory,** a YouTube-style video site on Nostr.

### Fixed
- **The “Find people beyond your follows?” question sits inside the full-size composer’s field.** It ran along the field’s edges; it now lines up with your text.
- **A network read from relays that did not all answer is no longer kept for a day.** It is used for the session and rebuilt next time, so one flaky relay cannot leave the bell sorting nearly everyone outside your network.
- **An attachment’s links are in sight when a quoted note sits beside it.** The pictures’ row has a list button, beside its arrow, that opens and closes their links, each with its own copy button. The links were there before, behind the “1 attachment” label, which did not look like something to tap.
- **The Saved drafts folder stays in the full-size composer after you pick a draft from it.** It went missing until the window lost focus and got it back. And a reply’s “Replying to” no longer stays at the top of Saved drafts; it steps aside with the rest of the draft and comes back with the editor.
- **Iris and Snort have their icons back in the app directory.** The picture Iris used was gone from its site, so the directory shows Iris’s own logo; Snort’s site turned the browser’s request for its picture into a bot check, so Sidecar now carries a copy.

### Documentation
- **The README shows two more quotes from people who use Sidecar** above the fold.
- **The release checklist has a directory check.** A command asks every site and logo in the Nostr apps directory and the Wallets list whether it still answers, then opens both pages in the extension to see that every logo draws.

## [1.18.0] — 2026-11-19

### Added
- **Drafts can live on your relays, and a draft another client left there can be opened.** The cloud on a draft in Saved drafts saves it to your private relays as an encrypted NIP-37 draft (kind 31234, sealed to your own key), so a relay holds ciphertext and nothing readable. If you have no private relay list, Sidecar says so and offers one built from your write relays, publishing a relay list first if you have none. “Check your relays” lists what other clients saved there, on your private relays and on your write relays, where some clients keep them, newest first and ten at a time. A private relay list another client wrote in its own format is read as well. Opening one sets your note in progress aside in Saved drafts instead of writing over it, and deleting a draft, or posting one that has a relay copy, blanks the relay copy. Nothing is read or sent until you tap, and a relay that asks you to sign in is answered with your account’s key. Notes, replies and web-comment replies are listed; drafts of other kinds are counted, and hovering the count names the kinds. A mention in a draft’s row reads as the person’s name, and a quoted note as its first and last characters, in place of the whole reference. The expand icon in the list’s corner, where the folder was, opens it in the full-size composer.
- **“Open saved drafts” on the compose menu,** there for any account, so drafts kept on your relays can be reached with none on this device. It goes straight to the list, in the panel or, when the full-size composer is your default, in its tab.
- **The expand icon and the close box sit in the composer’s corner.** In the panel, the expand icon moved from the Write and Preview row to the corner beside the folder, where Saved drafts keeps it. In the full-size composer, the × moved from the page’s top bar into the card, next to the folder, so it is not a window’s width from what you are writing. It is still there while a proof-of-work mine runs.
- **Name search beyond your follows runs on a search relay you choose.** A selector under Settings picks the source: only your follows, your own search relays, Brainstorm’s relay, or one you enter. An account that has published search relays (kind 10007) uses them without asking; otherwise Sidecar asks once and offers Brainstorm’s relay, ranked by trust, as the default. A relay you chose is never swapped for another, a search carries only the text typed, and every result is a signed profile that is dropped unless its signature verifies. Brainstorm only returns accounts it has scored, so a brand-new account may not appear until it has followers. If your follows have no match and the setting is off, the ask comes back in the results. A saved “no” carries over.
- **A missing profile picture or banner can be added from the Profile screen.** With none set, the empty banner and the default avatar are the upload buttons: a picked file uploads and the profile is republished on the spot, each image merged into what you already have. Once an image is set, changing it stays in the edit sheet. Only one upload runs at a time, and switching accounts while one is uploading publishes nothing.
- **Each account’s permission level in the shared-site sheet.** On a site where two of your accounts are signed in, the sheet behind Manage lists each account with its own level under its name. Changing a level never changes Sidecar’s active account.
- **The wallet screen offers to pay invoices on any website.** One line under Send and Receive turns on Show on unconnected sites, or its × says no for good. It stays away once the setting is on or the question was answered anywhere else, including “Don’t ask again” on a tapped link.

### Changed
- **The approval card asks one question.** Sign cards show the preview with Sign and Reject, and the Trust this site button is gone from them. After a site has asked the same account for the same kind three times in a session, the next card offers Always sign or Not now. From the second ask a quiet line offers a 30-minute window early. On a site where two of your accounts are signed in the offer is Sign for 30 min and never Always sign, and picking an account on that card names the signer for that one signature without moving the active account or the site’s pin. Forget site and Forget all sites now clear the count.
- **A reaction’s emoji is drawn large on the approval card,** in the panel and the popup, so it is easy to see what you are about to react with. A plain like (+) shows a heart and a dislike (-) a thumbs-down, each with a small label, and a reaction to a web page is drawn the same way. Other text, and a custom emoji shortcode such as :shakingeyes:, stays small and is shown as written, and no image is fetched for it. Raw still shows the exact content that is signed.
- **Cards say what sealed and encoded text is.** A wallet connection, a remote signer link, a private key, a link, JSON, a list, ciphertext or an encoded blob is named in a sentence, and the text itself stays behind “Show details”, so a connection’s secret is never printed on a card. This covers the Sealing and Sealed content lines, the rows of a batch and the content of a sign card, in both the panel and the popup. Readable text is still shown as written.
- **An unrecognized event kind says what its range means, and its content opens as fields.** A kind with no name of its own is labeled ephemeral, replaceable or addressable, with a calm note for ephemeral since it replaces nothing. Tags are named, a JSON-RPC message shows its method on its own row, and JSON content opens on readable rows, with Raw and JSON one tap away.
- **Publishing a profile edit no longer asks for the PIN again.** The key is already unlocked to be on that screen. The overwrite check still refuses a wipe, and the PIN stays for revealing a key, exporting accounts and the wallet connection string.
- **Film Noir, Brownstone, Cast Iron, Par Avion, Industria and Werkstätte wear the logo in their own inks,** as Phantom Bouquet did in 1.17, in the panel, the pay card and the approval window.
- **The “Reload client window” offer is drawn in each theme’s own buttons.** In Departures it takes Send’s flap corners, lettering and drop, and so do its × and the Grant button on the connected-site banner. Ben Day, Turnstile and Jazz Age give it the lettering their Send buttons wear, and Turnstile its enamel sign.

### Fixed
- **The “Request to pay” card now appears for a modal that shows only a shortened invoice beside its QR.** The full invoice lives in the QR and behind a Copy button, so nothing on the page read as one. A copy made while a QR is open inside a dialog now counts as asked for. A copy with no such QR on screen stays a pill.
- **Help screenshots keep their proportions in a narrow window.** The image rule set a width and left the height as written, so a short one, like the single-user switch, was drawn stretched.
- **The relay list no longer shows an empty “Add anyway” row under the input.** It is meant to stay hidden until a relay fails the check when you add it.

### Removed
- **Nostr Archives is no longer offered in the app directory.** Name search no longer depends on it.

### Documentation
- **The invoice lab gives each case a new invoice, shows one case at a time, and covers the shortened-invoice modal.**
- **Help gains a “Finding people” section** for name search.
- **Help gains a “Drafts” section, and its screenshots are brought up to date.** The approval card, the 30-minute offer, the erase warning and the reload offer are retaken for 1.18, and new ones cover the Always sign offer, sealed text, Saved drafts with drafts on your relays, the shared-site sheet and the name-search setting. The README names Brainstorm and lists NIP-37 and NIP-50.

## [1.17.2] — 2026-11-15

### Added
- **A client that is not on the list can now be added by pasting two links from it.** "Your added clients" under Settings → Apps & browsing takes a name, a note link and a profile link copied from the client (clients build the two differently, so it needs one of each). Sidecar finds the address in each and works out how that client writes it — a hex ID, a note1, a short nevent or a full nevent, since clients differ and nothing declares which — and says so under the field before anything is saved. It refuses a link it cannot rebuild from what it found, names any extra query parameters it would keep on every link, and a button beside each field opens the link so it can be tried before saving. The saved client joins the "Open notes in" picker beside the built-ins and is sent addresses in the form it was shown. Removing one tidies up after itself: any account that had chosen it goes back to the default. The list itself stays curated and nostrich stays out; this is a door around it, not a re-add.

### Changed
- **The wallet directory's filter lists Spark before Ecash.** The order of the wallets themselves is unchanged.
- **Test streams no longer clutter the stream list.** A stream with “test” in its title, and a past stream with no recording, picture or description, now sit behind More with the untitled ones. Streams you saved stay where they are. The More button now turns into Less, with a chevron that turns over, while the list is open, since the faint shade it used before was hard to read.
- **The store screenshots no longer show a build string.** The first-run screen printed the version at its foot, so the first gallery image went out of date with every release. The command that makes the gallery now photographs that line already faded, as it is a few seconds after the screen loads. It can also make just the images that changed (`--changed`, `--only`) and carry the rest over from the previous set. It is a developer tool and ships nothing in the extension.

### Fixed
- **Your library reads in your language.** The library added in 1.17.1 (its tabs, rows, list menu and messages) showed in English in every language but English. All 21 catalogs now carry its text, and the coverage check passes again.
- **The composer tab names the person you are replying to, and the people you mention.** It asked only your configured relays and purplepag.es, so someone whose profile lives on their own relays showed as an npub. It now asks their relays too, takes the first name that comes back, and no longer waits on a relay that never answers.
- **A stream's chat can be read before you add an account.** The chat button only appeared once Sidecar had an account, so a new install could watch a stream and never see its chat. It now opens read-only: replying, reacting, zapping and opening a profile wait for an account, the message box gives way to an “Add an account to chat →” link that opens the Accounts tab, and a locked panel still hides the chat.

## [1.17.1] — 2026-11-12

### Added
- **Your library: bookmarks, highlights, your web-page comments and your reactions, in one sheet.** The top-bar button is a book with a bookmark in it now, since the bare ribbon belongs to one tab inside. It opens four icon tabs, each counted and each read from your own relays, under a small “Your library” line, and the heading names whichever is open. Every row leads with where it came from: a comment its site, a highlight its page or author, a reaction its author beside a large copy of the mark you left, with the note’s words under it and a note no relay returns still opening in your client. Bookmarks show everything a list holds, not only notes: articles and recipes, web addresses and hashtags (from the main list), and the entries other clients keep private (encrypted in the list; shown with a lock and not editable here), and a list says how many saved items no relay could return. Mute packs and other lists of people or words are not bookmark lists and stay out. They include the named lists other clients keep (bookmark sets, as Wisp and Zap Cooking write them), chosen from a menu that appears only when there is more than one, where a named list can be renamed or deleted from the ⋮ on its own title row (deleting asks first and never touches the notes). Removing a bookmark is the last item in its ⋮ menu, so rows carry no trash cans: the first tap turns it red and says “Tap again to confirm”, and it lets go on any other tap or Escape. A list reopened in the same panel is on screen at once from what it already read, and once the library has been opened, new reactions, highlights, comments, bookmarks and deletions appear in it as they happen. Highlights, comments and reactions page back through everything on your relays: Show more asks for older ones once the first screens are shown. Opening a comment opens it on its own Sidecar page.
- **A page for each comment you make on the web.** Many clients draw a NIP-22 comment over a web address nowhere at all, so Sidecar reads it itself: the page it was written on, the comment in full, and its replies as the tree they are, with what people reacted with under each. Replies are looked for at the inboxes of whoever is being answered, not only your own relays, so one written from another client turns up. Reply opens the composer on that comment, React signs and publishes a reaction from the page, any reply can fold away, and any comment in the tree can become the page. Opening another comment from the panel reuses the tab already open.
- **Nostr Vault joins the clients a note or profile can open in.** Its threads take the same `nevent`, `note` and `naddr` links the other clients do, at nostrvault.app/thread/, and profiles live at nostrvault.app/p/. It sits in the "view notes in" choice under Settings → Posting where Nostrich used to be.
- **A command that makes the store screenshots from the real extension.** The panel, its pages and the approval cards are captured from the running extension, with a pretend wallet and the client’s own page loaded live, and laid out for Chrome and for Firefox, where the panel sits on the left. It is a developer tool and ships nothing in the extension.
- **A command that publishes an image to a Blossom server** and keeps a catalog of its address, with nostr.build as an option. The key is an encrypted NIP-49 value opened at a hidden password prompt. It is a developer tool and ships nothing in the extension.

### Removed
- **Nostrich is no longer offered as a client.** The app directory on the Welcome page drops nostrich.org, and so does the "view notes in" choice under Settings → Posting; a saved choice of Nostrich now opens notes and profiles in the default client instead.

### Documentation
- **The release checklist has a store screenshots check.** A command lists the interface files changed since the last release, and when there are any the gallery is made again from the release.

## [1.17.0] — 2026-11-09

### Added
- **Sidecar in 21 languages.** Arabic, German, Greek, Spanish, Persian, French, Hebrew, Hindi, Hungarian, Italian, Japanese, Korean, Polish, Brazilian and European Portuguese, Russian, Thai, Turkish, Urdu, and Simplified and Traditional Chinese. Settings → Appearance has a **Language** choice, set to follow the browser until you pick one, and the first screen offers the same choice, so the PIN and backup warnings can be read in your language from the start. It changes the panel, the approval screens, the welcome page, the composer, the wallet pages and the QR scanner, and numbers, dates and “5m ago” follow the language you chose. Arabic, Persian, Hebrew and Urdu mirror the whole panel, and Greek, Cyrillic and the Central European letters use the panel’s own typeface. The pay pill and card on a web page follow the browser’s language instead, so a site learns nothing new from them. The help guide, the “On this day” lines, the literary quotes and Relay Rider stay English. The translations are drafts; Settings says so and links to GitHub for corrections. The Arabic security wording and terms were reviewed by [tkhumush](https://github.com/tkhumush), and the Italian by [keithmeola](https://github.com/keithmeola); no native speaker has read the other languages yet.
- **Phantom Bouquet, the second special edition (November 9 – December 6).** After the Victorian skeleton-leaf bouquet: ivory skeleton leaves of maple, oak and four companions lying on linen over larger ones bleached white, a few dyed madder, ochre, rust, olive and plum, set in Sorts Mill Goudy, with the Sidecar logo drawn in the same dyes: a madder glass and a plum wordmark. The balance drifts down into place a figure at a time. On the lock screen twelve leaves fall slowly down the cloth, seven or eight in sight at a time, each turning at its own steady pace, and stay still under Reduce motion.
- **You can cash an LNURL-withdraw link into your wallet.** Paste an `lnurl1…`, `lnurlw://` or `lightning:` link, or an LNURLcash note, into Send or the new Withdraw tab on the Receive sheet. Sidecar shows the service and the amount range, has your wallet make the invoice, and waits for the payment. A retry never pays twice, and the tab appears only when your wallet can make invoices.
- **A pasted note comes into the composer as a block beside your pictures.** Paste a `note1`, `nevent1` or `naddr` link and the note appears in the attachments strip, drawn like the reply block and labeled with its kind, and either the note or your pictures can move above the other with an arrow. If no relay has the note, the link goes back into your text and a toast says so.
- **Videos say what they are, and take a description.** An uploaded video’s post carries its type and size (Settings → Add video details to posts, on by default), and videos take the + ALT chip in both composers.
- **An optional on-chain card in the Wallet tab.** Settings → Wallet & payments → Show on-chain balance shows the two Bitcoin addresses your account’s key can spend and what they hold, and sweeps everything to one address you paste or scan, after a review of the exact fee and a second tap. It is off by default, and nothing is looked up until you turn it on.

### Changed
- **Approval cards ask one question in one row: Once · 30 min · Always.** A line above the row says what the choice does, and the Sign button follows it. Always takes the place of the “Always allow this event type” box, and a single 30-minute window takes the place of the 5, 15 and 30-minute chips. Tap the account on the card to sign as another, or to detach the site; on a site where several of your accounts are signed in, the card says so in two lines and asks you to confirm who’s posting.
- **One account signs without asking at a time, or one per account if you choose.** By default, switching accounts ends the 30-minute window, and opening a window for one account ends any other account’s, so a multi-account client that mixes up accounts still gets a card. **Settings → Auto-sign with multiple accounts → Keep a 30-minute timer for each account** keeps a window per account instead: the auto-sign bar shows the active account’s, with its restart button and the toolbar badge, and a +N on the bar lists the others, each with its own end button.
- **The switch under Use bootstrap relays now reads “Use for notifications only”,** which says what it does: with bootstrap relays off, they are still read for notifications and nothing else.
- **Each special edition's art ships only in a release tagged inside its window.** A store package is downloaded whole at install and at every update, so the tag is the only moment packaging can respect the calendar: Phantom Bouquet's art rides only in a release tagged November 9 through December 6, that release is the one Sleepy Hollow's art (438 KB) leaves, and next October's releases bring Sleepy Hollow back without anyone having to remember. The two never ride together — a build tagged on November 8, Sleepy Hollow's last day, still ships Sleepy Hollow and no Phantom Bouquet, and the November 9 build swaps them; one edition missing a build beats both riding in it. Edition stylesheets stay in the package at 15–19 KB, so every document's stylesheet link stays valid, and the gallery — which only offers an edition inside its window — never asks for a file that is not there.
- **Tapping Quote while you’re writing a note sets the note aside.** The quoted note opens in a fresh draft, and the one you were writing waits under Saved drafts, which now holds more than one note. A draft holding only an older quote takes the new one instead.
- **The full-size composer drops its Cancel button.** The × in the top bar closes the tab and keeps the draft, which is what Cancel did.

### Fixed
- **The Following count changes the moment you follow or unfollow someone.** It used to wait for the tab to be rebuilt. A change made in another app now shows within five minutes while the panel is open, and the Overview has its own refresh button.
- **A linked note that other apps show is found in the composer too.** A `note` or `nevent` link that came up “not found” now also asks a few large public relays when your own relays don’t have it.
- **Attaching a HEIC photo says it isn’t supported,** instead of uploading an image most apps show broken. AVIF still uploads.
- **“1 h ago” no longer reads “-1 h”.** Chrome’s compact time data gave French, Russian and European Portuguese a bare negative number in sentences such as “a draft from -1 h”; Sidecar now asks for the longer form when that happens.
- **Balances, countdowns and amounts read left to right in Arabic, Persian, Hebrew and Urdu.** A balance of 48,422 showed as 224,84, and a 30-second countdown as 03.
- **The full-size composer’s Saved drafts list stands alone.** The open draft’s attachments no longer show beneath it, and the folder comes back when you leave the list.

### Documentation
- **The help guide’s pictures show the current panel.** Eleven screenshots were retaken with the demo accounts, and the guide describes the new approval card.
- **The help guide’s wallet section covers the whole Wallet tab:** sending and receiving, zaps and Auto Zaps, paying on websites, the backup, and the on-chain card.

## [1.16.6] — 2026-11-03

### Added
- **You can delete your wallet backup from your relays.** A red Delete backup link in the Wallet tab’s Backup card asks first, then replaces the encrypted copy with an empty one and asks relays to forget it. Your connected wallet stays.
- **The livestream chat has the composer’s emoji picker.** A smiley opens the same nine groups and search above the message field, and a pick goes in at the caret. Hide chat is now a chevron beside it.

### Changed
- **New installs start with auto-lock at 30 minutes, up from 15, and the PIN reminder lets you pick the time right away.** Existing installs keep the time they have.
- **Snort joins the apps on the Welcome page.**
- **Aqstr joins the apps on the Welcome page.**
- **The “Use Sidecar” Lightning offer no longer names a site.** The choice covers every page, but the card said it was about whichever page you opened first, such as Google.
- **A profile with both a Lightning address and a CLINK offer pays through a Lightning | CLINK switch.** The two buttons looked alike, so it was unclear which kind of payment was about to go out. The routes are now tabs above the pay panel, shown only when a profile has both, and the bolt reopens on the one you used last.

### Fixed
- **A zap with a comment shows in a livestream’s chat and its zap total.** Alby’s servers write the comment into the invoice instead of the hash that NIP-57 asks for, and the chat rejected those zaps while Zap.stream shows them. The chat now counts them, and still rejects a receipt that carries a hash for some other request.
- **The lock screen no longer says “Locked since your browser closed” after you press the lock button.** With auto-lock on Never, every lock got that line, because a browser close was the only lock it had in mind. Sidecar now records why it locked, and the line appears only when nothing else did.
- **The notifications sheet no longer opens empty when you open it right after the panel loads.** The notes were arriving a moment after the refresh icon stopped spinning, and only closing and reopening the sheet showed them. It now waits for them.
- **Restoring from the encrypted backup sheet’s PDF file works.** The sheet sets its key on two lines, and the reader took only the first, so the import failed with “Incorrect password, or not a valid ncryptsec key.” It now reads both lines, and a key copied from the sheet in two pieces pastes into the import field as one. Sheets you already printed or saved are read the same way.
- **Zapping a profile that carries a CLINK offer is a real zap now.** The offer panel asked for and paid the invoice without a signed zap request, so the service could only treat the payment as spontaneous: sats arrived and no kind 9735 receipt was ever published, and no client showed a zap. It now sends the same signed 9734 the lightning-address path does, naming the payer, and the offer handoff on a comment sheet carries the same disclosure the zap handoff has — another wallet scanning the QR pays the author, but only this panel's payment zaps the comment.
- **A moved CLINK offer is followed once instead of failing.** Error code 3 may carry `latest`, a fresh `noffer1…` string; Sidecar now retries against it without rewriting the stranger's profile, refuses a successor that does not decode, and never follows a chain longer than one.
- **You can zap another account in your own keystore.** Sending was blocked on every account you hold, so one of your accounts could not pay another. Only the account you are signed in as counts as you.
- **A profile opened from search shows its CLINK offer.** The offer string, cut short and copyable, now sits under the address the way it does on your own profile.
- **The composer’s emoji picker starts clean each time it opens.** A search stayed in the field after you picked an emoji, so the next open showed the same word and the same results. It now clears on every close, and the group you were browsing stays put when you had not searched.
- **The offer to make Sidecar your default Lightning wallet waits until you have added a wallet.** It could appear during setup, over the screen that creates the keystore, when another wallet extension answered on the open page. The page is remembered, and the offer comes once your first wallet is connected.
- **The source archive holds CLAUDE.md out along with AGENTS.md, and the build stops on links that point at nothing.** CLAUDE.md is a link to AGENTS.md, and holding back only AGENTS.md left an empty CLAUDE.md in 1.16.5’s first build.

### Documentation
- **The CLINK entry in `WALLET_BACKENDS.md` records what actually happened.** The spec never became a NIP — the PR was closed unmerged in June 2025 — and the payer side shipped in #359 rather than staying held; the lightning.pub / ShockWallet assessment behind it now ships with the repo as `docs/lightning-pub-shockwallet-integration.md`, with CLINK Debits parked and tracked in #551.

## [1.16.5] — 2026-11-01

### Added
- **EXIF data is stripped from photos before upload.** A photo’s EXIF data, and the other metadata embedded with it, can include its GPS location and camera details. Sidecar removes it before any upload, profile and banner pictures included, and the picture and its colors are unchanged.
- **Panel zoom.** Settings → Appearance has a minus button, the current size and a plus button, in five steps from 80 to 120 percent. The size in the middle resets to 100. It scales the whole panel, and Sidecar remembers it.
- **An emoji picker in the composer,** in the panel and in the expanded composer. It opens under the toolbar with nine groups and a search across all 1,914, and a tap puts the emoji in at the caret.

### Changed
- **The composer’s toolbar is a row of icons.** Media, GIF, Emoji, Poll and proof of work share one line, each named by its tooltip and for screen readers. Proof of work shows its bits as a badge on the pickaxe, and a small X while it is off. The panel’s Expand button is four corner brackets.
- **Brownstone is redrawn** with carved stonework and brass details, set in Libre Caslon.
- **A pasted photo uploads as a JPEG.** The clipboard turns a photo into a PNG many times its size, and a large one is now re-encoded before upload, keeping its colors, HDR photos included. Screenshots and anything with transparency stay PNG.
- **Auto-lock counts time away from your computer,** not time since Sidecar last signed. Reading in a client for longer than the setting no longer finds Sidecar locked at the next like or reply, and Sidecar locks when the computer has been idle that long. A locked screen counts as time away. The browser’s idle permission is new for this.
- **A narrow panel folds its topbar icons behind a tray,** and the wallet’s Send and Receive stack, whether the width is short because of panel zoom or a narrow sidebar.

### Fixed
- **A pasted account’s name and picture show the moment it imports,** instead of waiting on the slow relay path.
- **Uploads reach your own Blossom server more often.** A large file gets more time before Sidecar gives up on the server, and a relay that is slow to return your server list no longer sends the upload elsewhere. When your server does refuse a file, Sidecar says why before using nostr.build.
- **The expanded composer’s preview updates when you remove or add an attachment,** instead of after a trip back to the editor.
- **Turnstile’s and Departures’ lock screens look as they did at launch.** The longer “Locked since your browser closed” message no longer lifts the logo into Turnstile’s Uptown sign, and the Departures clock and board are back where they were first placed.
- **The bell’s Polls tab counts only live polls.** One old poll no longer holds a (1) on the tab forever.
- **Rows that clipped in a narrow panel now read whole.** Overview values end in an ellipsis instead of losing their start, the wallet’s badges and price range keep their figures together, a signing row’s host and age wrap as pieces, and the relay question keeps its labels.

### Documentation
- **AGENTS.md is the canonical rules file for contributors and tools,** and CLAUDE.md points to it. A pull request is not opened without asking first.
- **The release checklist has a theme check,** next to the wallet check, with a sweep page that shows every theme’s surfaces side by side.
- **The release checklist has a lock-screen check,** a sweep page that shows every theme’s lock screen and measures whether any decoration touches the logo, the message or the PIN form.

## [1.16.4] — 2026-10-29

### Added
- **A zap’s payment details link to the note it landed on,** opened in your own client: zaps you received, and zaps you sent from a site or from the panel.
- **Sidecar offers, once, to pay invoices on any page.** The first time a site you are not signed in to shows an invoice in a payment panel, a card asks. Turning it on is confirmed in Sidecar, never on the page.

### Changed
- **Notifications load the newest first.** Opening the bell asks for the latest, and Load more fetches older ones from your relays as you ask, past the old one-week limit. The badge counts the newest screenful, with a + when there is more.
- **A sign card names what it signs,** “wants to sign: Reaction”, on the panel and the popup alike.
- **Recent activity copies an event’s ID** where no client can show the event, such as a relay sign-in or an app’s saved settings, instead of opening an empty page.
- **A site that asks for your public key many times at once gets one card.** Your answer to the first covers the rest.
- **Payment details call a zap’s comment or an invoice’s description a “Message”,** since a note is the Nostr post.
- **Poll results count voters whose ballots sit off the usual relays.**
- **The wallet directory lists self-custodial wallets first,** and its Ecash and Spark descriptions are corrected.

### Fixed
- **Zapping from a notification finds the person’s lightning address** on the relays they publish to. It said “They have no lightning address” for people who have one, and it now loads in a second or two.
- **The Accounts overview no longer says a backed-up wallet is not backed up.** A backup check that cannot finish says “Couldn’t check”.
- **A sign card the auto-lock catches asks for your PIN** instead of failing to sign, and a request left unanswered too long tells the site it timed out, not that you rejected it.
- **Relay addresses pasted with https:// are corrected, not saved broken,** and Sidecar checks a relay before adding it, asking first when it cannot reach it.

### Documentation
- **The changelog opens with the latest release,** not an empty Unreleased heading.

## [1.16.3] — 2026-10-26

### Added
- **Copy a poll’s event ID, link or JSON.** The poll results sheet has a ⋮ at the end of the question, the same menu a notification row carries.
- **Nostr Vault joins the app directory.**

### Changed
- **Poll results find more votes.** The clients most people vote from file ballots on their own relays rather than the ones the poll names, so Sidecar also asks four large public relays for them.

### Fixed
- **Notes and replies from the full-size composer reach your own relays.** It posted to Sidecar’s default relays when the panel had not handed it your relay list, and counted a relay it could not reach as published. It now posts to the relays your account names, counts only the ones that accepted the note, and “Published to N relays.” opens onto which relays accepted it and why the others did not. Highlights post the same way, and a relay that asks for sign-in gets one.
- **The “your note is live” link points at relays that have the note,** in the composer tab and the panel, and the panel’s banner shows the same relay row when some relays refused it.
- **A wallet that lists a primal.net relay among others can be connected.** Only Primal’s own connection strings are refused now.
- **The Plebs vs Zombies icon shows again** in the app directory.

### Removed
- **Seven unused CSS rules.**

### Documentation
- **Why cashu.me is not listed as a wallet** is recorded in WALLET_BACKENDS.md: its wallet answers only while its app is open.

## [1.16.2] — 2026-10-25

### Added
- **Blitz and LNbits join the wallet directory,** and Blitz sits under a new **Spark** filter. A Spark wallet is self-custodial on the Spark layer 2: you hold a key and can exit to Bitcoin.

### Changed
- **The panel opens lighter.** The 1.65 MB video-player library loads on the first livestream you play, not every time the panel opens. A plain video link never loads it, and a failed load is retried on the next play.
- **The account Overview folds while the video player is open,** so more of the panel shows beside it, and returns as you had it when the player closes. Opening it by hand beside a video is honored.
- **The wallet balance refreshes every minute, not every 30 seconds,** and only while a balance is showing.

### Fixed
- **A Blitz wallet no longer fills your lock screen with alerts.** Blitz answers every wallet request with a push to the phone, so Sidecar's balance polling raised an alert every half minute. Sidecar now recognizes a Blitz connection and never polls it. Its balance is read when the panel opens, after a payment, and when you tap refresh.

### Added
- **A first-time offer to pay invoices on any page.** The first time a payment panel’s Lightning invoice appears on a site you are not signed in to, Sidecar says it can pay it and asks: **Pay on any page**, **Only sites I’m signed in to**, or **Not now**. **Pay on any page** raises a question in the side panel, over whatever is open, and turns on **Show on unconnected sites** only when you tap **Turn on** there; a page cannot turn it on itself. The card waits for your answer and leaves with either one. **Only sites I’m signed in to** ends the offer and changes nothing else, and **Not now** asks again on the next invoice.

## [1.16.1] — 2026-10-21

### Added
- **Always allow an event type for a site.** The approval card for a kind that can carry a standing grant has a checkbox, **Always allow this event type for this site**. Ticking it turns that one approval into a grant: later signing requests of that kind from that site, as the account that approved it, sign without another click. A grant covers one account on one site, and when the event carries a `d` tag it covers that one record rather than the whole kind. It applies to signing only, never to encrypting or decrypting, and a locked Sidecar still asks for your PIN. Profiles, follow and mute lists, relay lists and the other replaceable kinds, deletions, zap requests, relay auth and wallet control never offer the checkbox. The Activity tab lists what each site signs without asking, with a ✕ to revoke, and forgetting a site clears its grants.
- **A payment card can pay from another account.** A website payment paid from the account the site is bound to, and its card gave no way to change that. The card now lists your other accounts that have a wallet connected; pick one to pay this payment from it. A line under the list, **Use {name} for all further payments on this site**, keeps the site on that account from then on. It is unticked by default and takes effect when you approve, so a payment that fails afterward changes nothing. Silent payments never change account, and keysend and boost cards are unchanged.
- **One payment bar for every payment.** Zaps from a stream, a profile or a notification, Send, offer payments, and payments started from a website all land in one small bar at the foot of the panel, built like the mining bar: one live line while the payment runs, and a short result when it ends, wherever you have gone in the meantime. No sheet has to stay open while the money moves. A payment on its way cannot be cancelled, so the bar has no Stop button; tapping it dismisses a finished result, never a live one.
- **Open a stream from its address, and copy one.** The stream box takes an naddr as well as a URL: it looks the announcement up on your relays, waits a moment for more answers, and says so when the address is not a stream or cannot be found. Every stream row and the details header have a copy button under the bookmark that puts the stream’s naddr on the clipboard, so a stream can be sent to someone and opened from the same box. A saved video link has no announcement behind it, so it gets no button.
- **Use Sidecar for Lightning on pages another wallet claimed.** When another wallet extension answered first, a page’s Lightning payments went to it. A new setting, **Make default Lightning wallet**, off by default, makes Sidecar answer instead, and when Sidecar sees another wallet already holding a page, the panel offers once to switch. Either answer ends the offer; the setting stays in Settings for changing your mind, and it applies when a page loads, so a choice holds across reloads. A page cannot answer for you.
- **The composer says when it is replying.** In the tab, a reply looked like a new note. The quote block now starts with a **Replying to** label, in the tab and in the panel; the button says Reply for a reply and Post for a note; and the label row ends with KIND 1 or KIND 1111, so you can see which kind the reply will go out as. It is read from the same code that builds the published reply, so it cannot disagree with what is sent.
- **Search the Welcome directory by word.** A search box sits above the category pills. Every word you type has to appear in a card’s name, address, description or category, in any order and any case, and it works together with the category choice. Escape clears it, and a line says when nothing matches.
- **Eight new apps in the directory.** Conduit Market and Conduit Merchant Portal under Commerce, The Curious Pair under Media, Anagram and Armada under Social, and zapMeaCoffee for Lightning tips, Magic Internet Math for math courses and Fanfares for selling content for bitcoin. Seven descriptions are shorter, so every card fits in three lines.

### Changed
- **The help guide opens with two buttons,** Explore apps and Pick a wallet, and has sections on Allow all, why there is a Reject all and no Approve all, and on always allowing an event type.
- **The Auto-lock hint says what idle means:** nothing signed, approved or written in the panel. The card for a batch of signing requests says that one tap signs every event listed, and the data recovery credit carries the Lazarus wordmark.

### Fixed
- **A stream’s host shows their own name and picture.** Opening the Past list read every host’s profile through connections of its own, about 150 for twenty rows; relays refused many of them, and a refused lookup read as “no profile,” so a host could appear under a made-up name with the stream’s artwork, and a row could lose its avatar. The list reads its hosts in one batch, 11 connections instead of 153, with pictures in about a second and a half, and asks again for a host nothing answered for.
- **Allow all no longer covers a profile, a follow list, a mute list, a trust list or a zap request.** A burst of those shared one button, so one tap could sign a replacement follow list the card only previewed as a row, and the overwrite warning never ran for the ones queued behind the first. A zap request’s amount rides in tags a batch row does not show. Each of these kinds now gets its own card, with the warning where it applies, and the batch card says why there is no Approve all.
- **Typing an email or a Lightning address no longer opens the mention popup.** It opens only when the @ starts a word, the same rule bare npubs follow, so a pick or an eager Enter can no longer splice a mention into the middle of the address.
- **The post receipt no longer blocks new notes and replies.** After posting from the expanded composer, the “Your note is live” tab stood in the way: Compose focused it instead of opening a new note, and so did replying to a notification. A finished tab now stands aside, restarts on the new draft when you have asked for the expanded composer, and no longer saves an empty draft over the one the panel had just written.
- **The approval card keeps its scroll to itself.** A wheel over a short card, its pinned buttons or its dimmed edge scrolled the blurred panel behind it, and the card’s last line stayed dimmed even scrolled to the bottom, because its bottom padding was shorter than its fade. Both are fixed in the panel and in the popup window.
- **A refused payment says why.** An expired invoice is read off the invoice itself, with no wallet call. One that may already be paid is checked with a short read-only lookup, and a refusal the wallet cannot explain reads “The invoice may already be paid or no longer valid.” Every other refusal keeps the wallet’s own words, and the money stayed put either way.
- **A stream whose announced image fails to load gets a thumbnail again.** The code that set the host’s picture and banner referenced two layers it was never handed, and threw, so nothing showed. The announcement’s own `thumb` tag, the stream’s live frame, is read as well: the order is now image, thumb, banner, then the host’s picture.
- **Forgetting a site ends its standing approvals.** Removing a site left its 60-second content and decrypt windows and any timed auto-sign grant alive, so a forgotten site could still sign without asking. Removing a site now clears its windows and revokes its grants, and Forget all sites clears every one.

## [1.16.0] — 2026-10-13

### Added
- **Live video.** Watch livestreams and replays in a player above the panel. Open the radio icon to browse **Live**, **Upcoming** and **Past** streams, or paste an HTTPS media address. The list loads more as you reach the end, with a **Keep looking** button when an older search finds none. Click **Live** at the top left of the player to show or hide it, and the title opens About stream. Save streams as bookmarks, which back up encrypted to your account and restore on another browser, with your local bookmarks kept either way. Chat with the host, with replies, mentions and reactions signed by your account, and zap the stream or a comment. The player shows viewers, the verified zap total, top zappers and how long the stream has run. The zap total pulses while it counts and grows as more relays answer, with a plus only when it is hard to pin down. Click the total or the bolt to open the zap sheet and the bolt again to close it; the sheet puts itself away once a zap is on its way, and pressing chat or another player control closes it too. A scheduled stream opens its details and can be bookmarked before it starts, and an ended stream plays its recording when one was published. Playback keeps going as you move around Sidecar, lock it or approve a signature, and closing the player stops it. **Enable live video** in Settings turns it off.
- **Four new themes.** Jazz Age and Departures join the dark themes, and Ben Day and Turnstile the light ones, for twenty in all.
- **Longer auto-lock.** Auto-lock can wait 30 minutes, 8 hours or 24 hours, and **Never** is now **When browser closes**, last in the list, which says what it does: your PIN is still asked once per browser session. The 1-minute choice is retired; an account that already chose it keeps it.
- **Mute a person, a note or a thread from the notifications panel.** The ⋮ menu on each notification has **Mute** for the person, **Mute this note and replies**, and **Mute the whole thread**, each with a second tap to confirm. A zap offers only the person who sent it. A mute goes into the encrypted part of your mute list, so no one reading the list sees who you muted. Everything else on your list is kept as it is, and nothing is written if your list or its private entries cannot be read first.
- **Follow, unfollow, mute and unmute from search.** Each search result, and the profile card it opens, has a follow button and a mute button, drawn as icons. Following takes one tap and the icon changes at once; muting and unmuting take a second tap. Unmuting removes a person wherever they are on your list, including mutes made in other clients. A follow or unfollow changes only that one entry of your follow list, relay hints and petnames included.

### Changed
- **A new layout for the profile card.** One row of icons under the name: follow, mute, a bolt for Zap, and a link out to your client. Pay offer is inside the Zap panel, the lightning address sits above the bio with a thin line between them, and the card closes from a corner X.
- **A saved draft says so when signing interrupts it.** When a signing request interrupts the composer in the panel, “Draft saved” appears once the encrypted draft has been written.
- **Writing a note and commenting on a page are in the compose menu.**
- **The streamer’s name and picture open their profile card** in the panel, as chat names do.
- **Sidecar bundles the full HLS.js build** to play live video, with its source and hash recorded and checked at build time.

### Removed
- **Imwald is gone from the Welcome directory.** The app has shut down, so its entry and icon no longer ship.

### Fixed
- **The wallet’s history updates when a payment arrives.** A received payment moved the balance and raised a toast, but the list only caught up when you reopened the wallet.
- **Clicking into a notification’s zap form no longer opens the note.** The message and amount fields sent your client’s tab to the note.

## [1.15.9] — 2026-10-07

### Fixed
- **Uploads find your own Blossom servers in both composers.** Server discovery now includes the account’s declared relays, including write-only relays, while honoring the bootstrap setting. A failed or empty lookup is retried on the next upload instead of sending uploads to nostr.build for another five minutes. The shared discovery fix also applies to profile images.
- **The full-size composer’s toolbar holds still.** Uploading media keeps the Media label and shows its progress shimmer; cycling PoW no longer shifts the other buttons.

### Changed
- **Close sits in the full-size composer’s top bar,** using the same control as Settings and staying available during mining. Saved drafts take the card’s corner, aligned with its content padding.

### Documentation
- **Recorded the theme and font size audit.** The measurements, licensing considerations and optimization options are documented; the font-conversion experiment remains unshipped. No fonts, theme artwork, permissions or application-code minification change in this release.

## [1.15.8] — 2026-10-05

### Fixed
- **Mentions and quotes written in the full-size composer reach the people in them.** A mention went out with no tag to notify the person, and a quoted note with no tag to link it, from the full-size composer's first release; notes written in the panel always had both. The full-size composer also leaves off the client tag when Settings says to.
- **A pasted npub or nevent counts as a mention or a quote.** It used to need a `nostr:` in front: without one, the preview showed a quote that went out as plain text. Sidecar adds it at Post, in both composers and in web comments.
- **The full-size composer's preview shows people's names**, including your own other accounts, where it showed npubs.
- **A post can no longer get stuck on "Found it. Posting…".** A relay that does not answer within 12 seconds is skipped, and the screen counts the seconds while it posts.
- **The default avatar's orange slice sits in the middle of the circle** everywhere, where some views drew it clipped at the edge.

## [1.15.7] — 2026-10-05

### Fixed
- **The special edition card appears after an update.** It waited for the "Updated to" card to be dismissed, and dismissing that card never brought it back until the panel happened to redraw, so most people updating to 1.15.6 were never offered Sleepy Hollow. Both cards stand together now, the update card on top.
- **Sleepy Hollow's great tree stands in front of the drifting clouds** on the lock screen again, where the clouds had been crossing its branches.

## [1.15.6] — 2026-10-04

### Added
- **Special editions: themes for a season.** A special edition is worn only while its season lasts. When one arrives, a card on the Accounts tab offers it once, with a preview. It goes on over the account's own theme rather than replacing it, so choosing any other theme, or **Back to** your own, takes it off, and the end of the season does too. While it is in season it has a place of its own at the top of the theme gallery, and it dresses the approval window and the pay card as well as the panel. Settings → Appearance → Special editions turns the card off.
- **Sleepy Hollow, the first special edition (October 1 – November 8).** After Washington Irving's tale and the engravings that illustrated it: the Hollow at night in silhouette, a harvest moon behind the great tulip tree, and the Horseman on the ridge with his pumpkin alight. Its type is IM FELL English, and its balance lights up like a lantern. The lock screen drifts its clouds and drops its leaves, and keeps still under Settings → Reduce motion. Where text runs over the scene, the moon and the pumpkin dim.
- **GIFs in both composers.** A GIF button beside Media searches nostr.build’s GIF index, with topic chips to start from and suggestions as you type. A GIF you pick is attached by its nostr.build link, so nothing is uploaded, and its title becomes its description, which you can edit. Like Media, it stands aside while a poll is open.
- **Highlight a passage from any web page (NIP-84).** Select text, right-click, and choose **Highlight with Sidecar**. A small window shows the passage, the page it came from and the paragraph around it, which is published with it unless you leave it out, and takes an optional comment. Post publishes it as the active account to its write relays, with line breaks kept and a passage too long to quote whole refused rather than cut.
- **The signing card reads web-of-trust provider lists.** Turning on a web-of-trust service asks Sidecar to sign a NIP-85 provider list (kind 10040). The card used to call it an unrecognized kind; it now names it and shows which provider and relay the list points to, and which scores each provides. Turning a service off publishes an empty list, which also drops every other provider it named, so that case is spelled out, and once Sidecar has signed a list, emptying it gets the same erase warning as a blanked mute list.
- **Sidecar asks before posting the same note twice.** An identical note from the same account within fifteen minutes turns Post into **Post it again?**, which waits two seconds before it can be pressed. Any edit puts it back.
- **The About card notes when Sidecar was established.** The first commit landed at block 954179; the About card and the README say so, linking to the block on mempool.space.

### Changed
- **Speakeasy is quilted.** Its wall is diamond-quilted velvet with lavender stitching, and the wallet card is lit by a lamp above it, with the balance set in gilt.
- **Notifications stay current.** The bell asks the relays again once the panel has settled and whenever you open it, so it no longer sits days behind until you press refresh.
- **The quick reaction row is kept per account,** so reacting as one account no longer reshuffles another’s, and a reaction counts as soon as you pick it.
- **A long account list stays in reach.** Past three accounts the overview starts collapsed, and the active account scrolls into view, clear of the compose button.
- **A smaller download.** The theme fonts ship as WOFF2 and the help guide’s pictures as WebP.

### Fixed
- **Sites that sign you in through a login library work with Sidecar.** Some libraries put their own layer between the page and your signer extension. Sidecar now lets them, as most signer extensions do, where before the library stopped and its login button did nothing. The same goes for wallet libraries and Lightning payments.
- **Notifications name their senders.** Senders are looked up where their profiles actually are, so rows show names instead of npubs, including rows that arrive while the bell is open.
- **A profile opened from search shows the person on the first try,** instead of a bare npub until a second search.
- **A minimized post says when it goes out.** The mining bar reads **Found it. Posting…** with Stop disabled, then **Posted.**, where it used to offer to cancel a note that was already on its way.
- **A kind 1 reply to one of your comments is labeled a reply to your comment,** not to your note.
- **The About card shows its creator’s name** rather than an npub when relays are slow.
- **Hover states read clearly in every theme.** Nixie's "Try the composer" hover was translucent and lit a color nothing else in the theme uses; it now brightens to Nixie's own gold. Werkstätte's profile editor drew the banner preview as an oval; it is a rectangle again. And five themes' balloon hovers stepped too faintly to register; each now moves clearly, with its text kept at or above 4.5 to 1.
- **Imwald’s icon in the app catalog** loads again.

## [1.15.5] — 2026-10-02

### Added
- **Replies and polls in the full-size composer.** Expand now opens a reply in the tab, with the note you are answering above the editor, and a poll as well as a note. If the handoff ever fails, the tab says the reply is attached to nothing rather than opening a blank note. (#432)
- **Always use the full-size composer.** A switch under Settings → Posting, and in the full-size composer's footer, opens notes, replies and polls there instead of in the panel. The two switches stay in step. (#432)
- **Saved drafts.** A folder beside the close button, in both composers, lists this account's other drafts that have something in them: your note first, then replies, newest first, with a count on the folder. Picking one saves the draft you are on and opens that one, reply target and all, and each has a delete that asks before it deletes. A draft open in the other composer is left out. (#432)
- **Code in a note reads as code,** inline and in blocks, with a copy button on each block, in previews, quotes and notifications. (#432)
- **The note you are answering can be read in full.** Show more opens the rest of a long one, and a photo in it opens at full size. (#432)

### Fixed
- **A pasted image uploads in the full-size composer,** as it does in the panel, instead of appearing in the editor at its own size; pasted text arrives plain. Neither composer lets a paste attach to a poll. (#432)
- **The full-size composer no longer flashes the default theme when refreshed.** It opens in the theme it last used and shows the card once it is built. (#432)
- **The panel composer keeps its close button after Resume draft,** and a posted reply is called a reply, not a note. (#432)
- **The tab underline stays on Accounts when the panel snaps back to it.** (#429)

### Changed
- **Auto Zaps start at 100 sats a zap,** and 10,000 a day, down from 200 and 20,000. It is what Settings starts from and what turning Auto Zaps on from a payment card sets, so that offer now appears for zaps of 100 sats or less. A limit you already set is kept. (#433)

## [1.15.4] — 2026-10-01

### Added
- **The reaction picker learns your favorites.** The row of eight above the picker becomes the eight reactions you use most. A reaction counts once it is sent, and the count is kept on this device and never published. Each default starts as if used once and anything else needs two uses to get on, so one unusual reaction does not push ❤️ off the row, and the row does not move while the picker is open. (#421)

### Fixed
- **Notifications arrive with bootstrap relays off.** Once "Use bootstrap relays" was off, 1.15.3 read notifications only from the account's own relays, and many clients leave a reply on their own relays rather than in the recipient's inbox, so replies and reactions that 1.15.2 showed went missing. A new switch under it, **Use them for notifications** (on by default, and recommended), keeps reading the bootstrap relays for notifications; reading publishes nothing. The bell also sends all its filters in one request per relay instead of one per filter, up to 14 at a time before, which was enough for relays that limit requests to cut it off. (#420)

### Changed
- **The Bootstrap relays heading names the account it applies to,** and the setting's second hint paragraph is gone. (#420)

## [1.15.3] — 2026-10-01

### Added
- **Bitcoin only.** A switch under Local currency, in Settings and on the wallet screen, takes local currency out of Sidecar: tapping your balance cycles sats and BTC, the currency picker is hidden, and no exchange rate is fetched. The currency you had chosen is kept, so turning the switch off brings it back. (#407)
- **Pay a Lightning link on sites not signed in with Sidecar.** The pay button's switches, under Settings → Apps & browsing, are now **Show on Nostr sites** (on, as before) and **Show on unconnected sites** (off by default). With the second off, tapping a `lightning:` payment link on such a site, such as the Pay in wallet button on a BTCPay checkout, offers to pay it with Sidecar, and the approval can turn the setting on; **Don't ask again** leaves those links to your other wallet app. With it on, the tap opens Sidecar's pay card instead of launching another wallet app, and payment pages there get the small corner button, never the full-screen card. The card's **Open in another wallet** hands the invoice to that app when you would rather use it, and every payment still waits for your approval. (#409, #410)
- **A ⋮ menu on every notification.** It shows the event's kind ("Kind 7 · Reaction") and copies the event ID as an `nevent`, the sender's npub, the parent note ID (the note a reply, reaction, repost or zap points to), the link, and the event's signed JSON. Reactions and zaps offer only the parent note ID. (#414)

### Fixed
- **Loading spinners can be seen turning on every theme.** On the light themes the spinner's ring and its moving arc were both dark, close in tone, so it looked still. The ring is now a faint tint and the arc the theme's accent. (#417)
- **An upload in progress is easy to see.** The Media button keeps its strength while a file uploads, with angled stripes of the theme's accent running across all of it, where only its label used to shimmer, faintly on a light theme. (#417)
- **The zap bolt is the same lemon yellow in every theme.** It was drawn in each theme's accent color, so on the light themes the lightning came out brown, blue, green or black. The panel and the pay card on a page now strike in one yellow everywhere, with a white-hot core down its middle, and Film Noir in white. (#416)
- **A wallet backup you just saved reads as saved.** The backup was published to your account's relays from its relay list but checked on the relays in Settings alone. When the two differed, or with bootstrap relays off, the check kept finding the previous wallet's copy and said the backup was a different wallet, however many times you saved it again. The check now reads the relays the backup is written to. (#415)
- **Replies delivered to your inbox show up in Notifications.** The bell listened only on the bootstrap relays, but clients that follow relay lists deliver a reply to the read relays in yours, so a reply that landed only there never appeared, though clients reading your inbox showed it. Notifications now read your inbox: the read relays in your list plus the bootstrap set, the declared relays alone with **Use bootstrap relays** off, and the bootstrap set alone when no list is known. (#411)
- **"Balance unavailable" clears once the balance loads.** If the first read of the balance failed, the card kept saying so under the balance after a later refresh succeeded, with the Reset connections button still beside it. Every successful read now clears it. (#413)
- **Your relay list survives a relay that answers with someone else's.** A reply made only of lists signed by other accounts was read as "this account has no list", which was cached for the session and deleted the list Sidecar remembered. It now counts as no answer, so the remembered list stands in.
- **A payment you just made shows up in Recent transactions.** The history was checked the moment a payment returned, and some wallets report a payment settled a few seconds before they list it, so it did not appear until the wallet was reopened. Sidecar now looks again a few seconds later. (#409)
- **Film Noir's balance reads as one piece of lettering.** Each digit cast its own title-card extrusion, and each one fell across the face of the digit to its left, so the figure looked like overlapping letters. The extrusion now falls behind the neighboring digit, and behind the currency symbol too. (#408)

### Changed
- **The lock screen asks for your PIN in one short line:** "Enter your PIN to unlock."

## [1.15.2] — 2026-09-29

### Fixed
- **Open tabs stay connected when Sidecar restarts.** An update, turning Sidecar off and on, or the browser repairing the install cut every open tab off from Sidecar, and the browser does not reconnect tabs that were already open. A client kept open for days, such as Jumble, then failed every signature with "Sidecar was updated — reload this page to reconnect", even on days with no release. Sidecar now reconnects open tabs itself after any such restart, so they keep signing without a reload. "Sidecar was updated" now only appears when that is what happened. (#400)
- **Sidecar warns before signing another account's follow list.** A client whose own account switcher has a different account selected than Sidecar can build that account's follow list and ask Sidecar to sign it as the one Sidecar is using, which replaces its list with someone else's: 30 follows became 1,096 in one tap. When a site's follow list grows by at least 300 at once and at least doubles, the approval now says it may be another account's list, and approving it takes the same extra step as a wipe. With more than one account, every warning about a follow list, mute list or profile names the account it is about. (#404)

## [1.15.1] — 2026-09-28

### Fixed
- **The expanded composer's text field is readable in Industria.** The composer that opens in a tab writes into its own editor, which is not an input field, so it missed the rule that gives each theme's fields their color and fell back to the default dark purple. In Industria, a light theme, that put dark text on a dark field. Industria and Metropolis now give it their own field color.
- **The expanded composer's backgrounds are drawn at the panel's scale.** Every theme's background is drawn for a side panel about 360px wide, and several were sized to the page, so a tab four times as wide drew them four times as large. Constellation now lays a wider plate of the same sky, Wabi-sabi a larger break that does not repeat across a desktop window, Metropolis its fan at close to the panel's weight, and Populuxe its tile at a panel's width.
- **A stray line no longer runs across Constellation's icon row.** It was the scale rule engraved along the top of each star plate, which the panel's top bar sits over.
- **Refreshing the wallet no longer blinks the history away.** Refresh redrew the whole card and list, so every press emptied the history and filled it again. It now updates the balance in place and adds new transactions to the top of the list, and a history that failed to load loads when you refresh. (#389)
- **"Approving this often? Trust this site" only appears beside a Trust button.** It showed on approvals that hide Trust, such as a site signed in with more than one of your accounts, where trusting the site cannot stop the question. (#394)

### Changed
- **Film Noir is strips of film laid across each other.** Each strip is tipped a few degrees off true and overlaps its neighbors, casting a soft shadow where it lies over one, in the panel and the expanded composer alike. It replaces a single frame at the panel's width, which turned into a grid on any wider page.
- **Speakeasy's expanded composer has the same dark top bar** as the guide and the app directory.

## [1.15.0] — 2026-09-27

### Added
- **Two new themes, both from Japanese art.** *Wabi-sabi* (dark) is a piece of stoneware that broke and was mended with gold: slate stoneware, ash glaze and iron speckle, with kintsugi seams running through the field. It is set in Yuji Syuku, a brush-drawn face, and the balance surfaces out of the glaze and catches the light the way gold dust does on fresh lacquer. *Ukiyo-e* (light) is the woodblock sky: seigaiha waves over a sky that grades from pale blue to a yellow horizon under a band of Prussian blue, with the yellow-green of Hokusai's cliffs as its accent. It is set in Kaisei Decol, a title mincho like the lettering in a print's cartouche, and the balance rises out of the water on a slow swell that travels across the figure and settles.
- **Two more themes, the sky and the forest floor.** *Constellation* (dark) is a plate from an engraved star atlas, gold on black, drawn from real star positions: the season's evening sky, one of four plates, Orion in winter, Leo in spring, the Summer Triangle over Sagittarius in summer, and Pegasus with Andromeda in autumn. Prose on the chart is lettered the way a map is, with a halo of the plate's black round every glyph. It is set in Cormorant Garamond, and the balance comes out the way stars do at dusk, one digit at a time in a scattered order, each flickering as it steadies into gold. *Mycelium* (light) is the network under a forest floor, a sepia pen drawing of strands fusing into cells over graded loam, with moss and eucalyptus accents and the fly agaric's red for the balance and the unread badge. It is set in Fraunces, soft cut.
- **Settings → Relays points to your relay list.** The list you publish (NIP-65) is edited on the Profile tab, and Relays showed only the bootstrap set, which is easy to take for your own. Relays now opens with **Edit relay list**, which lands on the Profile tab's relay editor.
- **On this day.** The foot of the Accounts tab carries a line of history for today's date: something that happened at least 75 years ago, one or two sentences, from a hand-checked list with at least one entry for every day of the year. Which line you see is chosen per account, so two accounts get different lines on the same date and each keeps its line all day. The share button opens it in the composer, prefilled and editable, never a silent post. It is on by default, with a switch under Settings → Appearance.
- **The literary quotes can be turned off,** with a switch under Settings → Appearance beside On this day's. With them off, an empty list keeps its hint, a loading one its spinner, and the end of a list says nothing further.

### Changed
- **"NIP-65 only" is now "Use bootstrap relays", and reads the other way round.** The switch sat under the bootstrap list and dimmed it when turned on, so on meant off for the thing beside it. On now means the bootstrap relays are in use; off is what NIP-65 only was. Nothing you set changes: an account that had NIP-65 only on shows this switch off. With it off, the bootstrap list is hidden rather than dimmed, since the account is not using it.
- **Developer moves to the end of Settings,** below Sharing & updates.
- **Film Noir is recut in black and white.** The panel is a close-up of a 35mm print: four perforations down each side of every frame, the frame line under it, and the print aged over all of it, with burns, uneven density, rain, scratches, dust and grain. The theme is grayscale now, status colors included: an error is the brightest ink in the panel, a warning a step down, success another, and each still carries its wording or icon. The only colors left are the Sidecar mark and red for anything that destroys data: the warning before signing an event that erases a list or a profile, the reset, and the delete confirmations. A zap strikes in white. It is set in Noto Serif Display: its titles and the wallet balance in the ExtraCondensed ExtraBold Italic, the lettering of a studio title card, standing off the screen on a title card's deep extrusion, and everything else in the same face upright. In the theme gallery, Metropolis moves up to second and Film Noir follows it.

### Fixed
- **Send shows a pasted invoice before paying it.** Pressing Pay on a pasted lightning invoice paid it at once, with nothing on the sheet about what it was: the amount first appeared in the toast, after the payment had gone out. A pasted invoice now shows its amount, its description and when it expires, in the same card a lightning address uses, and the Pay button carries the amount it will send. The comment field reads **Note (on this device)** on an invoice, since nothing can be added to one after it is made: the note is kept beside the payment in your own history. An invoice Sidecar has already paid says so on the card rather than being sent to the wallet again, and a wallet's own refusal now reads as a sentence. An expired or mistyped invoice cannot be paid, and one that leaves the amount to the payer asks for it and passes it to the wallet.
- **A payment of 10,000 sats or more takes a second press.** Everywhere the panel sends on its own authority (Send, a zap from a profile or a notification, a CLINK offer, and the creator zap), the button asks first: it reads **Confirm amount above** (or **Confirm** beside an amount field) in the secondary style, and once pressed becomes the payment itself, so the press that sends is the one that says so. Changing the amount, or coming back after a pause, asks again. A page's payment of that size always shows its approval card, even on a site with a budget that would cover it, and the card asks the same way.
- **Connected clients are told your relays, not Sidecar's.** A client asks `getRelays()` where to publish, and Sidecar answered with its bootstrap set whatever the account had declared or chosen, so the relay setting worked for posts made in the panel and did nothing for the client you actually post from. In Jumble, with the account set to its own relays only, posts failed on a relay it had excluded. `getRelays()` now answers by the same rule the panel posts by, for the account the site is bound to: your declared relays, plus the bootstrap set while **Use bootstrap relays** is on. A relay list you publish from any client counts from the moment Sidecar signs it. (#274)
- **The account Overview shows a NIP-05 and lightning address set in another client.** It read your profile only from the relays configured in Settings, so a profile that lived on your own relays came back empty, and it cached a read nobody answered as an empty profile for five minutes. Either way the Overview said **Not set** for an identity that was intact. Your own accounts now read from their declared relays and purplepag.es as well, and a read that no relay answered, going offline included, says **Couldn't load** with a retry instead of claiming anything. Going offline also no longer erases the relay list Sidecar remembered for the account. (#378)
- **The Overview stops reading silence as an answer, and gets back what failed.** A relay that connected and then never replied counted as "nothing there", and Following showed 0 for an account following hundreds whenever its relays were slow. Following now shows a dash when no relay answered, and the Overview retries whatever failed when the network comes back or when **Couldn't load** is tapped. The relay-list lookup keeps only the account's own list and runs once per account instead of three times as the Overview opens, and the account row's name and picture read the account's own relays, so they follow **Use bootstrap relays** too. (#380)

## [1.14.1] — 2026-09-23

### Fixed
- **The ✓ ALT chip was unreadable in seven of the twelve themes.** The chip carries its own near-black backdrop so it can sit on any photograph, and the described state tinted its label with `--lav`. That variable is the lighter half of each palette's pair, which is true in the dark themes and false in the daylight ones, so it landed `#1B4C8C` in Par Avion, `#3F3A22` in Werkstätte and `#7A5A18` in Industria: dark ink on near-black, measuring 1.02:1 at worst, which is not dim but absent. Since that chip is the only confirmation you get that a description saved, the release's headline feature appeared to do nothing. The accent is now lifted halfway to white and the backdrop carries more of its own weight, so the worst theme reads 5.4:1 even over a white photograph and each one still shows its own color. Every value involved was individually correct, so the defect existed only in the combination; the theme-contrast suite now resolves `--lav` per theme, composites the pill, evaluates the `color-mix` and fails under 4.5:1.

### Changed
- `REVIEWERS.md` declares `emoji-data.js` to add-on reviewers and refreshes the long-line table, so the source archive uploaded to AMO is self-consistent with what the package contains.

## [1.14.0] — 2026-09-22

### Added
- **Pay a CLINK offer from a profile, and carry your own.** A `noffer1…` on someone's kind 0 is a payment address you ask over Nostr rather than over HTTPS — Sidecar encrypts a request to the offer's own wallet, on the one relay that offer names, and pays the invoice that comes back from your connected NWC wallet. With no wallet connected it hands the offer over as a QR and a copy button instead, the same shape the zap block already uses for a lightning address, because an offer is worth handing to Zeus or ShockWallet whether or not Sidecar can pay it itself. Your own offer sits in the profile editor beside the image URLs and is written under `noffer`, the key bxrd.app writes and Zap.Cooking reads, with `offer` and `clink_offer` tolerated on the way in and cleared on the way out so the same offer never sits under two keys waiting for one of them to be edited elsewhere. Both ways you can be paid now show on your own Profile tab, the lightning address and the offer together, each tapping to copy itself and open its QR. Payer only: an extension asleep in a side panel cannot be awake to answer a request with a fresh invoice, so Sidecar makes no claim on Debits. (#359)
- **Describe your images, the way other clients read them (NIP-92 `imeta`).** Every thumbnail carries an **+ ALT** chip, and the editor behind it autosaves like the rest of the composer. On publish there is one `imeta` tag per *described* image, in the wire shape zap.cooking settled on, and none at all for the ones you left alone — a note of bare URLs publishes byte-identical to before. Attachment URLs also left the prose: an upload lives in the draft's media slot and is appended at publish rather than dropped into the editor as a line of text you have to type around, with a collapsed drawer saying where they went and drag-to-reorder when there is more than one. And a pasted image URL is offered a life as an attachment rather than being converted behind your back: accept and the URL is cut out of the prose and the image joins the strip, decline and the line stands. Old drafts migrate, with the URLs the previous format left in the text stripped on restore so nothing is appended twice. (#341, #351, #352, #353, #354, #355, #356)
- **A site can opt out of the shared-identity confirm.** For anyone who runs one client and switches identity in Sidecar rather than in the client: a per-host switch that stops the "which account is posting" question. Off everywhere until you turn it on, and scoped to one host rather than one account, because the confirm exists on account of the *site's* login shape and not any one identity. It lives in the shared-site sheet, styled as the exception it is, with a warn-colored line saying plainly that posts may not match the client. (#349)
- **The multi-account heads-up can be silenced for good.** The explanatory note around those same confirms is dismissible permanently, per host, for people who have read it and would like to stop reading it. It composes with the opt-out above rather than duplicating it: the opt-out removes the confirm, this one only quiets the note where the confirm remains. (#357, closes #340)
- **Pasted URLs are offered without their tracking tags.** Paste a link carrying `utm_source`, `fbclid` and the rest and the composer offers you the clean one, with a count of what it would drop. Offered, never done: a tracking parameter is sometimes load-bearing, and silently rewriting what somebody pasted is the kind of helpfulness that loses an hour of someone's afternoon. Handles several on one URL, and several URLs in one paste. (#338)
- **Four apps in the directory, and a slot left open.** Brainstorm, Shakespeare, NymChat and the Nostr Protocol Forum, each checked for NIP-07 sign-in before listing rather than taken on description. The grid now ends with a dashed "Your app could be here" card that points at the suggestion form, and that form asks the questions that decide it — NIP-07, NWC, category, icon — instead of leaving them to be reverse-engineered from a candidate's shipped JavaScript afterwards. Slidestr is removed: its host returns no TLS certificate at all, so a browser cannot complete a handshake with it. (#358)
- **A finished poll shows its result, not its age.** The Polls tab listed everything the account had ever posted in rows identical to the pixel, so one still taking votes and one that closed in March differed only by a line of small grey text reading "ended 180d ago" — a subtraction nobody asked to do, beside a vote total that says how many answered but not what they answered. A finished row now carries the winning option and how many of the voters picked it, which costs nothing: the vote query already counted every ballot and was throwing the per-option numbers away. A tie reports as Tied and a poll with no votes reports nothing, because the row is the only place most people will ever read the outcome and inventing one there is worse than having none. The list is in three groups with a heading each — **Open**, **Ended**, and **Untracked** for a poll that set no end date and has aged past thirty days. That third one is the honest part: kind 1068 has no close, so such a poll never ended and can still take a vote, and filing it under Ended would put a close on somebody's poll that nobody ever made. The thirty days are a display rule and only a display rule; every ballot still counts. Ended and Untracked fold away, and a fold is remembered across sessions. Open does not fold, because a control that can hide a running poll is a way to lose one. (#361)
- **Suggesting an app or a wallet asks the questions that decide it.** Two issue forms, one per directory, each requiring what the listing actually turns on: NIP-07 sign-in, NWC, category, icon. They also say which bar is hard and which is soft, since a social client with no NWC zaps is out while a forum is judged without it, zapping not being what a forum is for. Before this the bar lived in a comment at the top of `wallets.js` that nobody outside the repo reads, and candidates were assessed by fetching the site and reading its shipped JavaScript. (#362)

### Changed
- **Mining a post no longer moves the box it is in.** The control that puts a proof-of-work mine in the background is a chevron in the corner now rather than a button with a word in it, so the pane is the same height whether or not the option is there, and the option appears the moment mining starts rather than after a delay that existed to stop the pane growing under your hands. (#337)

### Fixed
- **The wallet's Send button had stopped working.** It did nothing at all — no sheet, no error, no toast — on every account and every NWC wallet, for the whole of 1.13.0. The sheet's builder referred to an element that had been deleted when a payment in flight moved from an inline block to a progress toast; the name survived only inside the Pay handler, a scope the builder cannot see. A sheet is built before it is revealed, so the error stopped it being shown at all and escaped into a click handler with nobody listening, which is why it failed in complete silence. The builders for Send and Receive are now run to completion in the test suite, which is the only way this shape can be caught: the name is right there in the function, and only the engine knows it is in the wrong scope.
- **An upload no longer resizes the composer's toolbar.** Swapping the Media button's label to "Uploading…" made it 21px wider, and those buttons size from their own labels, so starting an upload took 10px off Poll and 10px off PoW. The label stays and shimmers instead — the same rule the PoW button already followed, where "PoW 18" and "PoW off" were made the same width so cycling never moves the row.
- **A thumbnail that lost the upload race is retried rather than left blank.** A just-uploaded file can 404 for a second or two while the host finishes writing it, and the strip renders the instant the upload returns; an image element tries exactly once, so losing that race left an empty cell that stayed empty until something happened to repaint. It mattered more than a blank square, because the URL is in the draft either way and is appended to the note at publish: a thumbnail failing silently is a note about to ship a link nobody checked. Two retries, then the cell says so and can be dropped.
- **Mining takes over the expanded composer rather than greying out the editor behind it.** The card becomes the mine the same way it becomes the receipt a moment later, carrying the bits, the elapsed time, the best difficulty found and Stop, and it holds until the note is actually out — the editor used to reappear for the second or two that signing and the relays take, which read as the note being handed back rather than sent.
- **A client that named its author was treated as having named nothing.** Some clients stamp the intended author's pubkey on an event template, and Sidecar honors it — that is a client saying which identity it means, which beats any guess. But the code recording that fact answered a narrower question, "did we have to move off this site's binding", and the two part company on the commonest case of all: a client naming the same account the binding already holds. Read that way, such a client counted as having named nobody, so Sidecar raised the shared-identity confirm and then defaulted the signature to the globally active account — the one identity the client had just told it not to use. noStrudel stamps the author, so this was a live path to a note published under the wrong account on any host where two accounts had both logged in. (#349)
- **A NIP-05 check that went stale stayed stale for two days.** Some domains serve their `nostr.json` with a 48-hour HTTP cache, and the verify fetch said nothing about caching, so Chrome answered from its own cache: a handle added to a domain's list after the browser first read it showed as unlisted for two days, across every panel reload, with nothing on screen distinguishing "checked and wrong" from "checked on Tuesday". Both readers of that file revalidate now, which matters most for the resolution path, where a stale list hands back a handle's *old* key — an answer about the wrong person. The badge itself is the way to check again: tap it and it goes to the network, past every cache, and repaints with whatever the domain says now. (#348)

## [1.13.0] — 2026-09-17

### Added
- **Name search ranks by who your circle already knows.** Search a well-known name and a global index returns a column of identical rows: same display name, same picture, different keys. Nothing on the row said which one your circle actually knows, and picking wrong means mentioning, following or zapping an impersonator. Results are now in three tiers, someone you follow first, then someone at least ten of your follows follow, then everyone else. The middle tier is the one that matters, because a domain can be bought and ten of your follows cannot easily be persuaded. Ranked rather than filtered, for the same reason the notification bell groups rather than drops: an impersonator is not the only reason a stranger turns up in a name search, and hiding results would make the honest ones unreachable. (#298)
- **Proof of work on your posts (NIP-13).** Off until you turn it on, because unlike most settings this one spends your own time before every post rather than costing nothing. Set per account rather than once for the browser, because what a mine is worth is a judgment about one identity: a public account that relays throttle earns its 22 bits a post, and the account you use twice a week does not. Four rungs, labeled in bits and nothing else: 16, 18, 20, 22. Each step is two more bits, which is four times the work, so one step up means the same thing wherever you are on the ladder. There are no adjectives on them on purpose: a relay that wants proof of work states a number, so a user told "this one needs 20" can act on 20 and cannot act on "High", and four evenly spaced rungs have no natural four-word ladder anyway. Mining runs in a worker rather than on the panel's own thread, so nothing freezes while it works, and it reports how long it has been going and the best difficulty it has reached, with a way to stop. It does not draw a progress bar, because there is no progress to draw: every attempt is independent, so a mine that has run twice as long as average is no nearer than one that just started, and a bar filling up would be a lie about the one thing you are trying to judge. The waits are real and the copy says so rather than quoting the average, since at 22 bits a typical post takes about ten seconds and one in twenty takes the better part of a minute. The nonce commits the difficulty it aimed for, which is what lets a reader reject bulk spam that got lucky at a level it never targeted. Settings holds the lasting choice, and the composer's own button changes it for a single post, since 22 is worth reaching for occasionally without signing up for it on everything.
- **Polls (NIP-88).** The composer can post a poll instead of a note: the text you write becomes the question, and the block below it holds the choices, whether more than one can be picked, and how long it runs. Polls default to twenty-four hours, which is ours rather than the spec's, because NIP-88 leaves the end date optional and a poll that never closes never has a result. A day is what Twitter defaults to and what Amethyst's own composer opens on, and it is what people mean by asking. It is only a default: any of seven durations from an hour to thirty days, a specific date and time, or no end date at all, which says plainly that it is not recommended rather than refusing it. The long end of that list is where we part company with Twitter, which stops at a week, since a poll about something slow is a real thing to want. The choices are shown again on the review countdown, since that is the last screen before it publishes and an option nobody meant to add is invisible anywhere else. The editor also says plainly that some clients cannot show polls, because a kind:1068 is not a note: a client that has not implemented NIP-88 renders nothing at all, so the poll never appears in a feed filtered to notes and the silence that follows is indistinguishable from nobody caring. Votes are counted where the poll said they should be published, on the account's own write relays, capped at four so the same ballots are not scattered wider than they can be gathered back.
- **Votes on your polls arrive in the bell**, and open the tally rather than a web client. Every other notification hands off, because the thing being pointed at is a note and notes read better where notes read; a vote points at a number that has to be counted from every ballot, which is the one answer a link out cannot give in a tap. They are collected two ways on purpose: Jumble puts a `p` tag on a vote and some clients do not, and NIP-88 never asks for one, so a vote is matched by the poll's own id as well. Either filter alone loses a whole population of voters, and which one depends on what the voter happened to be using.
- **Full tallies, in the panel.** Every option with its count and its share, the poll type, when it closes or closed, and the number of people who voted. NIP-88's counting rules are applied rather than approximated: one vote per pubkey with the latest replacing the earlier, nothing after the end time whatever a relay chooses to serve, the first response tag and only that one on a single-choice poll, and each distinct id once on a multiple-choice one. Shares divide by voters rather than by votes, which is the only reading that holds for both, since six people picking two options each cast twelve votes. A closed poll marks its winner, and only when there is exactly one. Reachable from a vote notification, from the banner after posting, and from a **Polls** tab inside the bell, which lists what you have posted with live counts so a poll nobody has answered yet is not lost. The tab is there whenever the account has posted a poll rather than only while one is running, since a result is most interesting just after it closes. Its label carries how many you have, taken for free from ids the notification filters already loaded and then corrected by the list's own query when that lands, since the two read from different relay sets and can honestly disagree. The list puts the polls still running first. A tally takes the whole panel to show you a number, so one opened from the bell carries a back arrow in its top left corner beside the close box in its right: the arrow hands back the sheet you left, on the tab you were on and at the place you had scrolled to, while the close box dismisses the lot. Escape and a tap outside the sheet go back rather than out, since that is what dismissing the top of a stack means. Each bar opens to show who picked it, one choice at a time, so the option is named once at the head of the list rather than repeated beside every name in it. A row carries that person's picture and opens their profile in the same client the poll itself opens in, resolved once so the two can never disagree, which makes the tally a way into the people as well as the numbers. The names sit directly under the bar they belong to, in a box with a scrollbar of its own that takes whatever height is left rather than a fixed slice of the panel, so opening a choice never moves the bar you opened, scrolling through the names never scrolls the percentages off, and nothing sits blank above the buttons on a panel dragged tall. A name read three screens below the number it belongs to is not a result any more. Nothing is fetched until a choice is opened, since most openings of this sheet are to read the bars, and the lookup is one query for the whole poll however many choices you go on to open. Votes are public events on public relays, so that list gathers what anyone reading the poll can already read. A tally with no votes on it repeats what the editor said about client support, because an empty result is exactly when an author wonders whether anyone saw it.
- **The encrypt prompt says what is being sealed.** An app that stores its settings costs two approvals, one to encrypt and one to sign, and neither said what was inside: the plaintext was already in the request and simply never drawn. It is shown now, marked as the sealed content, on the card that asks. (#316)
- **And the sign prompt that follows says what was sealed.** The second card could only ever show base64, because base64 is literally what it is being asked to sign. Sidecar held the plaintext a moment earlier, so it now shows that above the event preview instead of leaving you to approve four hundred characters of ciphertext on trust. Held in the service worker only, capped, size-limited, and swept on a clock, because this is plaintext in memory and the design comment should be true rather than aspirational. (#305, #317)
- **Bookmark a note from its notification.** Held out at the right edge of the row, past reply, repost, react and zap, and saved to the flat kind 10003 list your other clients already read. Sidecar reads the list before it writes one, and publishes nothing at all if your relays do not answer, since a bookmark list is a replaceable event and a list built on silence would replace the real one.
- **Set a status (NIP-38).** A short line about what you are doing, published as kind 30315 and shown beside your name by clients that read it, shown as a small balloon over your banner on the Profile tab, which is also how you edit it. With no status there is no balloon: just a Set status button beside Edit profile. An optional link and an optional expiry ride along; the expiry is a request relays are asked to honor rather than required to, so Sidecar treats an expired status as gone regardless of what a relay still serves. Clearing publishes an empty status rather than a deletion request, because a status is a replaceable event and an empty one overwrites the old text everywhere the old text reached, while a deletion is a request any relay may ignore and anyone already holding it would keep showing. Only the general status is written: the spec's music status is meant to be published by whatever is playing the track, with an expiry matching when it stops, and a signer cannot see that.
- **Ditto as a note-viewing client and in the app directory.** Ditto takes any NIP-19 identifier straight after its base URL, so profiles, notes and articles all open in it. Listed in the guide among the clients with a built-in account switcher. (#300)
- **Razr and Grimoire as note-viewing clients and in the app directory.** Razr routes events through `/e/` and profiles through `/p/`; an nevent is reduced to the `note1` Razr's own links carry, since that route is known to take a note or a naddr rather than assumed to decode an nevent. Grimoire is a command line rather than a set of routes, so a note opens as `run?cmd=open <bech32>`, which resolves notes, nevents and naddrs alike, and a profile as `run?cmd=profile <npub>`. Both are listed in the guide among the clients that sign in one user at a time, which is what their code does.
- **Nostter in the app directory.** Listed in the guide among the clients that sign in one user at a time, which is what its code does. Its icon is bundled rather than hotlinked, since nostter.app sits behind a bot check and a challenged icon request renders as a broken card; the fill is pinned to the light one the mark specifies for dark backgrounds.
- **Four new sections in the guide.** Key backup, notifications, relays, and themes each had a What's new bullet and no explanation anywhere. Backup opens by saying plainly that a lost profile with no backup means the accounts are gone, since that is the section people go looking for at the worst possible moment.
- **Keysend, so Podcasting 2.0 boosts work.** `window.webln.keysend` was a one-line stub that rejected every call before it left the page, which meant a boost never reached the wallet and the wallet was never the reason it failed. Boosts are keysend-only — a value split names node public keys and carries its boostagram in a TLV record rather than issuing an invoice — so there was no BOLT11 for the "Pay with Sidecar" card to fall back on either. Sidecar now pays them through your own NWC wallet, and the approval card names the show and the message rather than a bare node key, because 66 characters of hex is not something anyone can make a decision about. A boost is several payments, one per recipient in the split, and the card says so: set a spending limit and the rest of the split is covered by the same approval.
- **`webln.getInfo` tells the truth about keysend.** The method list reported to pages was a hardcoded four, identical whatever wallet was behind it. Keysend is the one thing Sidecar cannot provide on its own, so it is now advertised only when the connected wallet actually has `pay_keysend` — a site that checks first gets an honest answer and can fall back to an invoice, instead of taking its keysend branch and failing at payment time. The other four are still reported unconditionally; deriving the whole list from the wallet would hide receive flows that work.
- **Boosts are named in your history.** A keysend carries no invoice, no description and no zap request, so it would otherwise appear as a bare "Sent". Where a boostagram named the show, the row says so. Recorded only for boosts that carry a message: streaming sats emit a payment a minute, and filling the store with those would evict the zap labels it exists for.

### Changed
- **One way of saying "working".** The panel had three. Bookmarks spun a circle, polls shimmered a line, and the wallet's price chart said "Loading" while showing nothing moving at all, so a slow fetch looked exactly like a dead one. The spinner itself existed three times over, at three different speeds, for the same fourteen-pixel circle. There is one rule now, and it goes by the shape of the wait rather than by which screen it is on: a control you clicked spins its own icon, a region with room for a line gets a spinner beside it, and a value waiting in place shimmers, because a spinner does not fit beside a number. The polls list, the tally, the relay check and the price chart all show what the bookmarks list shows, and the following and muted counts on your profile no longer sit as a bare ellipsis, which reads as a number that is missing rather than one that is on its way and is indistinguishable from a lookup that quietly failed.
- **A payment already going out reports from the corner rather than over the page.** Once Pay is pressed there is nothing left to answer, so the card hands the rest to the small indicator that already reports invoices nobody asked about: Sending, then Paid beside the flash. It hands over when the payment is AUTHORIZED rather than when the button is clicked, which matters more than it sounds. Until you have approved it in Sidecar the page underneath is still live, its own pay button and its QR both still reachable, and either one is a second payment for the same invoice; the card is what covers them. So the card stays up and locked for as long as the decision is out, reading Confirm in Sidecar and saying plainly that nothing has left your wallet yet, and the corner only says Sending once that is true. An auto-zap has no decision in it at all and goes straight to the corner, where it used to open a full card with a disabled button on it and nothing to press. A failure comes back to the card, which is where there is room for the reason and a button to try again with. In the panel the Send modal closes when the payment goes out, replaced by a progress toast that holds until the result lands, and the profile sheet zap gets the same indicator rather than a disabled button inside a sheet you can dismiss. (#270)
- **The caret in a dropdown** sat 5px from the right edge against 13px of text inset on the left, because the platform drew it and padding cannot move it. Sidecar draws it now, at the same 13px the text starts from, in every theme. Selects are also the same height as text fields at last, which the platform's control was 2px off.
- **The bookmarks screen waits on a quote** rather than a bare spinner, and keeps the same one if the list turns out to be empty.
- **The client picker leads with the default.** Jumble is what Sidecar opens notes in unless an account chooses otherwise, but the list started with Primal, which was the order they were added in rather than a decision. The default comes first now and the rest follow as before.
- **The Recent activity screenshot in the guide** predated the verify tap-through, so it is retaken; its alt text now says which rows carry the button and why the row that signed nothing does not.

### Fixed
- **A custom emoji reaction shows the emoji.** A reaction sent with one carries a `:shortcode:` in its content and the picture in a tag beside it, and that tag was never read. It failed two ways depending on length, because the mark was chosen by counting characters: a short code like `:EZ:` printed as raw text, and a longer one like `:shakingeyes:` came through as a heart, which does not look broken so much as it looks like something that did not happen. The picture is rendered now, and a shortcode with no tag to resolve it stays as the shortcode, because a heart in its place is a false statement about what somebody did. The character count is gone rather than adjusted: it stood in for "is this a single emoji" and was wrong in both directions, rejecting multi-codepoint emoji like a family and accepting short words like `lol`. (#273)
- **Replies to your notes arrive even when they are NIP-22 comments.** Many clients now answer a kind:1 note with a kind:1111 rather than a NIP-10 kind:1, and Sidecar collected those only when they tagged you in a lowercase `p`. A comment points at its root with UPPERCASE tags and at its parent with lowercase ones, so a comment directly on your note names you in `p` and was caught, while a reply to that comment names the commenter in `p` and names you only in `P`. Relay tag filters are case-sensitive, so everything below the first level of a thread on your own note was invisible. A second filter now matches the root id against your own notes, which also catches the clients that leave `P` out entirely. Such a comment reads as "replied to your note" with the same glyph a kind:1 reply gets, since which kind the replier's client chose is not a distinction that means anything to you. Sidecar's own comments also carry the root author now, which NIP-22 requires and they did not: the same bug pointing the other way, where a client watching for replies in its own threads could not see ours.
- **A site with a spending limit could spend past it in a burst.** The budget was checked before a payment and debited afterwards, in the bookkeeping that deliberately runs after the page has been answered — so the debit landed after the payment lock had already released, and anything queued behind it read a balance nobody had reduced yet. Four splits of one boost therefore cleared a budget with room for two, and two overlapping debits could lose one entirely. Budgets are now reserved in a single step before the money moves, and handed back only when the wallet explicitly refused, which is the one outcome that proves nothing was spent. At the pace a person clicks a zap this was invisible; a boost fires its splits back to back, which is exactly the timing that finds it.
- **Keysend routing fees are counted against a site's spending limit.** A budget is reserved before the payment, so it can only book the amount — the fee is not known until the wallet answers. That is a rounding error for a zap, which routes to a well-connected LSP, and not for a keysend, which goes to whatever node a podcast's value split names: the first live boost paid a 1 sat fee on a 1 sat leg. Unbooked, a limit drifted by the whole routing cost of every boost, in the direction of letting more through.
- **Zero and negative payment amounts are no longer covered by a budget.** `covers()` answered the question "is `remaining >= amount`", which says yes to zero even on an exhausted allowance, and yes to a negative — where the debit that followed *added* sats back. Neither could be reached through a BOLT11 invoice, which cannot express either, so this sat unreachable until keysend began taking its amount straight from the page.

### Security
- **A batch approval lists every event it will sign.** Requests were grouped by host, account and kind, and the card previewed only the head of the queue. Two different notes are the same kind, so a site could queue a benign note, queue a second one behind it, and have one click described entirely by the first sign both, with "Allow all" then settling the whole group with no further review. Every member of the offered batch gets its own row now, method and kind on one line and its own content on the next, in queue order with the head included, so the card names exactly what the button settles and nothing can hide behind the head. (G1 and G2 in the 2026-09-13 audit, which called G1 the most serious consent gap in the report. #324)
- **Remembered seal plaintexts are swept on the clock, not only when something reads them.** The TTL was enforced in `recallSealed` alone, so an entry nobody came back for was never cleared, and a service worker kept warm by the relax badge's alarm or the queue keepalive could hold up to twenty page-supplied plaintexts in memory for as long as it happened to live. A write sweeps first, so a burst of encrypts clears whatever time has already killed. Nothing changed about what reaches where: `sealed` still goes only to the two approval surfaces, and a page can neither write to nor read from that map. What closes is the gap between the design and the behavior, and the size of the window anything reading process memory would have. (B1 in the 2026-09-13 audit. #323)
- **Locking wins every race against unlocking.** Every path that establishes the unlocked state — unlock, PIN change, first setup, and the rehydration after the service worker is evicted — sets the in-memory key across awaits, and locking set none of its own ordering against them: whoever finished last won, and an explicit Lock landing mid-unlock would be silently undone, keys back in memory and the session key back in storage, with no PIN entered. Locking now rides the same serialization chain as the operations it cancels, so it can never interleave with one. The realistic trigger was clicking Lock exactly as a panel request landed, so this was a narrow window — but auto-lock is the guarantee at stake. (Found in the 2026-09-13 audit, #319.)
- **Changing your PIN off the old layout no longer leaves the old-PIN backup of the vault on disk.** The v1→v2 migration writes a safety copy of the old store, encrypted under the old PIN, and leaves it for one clean unlock to clear — the right instinct for a migration, and the wrong one for a PIN *change*, where the old PIN may be exactly what the user is rotating away from. The backup is now dropped by the PIN change itself, but only once the new PIN has been proven to open what was written: if the re-wrap somehow came out unreadable, the old copy is the only one left, so it is kept.

## [1.12.0] — 2026-09-04

### Added
- **Reply from the notifications list.** A note or a comment can be answered without leaving Sidecar. The composer opens with what you are answering shown above the editor, and it stays there through Preview and through the review countdown, because the last screen before something publishes is the wrong place to lose sight of what it is a reply to. Replies to notes follow NIP-10, replies to page comments follow NIP-22, and the two are not interchangeable: answering a comment with a plain note lands outside the thread it was meant for. Not offered on reactions, reposts or zaps, which have no thread to join.
- **A web-of-trust filter for notifications.** Reply spam from fresh keys cannot be muted, because every mute is a denylist and a denylist cannot outrun key rotation. The bell now sorts by who your circle already vouches for: people you follow, plus anyone at least ten of your follows follow. Out-of-network notifications are collapsed into a counted group rather than hidden, and an empty or failed trust set means everyone is in network. Settings gains a Notifications section with a progress bar while the set is built.
- **Relay sign-in (NIP-42).** Sidecar can now answer a relay's authentication challenge. This never affected posting, since an event carries its own signature, but it affected reading: a relay that gates reads has no way to know who is asking, so relays like relay.nostr.build and nostr.land served the panel nothing at all. Answering is limited to the account's own relays, configured and declared; a relay reached through someone else's hint gets no answer, because identifying yourself to it is a disclosure.
- **Relay icons.** Each relay in the list shows its own icon, read from its NIP-11 document and falling back to the usual favicon paths.
- **Recent Activity can be verified.** Each signature now records its event id, and a row with one offers a tap-through that opens the signed event in your preferred client. The log recorded that something was signed and never what, which is precisely what "trust, but verify" needs.
- **A way back from a browser out of connections.** When Chrome exhausts its WebSocket budget nothing in the UI could rebuild the connections, and the only recovery was quitting the browser. A Reset connections button now appears under the balance when the failure is connection-shaped.

### Changed
- **Zap notifications say how much, far more often.** The amount was read only from the zap request's optional `amount` tag, which many wallets omit. It now falls back to the invoice, where the number has been all along. On a real inbox that took receipts showing an amount from 93 of 150 to all 150. A one-sat zap also reads "1 sat" rather than "1 sats", thousands are grouped, and a sub-sat zap says "<1 sat" instead of rounding to nothing.
- **Repost and reply marks are drawn, not emoji.** Emoji are painted by the operating system, so they ignore the theme and differ between machines. Those two now use the same bundled icon set as the rest of the panel and take their color from the theme. A reaction keeps the sender's own emoji, which is content rather than decoration.
- **The notifications header carries an identity only when there is a question.** With one account it repeated something you had never left; with several it is the only thing on screen saying whose list you are reading, since the sheet covers the account chip.
- **The composer grows with the panel** rather than staying at a fixed width, and closing it accidentally no longer loses what you were writing.

### Fixed
- **Sidecar told you a relay was down when your browser had run out of sockets.** A failed probe proves only that a connection could not be opened, and Sidecar turned that into "the relay looks down, not Sidecar", a claim it had no standing to make, and one that sent people to check a service that was fine. It now probes relays you already use as a control first, and only names a relay when at least one other answered.
- **Relay connections leaked until the browser ran dry.** The vendored library creates a socket and, when the connection times out, never closes it. One leaked per attempt, and once the browser's budget was gone nothing could connect: every relay reported a timeout while the same relays answered normally from outside the browser, and only restarting fixed it. Reported upstream as nbd-wtf/nostr-tools#550.
- **A signing request could hang with nothing on screen.** Only one approval shows at a time, and an approval handed to the panel that never rendered blocked every request behind it: no prompt, no error, no entry in Recent Activity, and the page waiting out its own three-minute timeout. Reactions and reposts appeared to do nothing at all.
- **Notification names showed as npubs.** Names were fetched one request per row across every relay at once, enough of which failed that the failures were cached as "this person has no name". They are fetched in one query for the whole page now, and a profile that arrives late fills in.
- **Your relay list could be replaced with Sidecar's defaults.** The panel could not tell "this account has published no relay list" from "the relays did not answer", so a timed-out lookup showed the app's shared default relays labelled as your own, and publishing from that screen would have overwritten a real list. The two are now distinguished, the last list actually seen is remembered, and Publish is disabled until a lookup succeeds.
- **Posts could fail with "No relays configured".** With use-only-my-relays on, a timed-out relay-list lookup produced an empty publish list, so the note went nowhere and the message blamed settings that were perfectly correct.
- **Custom relay lists in Werkstätte and elsewhere.** Round controls that had squared off, an approval avatar among them.

## [1.11.0] — 2026-08-31

### Added
- **The version number, where you need it and copyable.** It now sits at the bottom of the lock screen as well as in About, and a tap copies it — version numbers exist to be quoted back in a support thread, and reading one off a screen is where that goes wrong. On the lock screen it fades away after a few seconds, and comes back when you reach for it.
- **Something to look at where there's nothing.** An empty bookmark list, an empty notifications list, and the end of a list now carry a line from an early twentieth century writer rather than a blank panel. Twenty-one of them to begin with, from Wharton and Kafka through Woolf and Langston Hughes, and the collection grows a little every release.
- **Your npub as a QR code.** In the Profile tab and in an account's menu, so handing someone your key across a table no longer means reading out sixty-three characters. It encodes `nostr:npub1…` by default, which a Nostr client can open directly, and switches to the bare `npub1…` for a scanner that would only show a URI it cannot act on — the clients that draw these disagree about which to use, so Sidecar offers both.
- **The theme picker is a gallery.** Twelve themes had outgrown a list of name buttons that showed you nothing but their own display face. Settings now filters Dark or Light and shows six cards at a time, each one a live preview of its theme — the real field, the real wallet card, the real balance in the real display face, animating with that theme's own arrival when you pick it.
- **Relay health, on demand.** The Profile tab's relay list gains a Check relay health button. Every client that shows relay status shows whether a socket is open, which is nearly meaningless: a relay can complete the handshake and never answer, or serve reads and silently refuse your posts, and both look fine everywhere. This opens a socket, asks for one event, and waits for the answer — so a row can say it is healthy and fast, that it is gated behind payment or login, that it answers nothing, or that it is holding none of your notes, which is the one thing worth knowing before you drop it.
- **A new theme: Werkstätte.** The twelfth, and the second achromatic one: white-painted metal, near-black ink, and gold used the way the Wiener Werkstätte used it — as leaf laid onto a surface rather than as a color to write in. The field is Josef Hoffmann's *Gitterwerk*, the lattice of little squares that got him nicknamed Quadratl-Hoffmann, drawn here as a checkerboard with alternate cells inverted. Nothing in it is round except the things that have to be: faces, a count, an outcome, a spinner. Set in Syncopate, the capitals of a Secession poster, and the balance arrives gilded — each figure drawn as a hairline outline and then filled with gold, which is the actual order the work is done in.
- **A new theme: Metropolis.** Deco taken down to the machine floor — soot and concrete under shafts of light from somewhere above the frame, with tarnished brass as the only color in it. Set in Limelight, the capitals of a 1920s poster. When a balance arrives it strikes white, cools through pale gold, and settles into brass; nothing glows at rest, so the strike is the only light the theme spends.
- **A new theme: Par Avion.** The fifth light theme, and an airmail envelope from about 1935: the red-and-blue chevron running down both edges and across the top, a world map printed on the paper inside it, and one deep pen blue carrying every accent. The wallet card wears the same stripe border the theme takes its name from, and the map is wider than the panel — each time you unlock, the window has moved a leg further round the world. Display type is typed rather than set — Special Elite, a portable typewriter's ribbon — and so is the balance: each figure is struck onto the paper one character at a time, left to right, whole the instant it lands.
- **A new theme: Cast Iron.** Black metal taken all the way down — plates a step from void, no drawn outlines: boxes are announced by edge lighting and shadow alone. Every scrap of type is set in Impressed Metal, a groove-outline face whose letters read as the impression a stamp leaves in the plate; figures arrive under a press and settle slightly crooked, like hand-struck marks. No white ink anywhere — the quietest thing in the picker.
- **Restart for the auto-sign timer.** While a relaxed-permissions window runs, the bottom bar's arrow button winds the countdown back to its full original duration — the same act as tapping the relax chips again, without leaving what you were doing. Each theme paints the restart disc in its own quieter register so it never competes with End.

### Changed
- **Reduce motion covers the lightning bolt.** The setting scoped itself to the wallet balance and countdowns, so the loudest animation in the app — a bolt drawn across the whole panel, and across the page — still fired at someone who had just asked for less movement. It now covers all of it. The separate Payment animation switch stays, because wanting no bolt is not the same as wanting no animation anywhere.
- **Balances can re-hide themselves after a reveal.** Tapping the eye to check an amount unmasks the wallet until you mask it again, which is fine at your desk and less so anywhere else. A new switch under Wallet & payments makes a reveal expire instead: 30 seconds, then it masks again and says so, with nothing counting down beside the figure. Off by default — the eye behaves exactly as it always has. Whether balances are masked to begin with is now a switch in the same place, rather than only reachable from the eye on the balance card.
- **Settings is organized into collapsible sections.** The single long scroll is now eight labeled ones — Appearance, Posting, Apps & browsing, Wallet & payments, Relays, Security & backup, Developer (dev builds only), Sharing & updates — with one open at a time (Appearance on first run) and your choice remembered. The danger zone stays outside every section at the bottom: a reset is never behind a toggle.

### Fixed
- **The logo could be dragged off the page.** Grabbing the Sidecar mark on the lock screen, in a panel footer, or in About peeled off a translucent copy and dragged it around. It stays where it is now.
- **Bookmarks were in no order at all.** They were shown in the order the tags happened to sit in, which is not an order: the list is rewritten wholesale by whichever client last touched it, and no two agree on where a new entry goes. The same bookmarks read one way in Sidecar and another everywhere else. They are sorted newest first now, which is what every other client shows. Removing your last bookmark also used to leave the panel blank.
- **The Wallet tab could go blank and stay blank.** Reloading the panel did not help; switching accounts and back did. The panel's channel to its background worker had no way to fail — no timeout, and a worker torn down mid-request simply never answered — so the tab waited forever on a reply that was not coming, with nothing on screen to say so. It now gives up, says what happened, and offers to try again. The approval window shared the same fault, where it mattered more: a stuck prompt left an approval you could neither grant nor refuse.
- **NIP-05 said the same thing about six different outcomes.** One orange badge covered everything, and it had the severity backwards in both directions: someone offline saw an alarm on a perfectly good address, while someone whose address had come to point at a different key saw the same mild warning and no reason to act. Being unable to check now looks like not knowing, and an address that resolves to someone else looks like the problem it is. It is also checked once and remembered, rather than on every render.
- **Choosing an account had no way out.** Tapping a different account asks you to tap again to confirm, and nothing offered to cancel — the second tap was the only way to clear it, and it switched accounts. Both switchers, the Accounts tab and the one in the header, now offer a cancel for as long as the row is asking.
- **Zaps read as zaps in the wallet.** A Lightning zap carries the whole kind 9734 event as its invoice description, and the wallet printed it: a row of raw JSON where a name should be. Zaps now show as “Zap from alice” with whatever the zapper typed underneath, resolving the name from the profile cache and falling back to a short npub until it lands. Wallets differ on where they put the zap request — the invoice description or the transaction metadata — so both are read. Any other JSON-object description also stopped printing raw. (#243)
- **Zaps you send read as zaps too.** The other half of the above, and it needed a different answer: a zap you send commits to its request by hash, so the kind 9734 never travels with the payment and the wallet that paid it genuinely does not know who it paid. Sidecar signed that request seconds earlier, so it remembers the recipient and the row can say who — with their name and face — instead of a bare Sent.
- **Site payment budgets are readable while balances are hidden.** Hiding balances masked the budget row too, leaving “•••• of •••• sats left today” — a limit you set for one site, blanked out on the screen you visit to check it. Balances and transaction amounts still mask; a cap you chose is not a holding.
- **The auto-zap card stopped offering a switch that turned off something else.** “Don’t show this prompt again” on an auto-zap receipt wrote a setting the auto card never reads, so it kept appearing while the manual “Pay with Sidecar” card silently disappeared. The switch is gone from that card; manual cards keep it, where it is accurate. (#208)
- **The wallet balance no longer replays its animation for no reason.** Signing anything while the Wallet tab was open re-ran the balance's arrival animation on a figure that hadn't moved, and closing any wallet modal did the same. The panel was tracking "has this balance changed?" by remembering the element it last painted, so rebuilding the card — which happens whenever an approval settles or a modal closes — looked identical to a brand-new balance. It now remembers the figure per surface and per account, so the animation is spent on a balance that actually changed, on arriving at the tab, and on switching accounts.

## [1.10.0] — 2026-08-26

### Added
- **Two new themes: Nixie and Populuxe.** Nixie is the fourth dark theme — cold-cathode digits glowing red behind a wire screen, every figure striking through its change points and settling like a real tube. Populuxe is the fourth light one and the first theme where every ink passes WCAG AA against its background: a chrome-and-tile diner built on Rowdies, with a balance that pops in from the center and bounces. (#225, #232)
- **Balance animations with each theme's own character — and a switch to turn them off.** The figure now arrives the way the theme says it should: Nixie's digits strike and settle, Brownstone's balance is lit by gaslamp, Bauhaus splits into glyphs with its blue comma, Film Noir holds a steady figure. The countdown rings got the same treatment, including a glowing ring for Nixie. A Settings switch turns balance animations off entirely, and Reduce Motion is respected everywhere. (#226)
- **Bookmarks.** A topbar button showing the bookmark lists other clients write for your account (NIP-51 kinds 10003/10004), read from your relays — entries open at your preferred client, and each list can be cleared or removed. (#230)
- **Mute lists work in notifications.** A mute list written by any client carries four kinds of entry — muted people, hashtags, muted words, and muted threads — and Sidecar was reading only the people. Words, hashtags, and threads now hide notifications, including words that appear only in a sender's display name, which is where a key-rotating campaign puts its keyword; late-arriving names are pruned from the open bell, the cache, and the unread count as soon as they resolve. (#233, #234)
- **An invoice the page copies to its own clipboard gets the pay card.** Sites that generate an invoice into the clipboard (instead of the page) used to leave you hunting for it; the card now appears when that copy happens, same rules as an invoice in the page. (#223)
- **Send resolves a Lightning address before asking for an amount.** Typing an @address into Send now resolves it up front — you see the recipient's real address before committing, rather than discovering a typo after typing an amount. (#221)
- **New apps and clients in the directory:** JANK and Nostrich as note-viewing clients, NostrHub in the app catalog. (#222)

### Fixed
- **The bio editor sizes itself to your bio.** Both bio fields — the profile editor and the setup wizard's — opened at a fixed three lines, leaving the native resize corner as the only way to see a long bio while editing it. The field now opens sized to what's there, grows as you type, and scrolls internally past half the panel so the save button stays reachable. (#236)
- **A PIN change no longer orphans your wallet.** The NWC connection string was stored encrypted under the old PIN-derived key, and a PIN change re-wrapped the accounts but not the wallet — the wallet looked connected and could never be read again. Connections are now re-wrapped with everything else. (#218)
- **Automatic zaps only where you're connected.** An invoice embedded on a page you've never signed in with can't be auto-paid, whatever its size against the auto-zap cap: the payment path now requires an actual site connection, checked in the background rather than trusted from the page. (#235)
- **The signing prompt settles what it's signing before it asks.** A malformed signEvent request reached the approval card as a blank with Allow looking as ordinary as ever; the shape is validated at the boundary now, and the composer derives the quote tags a proper quote needs. (#219)
- **Backups say when, confirm what a restore overwrites, and count what's real.** Restoring shows what will be replaced and asks; the numbers reported are the counts that actually matched. (#228)
- **Toasts rise above the bottom chrome, and a tap dismisses them.** They were clipped behind the composer bar; now they clear it and can be sent away. (#227)
- **The wallet card's corner buttons are clickable where they appear.** Their hit area sat under the balance figure's; taps landed on nothing. (#229)
- **The fiat symbol and the balance figure are right in every theme.** The currency symbol was being dropped on some paints and rendered illegibly in others; the figure now centers by its ink, and holds one length regardless of digit count. (#232)

### Changed
- **The vault is behind key slots.** One random data key now encrypts everything, and each unlock factor (your PIN, today) wraps that key rather than the secrets directly. Adding or changing an unlock factor re-wraps 32 bytes and no ciphertext moves — the architecture that made the NWC re-wrap bug possible is gone. You'll notice nothing; future unlock factors will ride on it. (#220)
- **AMO submissions ship a reproducible source archive.** Packaging is deterministic — same tag, same bytes, published hash verifiable by anyone — and the source bundle accompanies every Firefox upload. (#231)

## [1.9.1] — 2026-08-19

*1.9.0 was packaged and tagged but never released; everything below ships here instead.*

### Added
- **A printable backup sheet for a new key.** After you've set a name, picture and bio, Sidecar offers a one-page PDF holding the key it just generated — styled as an old-fashioned telegram, set in Courier, generated entirely in the browser with no library and no network call. The nsec is on it twice: as selectable text you can copy, and as a QR you can scan back in. A serial derived from the npub (`NP-AEH2ZW-CQ4NWX`) lets you tell one sheet from another, and match a sheet to an identity, without revealing anything secret. The tinted paper stock is an optional content group set to off for printing, so it looks like a telegram on screen without flooding a printer with ink; the border carries the color instead. Dismissible — it interrupts once, at the only moment the key is new and unsaved. (#175)
- **Import a key by scanning the backup sheet.** Four ways in, because the sheet is only useful if it reads back: upload a photo or screenshot of it, upload the PDF itself, paste an image straight from the clipboard, or scan the sheet live with your camera. The camera runs in its own popup window rather than the side panel — a side panel can't surface a camera permission prompt, so the button there would have failed silently forever. Decoding happens locally; nothing is uploaded. (#182, #183)
- **Account overview.** A collapsible drawer under the active account showing what's actually configured for it: following count, unread alerts, relay count, NIP-05, Lightning address, and whether a wallet is connected *and* backed up. Each unset field links to the part of the guide that explains what it is and why you'd want it, rather than just reporting a blank. (#173)
- **Bootstrap relays can be turned off, per account.** Sidecar seeds a small default relay set so a brand-new key can reach the network at all. Once you've published your own relay list from the Profile tab, Sidecar offers to stop using the defaults for that account and read and publish only through the relays you declared. Set per account, not globally — see below for why that distinction is load-bearing. (#173, #186)
- **A way out of a payment that looks stuck.** A zap that hasn't confirmed after 15 seconds now offers to stop waiting, instead of leaving you watching a spinner for the full timeout. Stopping only stops *watching*: the payment is still in flight, and the card says so rather than claiming it failed. (#180)
- **`relay-doctor`, a NIP-65 auditor for the command line.** Checks a relay set for liveness and for whether it will actually deliver — a relay that accepts your connection but refuses your events, or serves reads but not writes, looks healthy in every client and quietly costs you posts. Reports healthy / gated / auth-gated / not-serving / down per relay, plus size and mailbox-deliverability advisories. No dependencies, and it never handles a private key. Documented in `docs/relay-doctor.md`.
- **A locked second page in the backup sheet.** The printed key sheet can also carry the nsec as a password-encrypted ncryptsec, typeset to pass for a masquerade invitation — safe to file next to the paper original, useless to anyone without the password. A save picker for the PDF keeps it off the downloads shelf, and the decryption work runs in a worker so importing one no longer freezes the panel. (#206)
- **WebLN reads ask first.** Balance, node info, and invoice creation used to run with no consent moment whenever the keystore was unlocked: a page you'd never approved at any tier could silently read your wallet balance, and that first call bound the host to your account, so a prompt could never appear later either. Reads now ask once per site and account; the answer lasts the session and ends at lock — unlocking isn't consent to a session of reads. Trusted sites stay silent, as the tier treats every other method. (#201)
- **"Forget all sites."** The records tying sites to identities — permission tiers for every account, which account each site signs in as, shared-sign-in history, and the site rows of the activity log — were otherwise permanent, and the site maps had no cap. One button under the Connected sites list in the Activity tab now sweeps all of them in a step. Accounts, keys, wallets, and drafts are untouched; every site simply asks again. (#212)
- **Three additions to the app directory** — Circl, SatsList's official mark, and a proper tile for Nostr Archives.

### Fixed
- **The wallet no longer dies on a dropped connection.** The NWC client cached a pool whose socket had closed, and nostr-tools defaults `enableReconnect` to false, so once that socket died the client reused the corpse forever — every payment and balance check failed until the service worker happened to be evicted and rebuilt it. Recovery was accidental, which is why it read as intermittent. Reconnect is now on, and a request that publishes nothing is named as a lost connection rather than a silent wallet. (#178, #185)
- **NIP-65 only was a single global switch, and it fails closed.** With it on, publishing uses only the account's declared write relays and never falls back to the defaults — correct for an account that has published a relay list, and fatal for one that hasn't. Turning it on for one identity left every other identity with an empty publish set, unable to post at all, deterministically, until it came back off. Now stored per account. (#186)
- **The overview's relay count didn't say which relays it counted.** It reported only the declared NIP-65 set, so an account that had never published a relay list showed `0` while reading and writing perfectly well through the bootstrap relays — and `0` reads as broken, not as "using defaults." An account that *had* published saw a number that didn't match Settings, with nothing on either screen explaining that the two measure different sets. The count now names its source, and the one case where zero is genuinely a fault is flagged as one. (#186)
- **The Accounts overview no longer goes stale.** Connecting or removing a wallet refreshed the Wallet tab but not the overview drawer, which kept showing the old state — a removed wallet still badged as connected — until something else happened to re-render the panel. Switching to the Accounts tab now re-renders it, the same as the other tabs already did. (#214)
- **Profile's Backup & restore no longer lets a data backup pose as a key backup.** The download button says plainly that the file holds your data and never your secret key — "no secret key" in the toast too — and exporting the key itself (copyable text, encrypted ncryptsec, or the printed sheet) now lives in the same section behind one button, mirroring the Accounts screen instead of hiding in a settings row. (#214)
- **The composer previews a quote nested inside a quoted note,** which previously rendered blank, and no longer pads block items (quotes, images) with stray blank lines. (#209)

### Changed
- **The help guide's navigation is a dropdown.** The section list had grown long enough to push the guide's actual content below the fold. Sections now collapse into a menu in the guide's own visual style, with Nostr apps and Wallets kept outside it as the two destinations people arrive looking for. (#173)
- **The wallet quick-start points at the wallet directory.** With no wallet connected, the route to the full list of options was buried below the Rizful quick-start; it now sits in the same card. (#173)
- **Store packages no longer carry `docs/`.** Release guides, store descriptions and internal notes were being zipped into the uploaded build.
- **Unsent drafts and payment notes are encrypted at rest,** under the same PIN-derived key that protects your keys — readable only while Sidecar is unlocked, unreadable from the browser profile alone. Drafts and notes saved by an earlier version migrate on first access after the update, and changing your PIN re-wraps them with the vault in one write. Forgetting sites or clearing the activity log does not erase them. (#213)
- **Approvals say what they cover.** A decrypt approval now states what "Trust this site" means for your DMs — the site silently reads every future one until you revoke it, the sharpest edge of the tier and one the UI never named. WebLN read prompts' button says the grant lasts this session, and the note explaining that one Allow covers a decrypt burst appears on the cards it describes. (#201, #211)
- **The Nostr Archives name index is opt-in.** The first time an @-mention search would query it, Sidecar asks — nothing is sent until you agree — and the answer can be changed or revoked from the search bar's scope chip or in Settings. A chip on the search box now also shows whether the current search is local (your follows) or global (the index). (#205)

### Security
- **The RPC host comes from the sender's own URL, never the message body.** A page can't act under another site's trust tier, relax window, or decrypt grant, even if a future content-script refactor ever forwarded a page-influenced field. (#202)
- **`externally_connectable` is denied outright** in the manifest, and the keystore, wallet, owner-crypto, and prompt handlers additionally hard-require an extension-page sender for everything a content script doesn't legitimately need — so no content-script bug can pivot a hostile page into signing, key reveal, or unlocking. (#204)
- **Three low-risk paths hardened.** LNURL-pay callbacks must be https (an http:// one leaks payment metadata in cleartext and is MITM-swappable); the right-click QR image fetch passes through the same private-network guard as every other service-worker fetch; and a crafted ncryptsec carrying an outsized scrypt work factor is rejected before it can ask for gigabytes of memory. (#203)
- **The raw wallet string stays in the worker.** Code that only needs to know whether a wallet is connected — or to back one up to relays — now asks for metadata or worker-encrypted ciphertext instead of the connection string; the string itself answers to the side panel alone, and the backup encryption is NIP-44 only, with no silent fallback to the older, weaker scheme. (#200)

## [1.8.0] — 2026-08-12

### Added
- **Sixth theme: Bauhaus.** Flat planes of primary color, black rule lines, and a Futura-lineage display face — the school's own geometric sans. White walls instead of cream keep it unmistakably separate from Art Deco. In Settings → Theme. (#170)
- **Every theme now has its own display font.** Each of the six themes is set in a typeface from a different category — Playfair (Didone serif), Oswald (condensed grotesque), Bitter (slab serif), Josefin Sans (1920s geometric), Cinzel (Roman caps), Jost (Futura geometric). The theme picker reads as a type specimen: each card shows its name in the face you'd get by choosing it. (#170)
- **A distinct icon per event kind in Recent activity.** Reactions, zaps, reposts, mentions and replies each carry their own glyph instead of sharing a single feather. (#164)
- **"Wrong account?" escape on the signing prompt.** When a site is signed in with more than one of your accounts, the approval prompt says so and lets you switch — without closing the prompt, losing the request, or reloading the page. (#169)

### Fixed
- **A signing approval now outranks any open modal.** With notifications, the composer, or settings open, a signing request could be hidden behind the modal — invisible and impossible to reject. The approval overlay now closes any open modal before showing itself. (#168)
- **A signing request the sleeping service worker never received is retried.** The MV3 service worker can be evicted mid-message; the request now reaches the signer on a second attempt instead of hanging. (#167)
- **Relay connections are no longer exhausted.** A connection leak could leave the wallet and publisher unable to reach any relay until a reload; publish failures now say something useful instead of reporting success. (#166)
- **The panel no longer repaints behind an open overlay.** A deferred render was firing through the modal, causing a flash of stale account names behind the approval prompt. (#165)
- **One NWC pool per client — the wallet no longer dies until a reload.** (#162)
- **Copied secrets are cleared from the clipboard after 60 seconds.** An exported nsec or ncryptsec left on the clipboard is now removed automatically. (#163)
- **Wallet view no longer flashes on zap; the composer background is stable across theme switches.** (#161)
- **Drag-to-reorder works at the top and bottom of the list.** (#160)
- **Relax exclusion is looser for replaceable kinds.** App-settings syncs, DM inbox loads and other background work that the user didn't initiate no longer prompt during a relax window, while notes, reactions and DMs still confirm. (#160)
- **Follow count and @-mention list now read the account's NIP-65 relays.** The profile's follow count and the follow list behind @-mentions were querying only the user's configured relays, missing the healthy kind:3 that lives on NIP-65 declared relays when a configured relay holds a stale or wiped copy. The same gap let a zero-follow event seed the destructive-guard baseline, which would have suppressed the wipe warning for the next real kind:3. (#172)

### Changed
- **Art Deco contrast fixed.** The gold accent ink was 1.67:1 as text on cream — the lightning address, the relax countdown, and the About links were effectively unreadable. The bright metallic is now fill-only; a deep bronze carries all text at 5.23:1. (#170)
- **Film Noir background reworked.** The Victorian filigree tile is replaced by venetian-blind stripes — the genre's own signature, rendered as one resolution-independent gradient. (#170)
- **Relax countdown dots are visible on light themes.** Both dot colors were tuned for dark surfaces and measured 1.28–1.74:1 on light theme status bars — invisible. Each light theme now uses its own success and warning values. (#170)

## [1.7.0] — 2026-07-29

### Added
- **Comment on any webpage.** A speech-bubble icon in the top bar opens a composer addressed to the page you're reading, publishing a kind 1111 comment (NIP-22) tagged with the page's URL (NIP-73). Mentions work — type `@` and tag someone the same way you do in a note; the person tagged gets a `p` tag and will be notified. A link card fetched from the page sits above the editor so you can always see what you're commenting on, and the review countdown (the same one notes use) fires before it goes out. Since almost nothing but Jumble renders a kind 1111 over a web target today, both links after posting — view your comment, and see all comments on the page — point there, named explicitly. (#156, #159)
- **Quick-start a Lightning wallet.** When you don't have a wallet connected, the wallet screen offers a quick start through Rizful: enter a one-time code, and Sidecar receives an NWC connection string — no separate app, no manual paste. A Lightning address comes back with it. For users who already have a wallet, the same screen still offers manual NWC entry and relay restore as before. (#152)
- **Historical price chart with hover.** The wallet's price chart now shows more than the last 24 hours, and a hover indicator tracks the price at any point along the curve. (#155)
- **Add an account from the dropdown.** The account switcher's dropdown now carries an "Add account" link alongside the accounts panel, so you don't have to navigate to settings to bring in a second identity. (#155)
- **Review countdown for comments.** Comments go through the same review window as notes — a ring counts down, with the page card and comment text visible for a last look. Reads the same "Review countdown before posting" setting; no separate toggle. (#159)
- **Tracker stripping for web comments.** The comment's target URL is normalized before tagging — fragment stripped, query sorted, host case-folded — so share links with different tracking parameters don't fork the same page into separate threads. The whole `utm_` family is matched by prefix (not just the common six), plus ~20 more exact params, and YouTube's share token `si` is stripped on YouTube only. (#159)
- **Comment drafts.** A stray click outside the modal no longer loses a half-written comment. The draft is held in memory, keyed by account and page URL, and restored when you reopen the modal on the same page. Nothing is written to disk — a comment belongs to a page you're looking at, not a permanent record. (#159)

### Fixed
- **Smarter wallet backup.** The check was a bare existence test — any backup event on your relays read as "Backed up ✓". Sidecar now decrypts the backup and compares it to the wallet actually connected, reporting four states: backed up, not backed up, a different wallet is backed up, or couldn't check. Both Back up and Restore warn before overwriting a different wallet, pointing at Restore (not Export) for recovery — Export reveals the *connected* wallet, so it would save the wrong string. (#158)
- **Restoring a wallet showed the previous wallet's balance.** The NWC client was cached under the account alone, so swapping wallets within one account (Restore, or connecting a different string) handed back a client still pointed at the wallet you'd just replaced. A restored wallet with 400 sats displayed 0 until you removed and re-imported the same string. Now keyed on the connection, fixed at the choke point so every writer path is covered. (#158)
- **Keystore lost-update race.** Concurrent writes to `chrome.storage` could silently overwrite each other — the last writer won, every time. The vault-import avatar bug (imported accounts showed no profile pictures until a reload) was the visible symptom: a profile write and an account-list write racing. All keystore writes are now serialized through a single promise chain. (#154)
- **Vault import loads profile pictures immediately.** The race above meant a freshly imported account's profile fetch landed and was stored, then got overwritten by the stale account list. Fixed by the serialization, plus a bounded retry on the profile fetch so a slow relay doesn't leave a placeholder name permanently. (#154)
- **Interface text is no longer selectable.** Dragging across the panel highlighted tab labels, headings and button text, reading as a web page rather than an app. Chrome is unselectable by default; content — identifiers, prose, form fields, balances — opts back in. (#157)

### Changed
- **Comment button icon.** Feather's message-square-with-dots replaced by message-circle, scaled 1.10× to match the optical weight of the neighboring search and help icons. The dots collapsed to a smudge at the topbar's 19px. (#159)
- **WALLET_BACKENDS.md** documents the public reasoning behind the wallet-backend decisions: Breez Spark ruled out (Firefox/11 MB/API key/CSP), Cashu/NIP-60 ruled out (no Lightning address, no zaps), Bitcoin Connect ruled out, and NWC-first with Rizful as the on-ramp. (#152)

## [1.6.0] — 2026-07-28

### Added
- **Zap animations.** A bolt of lightning strikes across the page whenever a payment goes out — procedurally drawn, never the same twice. It fires for zaps sent from a client's own UI as well as from Sidecar, and can be turned off in Settings.
- **Tap the balance to change units.** The wallet balance and the pinned balance bar cycle through sats, BTC, and your local currency on tap. Pick the currency in Settings or from the wallet screen; sixteen are supported, defaulting to USD.
- **24-hour bitcoin price chart.** A round button on the wallet card opens a gradient-filled chart of the last 24 hours against your chosen currency.
- **A warning before an app erases your data.** Follow lists, mute lists, and profiles are *replaceable* events: a new version wholly replaces the old one, with no merge and no undo, so a buggy or careless client can wipe years of follows in a single signature. Sidecar now compares what it's being asked to sign against what it last signed for you and stops to warn you — in plain language, naming what would be lost — before an event that would erase your follows, your mutes, or fields from your profile. The approval buttons stay disabled until you acknowledge it, a timed relax window can't wave it through, and the check is entirely local, so it costs no network time.
- **Auto Zaps now cover the whole zap.** Previously it never fired at all: it looked for the zap request inside the invoice's description, but NIP-57 issues description-*hash* invoices, so that field is empty on every spec-compliant zap. Sidecar now matches the payment against the zap request it signed for you moments earlier — same site, same account, same amount — and, when the amount is within your limits, signs and pays without a prompt or a payment card. Starts at 200 sats per zap and 20,000 per day, with a hard ceiling of 1,000 and 100,000 that holds whatever you type into the settings. When a zap is small enough to qualify, the payment card offers to switch Auto Zaps on — confirmed on Sidecar's own approval screen, never written on a page's say-so.
- **The Bitcoin Connect modal closes itself.** A zap paid from Sidecar's card settled with the page none the wiser — the invoice was read from the page and paid over NWC, so the client's modal sat spinning on an invoice that had already gone through. Sidecar now tells the modal its payment landed.
- **Refresh your profile from the Profile screen** — the circular arrow now actually re-fetches, for when a change made elsewhere hasn't reached Sidecar yet.
- **Search.** A magnifier in the top bar opens a search field: paste an `npub`, `note`, `nevent` or `naddr` and it opens in whichever client you've set as your preferred one, then closes itself. Type a name instead and it suggests people as you go — your follows first, then a wider search. A NIP-05 address (`name@domain`) resolves against that domain directly. Pasted client links work too, so a `njump.me` or `primal.net` link someone sent you reopens in the client you actually use. Identifiers are decoded locally, with no lookup service involved, so that path can't hang or leak what you searched for. Room for the icon came from dropping the account name out of the bar — it's in the chip's tooltip now, and the switcher still lists it. (#150)
- **Two new themes, bringing the total to five.** *Aegean* — whitewashed plaster, cobalt doors and sun-bleached stone, with the Greek key running behind the panel; Sidecar's second light theme after Art Deco. *Brownstone* — New York sandstone after dark: warm stone, lamplight gold, ivy green and black iron, over a tile of interlocking masonry courses. Both ship with matching palettes for the in-page payment card.

### Fixed
- **Notes could be signed, reported as posted, and published nowhere.** Two faults compounded: Sidecar published only to the write relays declared in your relay list, so if those lapsed or gated on a web of trust the note had nowhere else to go; and a relay that couldn't be reached was being counted as a successful publish, so no error was ever raised. Posts now go to those relays *and* the ones configured in Settings, and an unreachable relay is reported as the failure it is, naming each relay and why. The same faults affected profile edits, relay-list updates, and follow lists.
- **Payments could succeed while the page was told they failed** — or left waiting up to three minutes. Approving a payment canceled the keepalive at the moment the money moved, and a lost confirmation from the wallet was being read as a failed payment. Sidecar now holds itself awake for the whole payment and asks the wallet what actually happened rather than inferring it from silence, so the answer arrives in seconds and is the truth.
- **The approval popup no longer hides the PIN field, the auto-sign options, or the site asking.** On a long request the PIN scrolled out of view beneath the button demanding it — and because the field takes focus automatically, the popup opened scrolled to the bottom, pushing the site name and the multiple-accounts warning off-screen. Everything you act on now sits below the fold line, and a wrong-PIN message appears against the PIN field instead of down beside the buttons.
- **A hidden wallet balance no longer leaks its own size.** The mask drew one dot per character, so the number of dots told you the order of magnitude of the balance you'd just hidden. Every hidden balance now shows a fixed four, in the same color the number itself is drawn in for that theme.
- **The reload notice can be dismissed.** The banner asking you to reload the page after an account switch now carries an X.
- **Outgoing payment toasts name the amount** instead of a bare "Payment sent".
- **Repeated actions no longer stack duplicate toasts.**
- **Sidecar's own pages reuse their tab.** Clicking the help icon opened a second help tab with one already open; the same went for What's new, the switching guide, the welcome page, and the wallet guide.
- **Firefox Add-ons links point at the real listing.** (#133)

### Changed
- **Art Deco is gold and tan rather than purple.** The theme's accents, buttons and chart all pull from the same warm palette as its border; only the Sidecar logo keeps its original color.
- **Every theme's background pattern is centered** rather than anchored to the top-left, so the tile is no longer clipped along one edge.
- The help guide documents relax mode and the new data-erasure warning, with screenshots.
- The payment card's toggle now reads **"Don't show this prompt again"** and starts off, rather than "Show this automatically" starting on. Same setting, stated the way you'd actually think about it.

## [1.5.1] — 2026-07-24

### Added
- **Relax mode.** Timed auto-sign window (5, 15, or 30 minutes) for trusted sites. A persistent status bar counts down the remaining time with an End button to revoke early. Resolves the friction of approving every action during active sessions on shared hosts.
- **Pinned wallet balance bar.** Lightning balance is pinned to the panel and visible at all times, not just from the wallet section. Incoming payments update automatically via NIP-47 notifications (with a 30-second polling fallback) and trigger a gold glow pulse on the balance number. Appears immediately on wallet connect or restore. Unpin with a single click.

### Changed
- Tightened the switch-account tip and wallet onboarding copy for clarity.
- Shortened the shared-identity heads-up blurb shown during signing approvals.
- **Film Noir's balance numbers are now gold** (matching Speakeasy) instead of silver, so Lightning amounts read warm even in the monochrome theme.

## [1.5.0] — 2026-07-21

### Added
- **Firefox support.** The full signer — multi-account, NIP-07, the built-in Lightning wallet, and the approval flow — now runs on Firefox 128+ at parity with the Chrome build, from a single shared codebase. On Firefox, Sidecar lives in the sidebar rather than the side panel, and (because Firefox lets you decline site access at install) offers a one-click grant from the panel if you skipped it. Distributed through Firefox Add-ons (AMO).
- **Three themes, selectable in Settings.** **Speakeasy** (the original after-hours velvet) stays the default, joined by **Film Noir** (matte black-on-black with silver accents) and **Art Deco** (a daylight eggshell-and-bronze palette with a geometric pattern background). Your choice persists across sessions, and the injected "Pay with Sidecar" card on web pages adopts the same theme.

### Changed
- **Toasts now appear at the bottom** of the panel instead of dropping over the top menu, so a confirmation like "Unlocked" no longer covers the account switcher and toolbar for a few seconds.
- The follow-list recovery button is now labeled **"Follow List Recovery"**, matching what Mutable — the service that powers it — calls the feature.

### Fixed
- **Art Deco legibility pass.** On the light theme, several elements colored for a dark backdrop were washing out: the key-backup box and its warning text, the signing-approval event preview and caution banner, the wallet balance and transaction colors, the NIP-05 verification badges, and the "Pay with Sidecar" card's logo, error, and paid states. All now read clearly against the eggshell background.
- **The Close button on an expired standalone approval popup now works.** Previously, when a request timed out in the popup shown with the sidebar closed, "Close" did nothing — the request had already been purged, so the approval message had nothing to act on and the window never closed. Close now dismisses the popup directly.

## [1.4.1] — 2026-07-16

### Added
- **Eight new apps in the welcome directory** — Flotilla, Tunestr, Wavlake, WaveFunc Radio, Boost Me Bitch, Cordn, Imwald, and ContextVM — and every app description got a copy pass for a consistent, scannable length. The same directory (and the wallet guide) is now published on the web at [sidecar.top/apps](https://sidecar.top/apps) and [sidecar.top/wallets](https://sidecar.top/wallets), generated from the extension's own list so the two never drift.

### Changed
- **Auto-lock now surfaces in the UI.** When the idle timer fires, the panel drops straight to the unlock screen with a "Locked due to inactivity" notice, instead of staying on whatever was open (a composer, a modal) and only revealing the lock on the next action. Composer typing counts as activity so auto-lock can't fire mid-draft, and unlocking directly from a key-reveal or export prompt now proceeds in one step.
- Quoted-note notifications use a lighter ornamental quote mark; the previous speech-bubble emoji rendered nearly black on the dark panel.
- The About screen's Privacy Policy and Support links use the site's extensionless URLs.

### Security
- **Every step-up PIN prompt now shares the unlock screen's brute-force protection.** The reveal-key, reveal-wallet, and change-PIN prompts use the same persisted guard as unlocking — escalating delays between wrong attempts and the self-erase on the final strike.

## [1.4.0] — 2026-07-11

### Added
- **Expandable signing preview** — the approval prompt now shows event content in a compact, expandable pane with **Formatted / Raw / JSON** views and a Show more / less toggle in every view. "Formatted" renders a note the way a client would (mentions as @-names, media, and note/nevent/naddr embeds), so long content — like a repost whose content is an embedded event — no longer pushes the "Signing as" account card off-screen.
- **Wider event-kind recognition** — the signing prompt now labels roughly 40 more event kinds (Blossom upload authorization, polls, user status, zap goals, labels, communities, wiki articles, starter packs, voice messages, and many NIP-51 lists and sets), so routine actions no longer show the "unrecognized kind" caution. A **request to vanish** (kind 62) now carries a delete-style heads-up.
- **"Save your PIN" reminder** — right after creating a PIN, a one-time modal prompts you to write it down or store it in a password manager before moving on. There's no recovery if it's forgotten, so this is the one moment to make sure it's actually captured somewhere durable.
- **In-app release notes** — the help guide's new "What's new" section summarizes each release's highlights, linked from the help nav and from a new "What's new in this version" link in Settings → Updates.

### Changed
- **nostr-tools updated to 2.23.11** (from 2.16.2) — roughly a year of upstream fixes; the vendored bundle remains the byte-exact official npm artifact, and the app's relay-subscription call sites were adapted to the newer single-filter API. Cross-version interop (NIP-04/NIP-44 ciphertexts, event signatures) verified.
- **QR codes are now rendered by `qrcode-generator` (MIT)** with a small first-party canvas adapter, replacing the GPL-3.0-licensed QRious library and resolving a license conflict with the project's MIT terms. Every QR type the app shows (keys, ncryptsec, Lightning addresses, invoices, wallet strings) verified end-to-end: encoded, then scanned back with the same decoder the app uses.
- The standalone popup and the in-panel approval now share the same event-kind labels, so kinds — including the NIP-17 DM setup events — are recognized consistently in both places.
- **Readable identities** — approval prompts show the encrypt/decrypt counterparty by name with its npub kept beneath as a verifiable key (a display name alone is spoofable). Click the npub to reveal the full, untruncated key; the raw hex is on hover. Other pubkey fallbacks now use npubs, not hex.
- **Reject Primal's NWC string** — Primal's wallet is Spark-based and only works inside Primal's own apps, so its Nostr Wallet Connect string can't drive an external wallet. Sidecar now detects it and explains why, instead of hanging on connect.

### Security
- **Auto-lock now defaults to 15 minutes of inactivity**, instead of never. It only counts down when nothing has been signed, paid, or unlocked in that window, so active use is unaffected — this only shrinks the window a decrypted keystore is left exposed on an unattended browser. Still adjustable (including back to Never) in Settings, and anyone who's already chosen a value there keeps it. Existing users who'd never chosen a value get a one-time notice that auto-lock is now on — with a reminder that the unlock PIN is unrecoverable — the first time the panel opens unlocked.
- **Auto-lock changes apply immediately.** Changing the timer in Settings now re-arms (or clears) the countdown on the spot; previously the new value only took effect after the next sign, payment, or unlock — so enabling auto-lock and walking away would never actually lock.
- **Web pages can no longer read Sidecar's full settings.** The settings read available to visited pages is now clamped to the pay-card toggle, matching the existing clamp on writes — a page could previously see the auto-lock timing, budget, and auto-zap configuration.
- **Vendored-bundle provenance** (addresses the community audit in [#106](https://github.com/dmnyc/sidecar/issues/106)) — `VENDOR.md` now records the exact npm package, version, license, and SHA-256 of every bundled third-party file; `scripts/update-vendor.sh` regenerates all of them from official registry artifacts, including a byte-reproducible `nip49.js` build; and CI verifies the hashes on every push and pull request, so tampering with vendored code is mechanically detectable. Also fixes the version drift between `manifest.json` and `package.json` and removes the misleading `devDependencies` entry.

### Fixed
- The PIN/confirm fields on the "create a keystore" screen no longer show a stale green checkmark next to an empty box after a reset (erase-everything, or the 21-failed-unlock auto-wipe) — the validity indicators now recompute when the fields are cleared, instead of only on typing.
- Turning the on-page "Pay with Sidecar" card off now sticks across page loads — the content script was reading the saved setting from the wrong spot in the reply, so only the live toggle push ever applied.
- Resuming a saved composer draft that contains a mention now correctly re-renders it as the resolved @name — the Write tab and the "Resume your draft?" preview previously showed the raw `nostr:npub…` string instead.

## [1.3.0] — 2026-07-09

### Added
- **Help & guides page** — a built-in guide (one click from the top bar) covering accounts, how sites remember who you are, switching accounts, the client families, and the wallet.
- **Full encrypted vault backup** — export every account *and* wallet connection into a single password-encrypted file, and restore it on another device.
- **NIP-49 (`ncryptsec`) key import/export**, plus a consolidated tabbed per-account backup screen. Revealed keys and connection strings show a scannable QR with its own auto-hide countdown; for the long wallet string the QR and text are an either/or view.
- **NIP-05 verification** — check a profile's identifier against its `/.well-known/nostr.json`.
- **Clearer signing prompt** — human-readable event-kind labels and a heads-up on unusual or unrecognized kinds (including the NIP-17 DM setup kinds).
- **Connected Sites & Activity** split into sub-tabs, each filterable by site and ordered by most-recent use.
- **Auto-zap daily cap** — a rolling daily total across all sites, alongside the existing per-zap limit.
- Configurable post-review countdown, more "open notes in" clients, an option to reuse an open client tab, a refreshed in-panel app directory, and a "share Sidecar with a friend" flow.

### Changed
- **Multi-account signing** — on sites where you've signed in with more than one account (Jumble, YakiHonne, Primal, …), every content sign confirms who's posting, so a client's own account switcher can't silently sign as the wrong key. Smoother inline account switching on first login, and an offer to reload the open client after you switch.
- **Window-correct approvals** — a signing prompt now appears on the browser window the requesting page lives in, not wherever a pinned panel or the last-focused window happens to be.
- **Quieter approvals** — repetitive background app-data syncs and DM-inbox loads are handled without a prompt for each (kind-based auto-allow for app settings, and a single approval that covers a decrypt burst), while notes, reactions, and DMs still confirm.
- **Notifications** open instantly and reconcile in the background, live-append while the bell is open, and refresh the mute list on every open.

### Security
- **Wallet spend limits** — auto-zap now enforces a daily aggregate cap, and payments are serialized per account, so a signed-in site can't drain the wallet by firing many sub-cap zaps or a concurrent burst (this also closes a check-then-pay race in the per-site budgets).
- **Message origin gate** — control messages (unlock, key reveal, owner sign/encrypt/decrypt, NWC) are restricted to an extension-page origin as defense-in-depth.
- The keystore **auto-erases after 21 failed unlocks**, with escalating backoff between attempts.

### Fixed
- Numerous panel polish and robustness fixes: the approval popup keeps its action buttons in view, revealing a secret no longer collapses a long site list, list expansion and scroll position survive live re-renders, and button spacing across the reveal and vault screens.

## [1.2.0] — 2026-07-03

### Added
- Guided setup wizard for newly generated accounts, with a live PIN strength and match check.
- Lightning address receive (LNURL-pay), a wallet address card, and one-tap profile↔wallet address sync.
- Global @-mention search (via Nostr Archives), and rendered mentions/media inside quoted notes.
- Follow-list recovery (powered by Mutable), a NIP-65 outbox relay editor, following count on the profile, a client-tag toggle, and check-for-updates in Settings/About.

### Security
- Hardened NIP-42 auto-signing, PIN strength enforcement, and OG-fetch SSRF handling.

---

Earlier releases (v1.1.x and v1.0.x) predate this changelog — see the
[git tags](https://github.com/dmnyc/sidecar/tags) and commit history.
