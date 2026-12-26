# Store screenshots

The five images in the Chrome Web Store gallery and the AMO listing, made from the real extension so
they show the product as it is. Each is a headline and one to three of Sidecar's own panels on its
own backdrop. No website and no browser window is in the picture, so one set serves both browsers,
and an image goes out of date only when its panel changes.

## Every release: does the gallery need a pass?

```sh
node scripts/store-screenshots/needed.js            # the latest v* tag against HEAD
node scripts/store-screenshots/needed.js v1.20.4 BRANCH
```

It draws the gallery twice, from the last release and from the commit being judged, with the same test
keys and pretend wallet, and compares the pictures. Exit 0 means every image is the same and the live
set stands; exit 1 names the images that changed, and the scenes inside them, and keeps both drawings to
look at; exit 2 means it could not tell. It takes about three minutes and needs no password.

An image counts as changed when it differs, or when a scene drawn into it does: the scenes are
photographed at twice the size the gallery shows them, so a small real change can shrink out of sight in
the image and still be measured in its scene.

It cannot see a change to what the capture photographs, which moves both drawings alike. When the
capture changed since the tag it says so and exits 1. `--files-only` skips the drawing and lists the
interface files that changed: a quick guess, not an answer.

Read the headlines too. They have to stay true, which is why none of them carries a number.

## Making the final set

On the release commit, with a clean tree:

```sh
node scripts/store-screenshots/run.js --release 1.22.0
```

It asks once for the demo vault's export password, at a hidden prompt (or takes it from
`SIDECAR_DEMO_VAULT_PASSWORD`), and writes the five images and
`capture-info.json` to `store/screenshots-1.22.0/`, saying which are new since the last set there. It
takes about a minute and a half. `store/` is gitignored, so the set stays local until you upload it. Look
at every image before you do.

A release set refuses test keys and a vault key that is not the person's.

To check a layout or new wording without the vault: `run.js --fixture-accounts --out DIR`.

## What is real and what is not

- **Real:** the extension, its panel, its default relays, and the approval cards, which come from a page
  asking through `window.nostr` and `window.webln`.
- **Pretend:** the wallet (a NIP-47 service on the local relay that answers with the balance and history in
  `personas.js`), the people's profile events, the invoice, and the site: a blank page
  at a real client's address, the same client as in Coaster's images.
  Every card is answered with Reject, so nothing is signed or paid.
- **No build string:** before each photograph the capture puts the version chip in its faded state, so the
  gallery never names a version.
- **One line taken out:** a card says when its site is not in view. The panel is photographed as a tab of
  its own, in front of the site's; beside the site, where the side panel is, the line is not there.
- **The network:** nothing is fetched. Chrome sends the panel's default relay hostnames, the pictures'
  host and the site to a local TLS server.

## Inputs

- **The demo vault** (`--vault`, default `~/Sidecar Backups/sidecar-demo-cast/vault.json`): gives Scott,
  Zelda and Langston their real keys, so the panel shows their real public keys. Throwaway accounts: never put a
  real one, or a real wallet, in it.
- **Portraits** in `~/.local/share/sidecar-images/fixtures/` (override with `SIDECAR_STORE_FIXTURES`):
  `<name>-avatar.png` for Scott, Zelda, Dorothy and Langston. A missing one is drawn as a colored initial.
  The originals, their sources and the script that crops and tints them are beside the vault, in
  `public-domain/`.

## Layout

`manifest.json` holds each image's headline, text and panels, `layout.js` where the panels sit, and
`compose.js` the backdrop and type.

## Not automated yet

Uploading to the stores is by hand, and so is replacing the panels on the sidecar.top homepage, which
are the accounts and theme scenes of a run (`panels/` in an `--out` folder). `scripts/publish-images.mjs` publishes a file to a
Blossom server and records its URL, for when that step is built.
