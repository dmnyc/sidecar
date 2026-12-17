# Store screenshots

The five images in the Chrome Web Store gallery, the AMO listing and the sidecar.top slideshow,
generated from the real extension so they show the product as it is. The set is Chrome's, plus a
Firefox set with the panel on the left where Firefox puts its sidebar.

## Every release: does the gallery need a pass?

```sh
node scripts/store-screenshots/needed.js            # the latest v* tag against HEAD
node scripts/store-screenshots/needed.js v1.20.4 BRANCH
```

It draws the gallery twice, from the last release and from the commit being judged, with the same
test keys, pretend wallet and plain stand-in for the client's page, and compares the pictures. Two
drawings of one tree come out the same to the pixel, so the answer is certain: exit 0 means every
image is the same and the live set stands; exit 1 names the images that changed, and the scenes
inside them, and keeps both drawings to look at; exit 2 means it could not tell. It takes about three
minutes and needs no password.

An image counts as changed when it differs, or when a scene drawn into it does: the scenes are
photographed at twice the size the gallery shows them, so a small real change can shrink out of
sight in the image and still be measured in its scene.

It cannot see the client's own page beside the two approval cards (a live site, not ours), or a
change to what the capture photographs, which moves both drawings alike. When the capture changed
since the tag it says so and exits 1. `--files-only` skips the drawing and lists the interface files
that changed: a quick guess, not an answer.

## Making the final set

On the release commit, with `version.js` stamped for it (`scripts/stamp-version.sh`) and a clean tree:

```sh
node scripts/store-screenshots/run.js --release 1.17.1 \
  --client-url https://CLIENT/ --recipe RECIPE.json
```

It asks once for the demo vault's export password, at a hidden prompt. It writes
`store/screenshots-1.17.1/chrome/` and `/firefox/`, each a complete set of five, and
`capture-info.json` (version, commit, which client, whose keys). `store/` is gitignored, so the set
stays local until you upload it. Look at every image before you do.

A release set refuses test keys, a vault key that is not the person's, and a set with an image
missing.

### Only what changed

Most releases leave the two client-page images (4 and 5) alone, and those are the slow, fragile part: they
open the live client over the network and walk its login and a zap. Leave them out:

```sh
node scripts/store-screenshots/run.js --release 1.17.2 --changed
```

`--changed` makes the images that need no client page (1 to 3, in about a minute), compares each with the
newest earlier set in `store/` (`--previous X.Y.Z` picks another), and fills the rest of the new set from that
one, so it is still complete. The summary says which images are **new** (upload these), which were made again
and came out **the same** (nothing to upload), and which were **carried** over. The comparison is of pixels, not
files, because the lock screen's glow moves a little between two photographs of the same screen; a few levels of
drift does not count and a changed line of text does. `capture-info.json` records the status of every file.

`--only 1,3` (numbers, or names such as `wallets`) makes just those; `--only 4,5 --client-url ... --recipe ...`
takes the client images again. The panel scenes the other images need are skipped, and the live client is not
opened unless 4 or 5 is named. Images 4 and 5 are never judged unchanged by a run that skips them: whether the
approval cards or the payment card changed is what `needed.js` measures, and if they did, name them.

## What is real and what is not

- **Real:** the extension, its panel, its default relays, its pages, and the approval cards. The cards
  come from a real page at the client's address asking through `window.nostr` and `window.webln`.
- **Pretend:** the wallet (a NIP-47 service on the local relay that answers the balance and history in
  `personas.js`), the people's profile events, and the invoice when the client does not make one.
  Nothing is ever paid: the payment card is always answered with Reject.
- **No build string:** the first-run and lock screens print the version at the foot and fade it out after
  four seconds. Before each photograph the capture puts that chip in its faded state, so the gallery never
  names a version and its first image does not go out of date with every release.
- **Signed in or not:** by default every card is answered with Reject, so no key leaves the machine and
  the client receives nothing. A recipe with `"signedIn": true` approves the login card with Allow once,
  so the client sees the demo account's public key and shows its signed-in view. Its steps may then
  answer the cards a payment raises, each only when named: `{ "answer": [ { "approve": "Sign", "when":
  "zap request" }, ... ], "until": "lightning payment" }` presses the matching button on each card in
  whatever order they arrive and stops at the payment card. A card no rule names stops the run and is
  named in the error, so a recipe can never sign an event it did not list. Sharing the pretend wallet's
  balance and signing a zap request are the usual two; the request goes to the note author's Lightning
  provider, which hands back a real invoice that the capture never pays. Choose a source and a note
  whose author expects it, such as your own.
- **Window size:** a recipe is driven in the capture browser's own window, which is narrow, and only
  photographed at 1280 × 910. A client that picks a phone layout by width needs `"viewport": true`, which
  sets the photographed size from the start. Leave it out for a recipe tuned at the default window.
  A client that shows Sidecar's own "Request to pay" card needs a press on it:
  `{ "shadowClick": "button.pay" }`, then another `answer` for the payment card that follows.
- **The network:** only the client's live page uses it. Chrome sends the panel's default relay hostnames
  and the picture hosts to a local TLS server, so the panel runs with its own settings and its own
  addresses and nothing else is fetched. With a live client, the public indexers and starter relays stay
  on the real network too (the client reads them, and Chrome's address rules cover every page), so the
  panel's own profile and relay-list lookups can reach them as well.

## Inputs

- **The demo vault** (`--vault`, default `~/Sidecar Backups/demo-accounts-vault-2026-11-07.json`): gives
  Gatsby his real key, so the panel shows his real public key.
- **Fixtures** in `~/.local/share/sidecar-images/fixtures/` (override with `SIDECAR_STORE_FIXTURES`):
  `gatsby-avatar.jpg`, `gatsby-banner.jpg`, and `<name>-avatar.jpg|png` for Amelia, Kandinsky and Holden.
  A missing one is drawn as a colored initial.
- **The client and a recipe:** which client to feature is chosen at capture time. A recipe is a small
  JSON file of clicks that takes the client's page to the moment that asks Sidecar for something
  (see `recipes.js`): the steps click by text or selector (retrying while a live page draws its dialogs),
  send a real mouse click when a button needs a user gesture, wait for text, answer cards in the panel,
  and press a control inside one of Sidecar's own in-page cards (closed shadow roots, reached through the
  DevTools protocol). When a step fails, the page and the panel are saved beside the other captures.
  Without a recipe the page is asked directly. The recipe for the client in use lives with your other
  capture inputs, not in the repo, because the client's buttons change.

## Layout

`manifest.json` holds the plate color and the position, size and corner radius of every picture.
Change the background there. `layout.js` mirrors the two-up images for Firefox.

## Not automated yet

Uploading to the stores and the site is by hand. `scripts/publish-images.mjs` publishes a file to a
Blossom server and records its URL, for when that step is built.
