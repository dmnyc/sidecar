# Browser Parity — Chrome & Firefox (and why not Safari)

Sidecar ships from one shared codebase to two browser builds. This doc exists so
that **every release lands in both** — so nothing goes out to Chrome and silently
skips Firefox (or vice versa).

## The two builds

|                   | Chrome / Chromium                     | Firefox                                              |
| ----------------- | ------------------------------------- | ---------------------------------------------------- |
| Store             | Chrome Web Store (published)          | AMO — addons.mozilla.org (published)                 |
| Extension origin  | `chrome-extension://<id>/`            | `moz-extension://<uuid>/`                            |
| Background        | MV3 `background.service_worker`       | event page: `background.scripts`                     |
| Side UI           | `side_panel` (`chrome.sidePanel`)     | `sidebar_action`                                     |
| Store metadata    | —                                     | requires `browser_specific_settings.gecko`           |
| Lives on          | `main`                                | `main` — same commit, same manifest                  |
| Minimum version   | Chrome 114                            | Firefox 128                                          |

**Both builds ship from `main`, from one `manifest.json`.** There is no Firefox
branch and no second manifest — the repo's manifest carries *both* browsers' keys
so a single unpacked load works in either browser with no build step, and
`scripts/package.sh` strips each zip down to the keys its store accepts:

- **Chrome zip** drops `sidebar_action`, `browser_specific_settings`, and
  `background.scripts`.
- **Firefox zip** drops `side_panel`, `minimum_chrome_version`,
  `background.service_worker`, and the Chrome-only `sidePanel` permission (which
  the AMO validator would otherwise flag as unrecognized).

This matters when adding a background module: put it in **both**
`importScripts(...)` inside `background.js` (Chrome) **and**
`background.scripts` in the manifest (Firefox). Miss the second and the Firefox
build loads a background that's missing a module, with no error until something
calls into it.

**Current status:** shipped and live on both stores. Firefox launched in 1.5.0;
AMO is public.

**The store gap, and which way it runs.** Through 1.8.0 AMO auto-approved on
automated validation and published within minutes, while the Chrome Web Store
took up to a week, so the steady state was Firefox ahead and Chrome behind. That
has inverted: AMO review slowed to human review with no published turnaround, and
1.9.1 sat in the queue while it was already live on Chrome. Plan for Chrome
landing first and for Firefox to skip versions entirely — a Firefox user may go
straight from 1.8.0 to 1.10.0. Consequences worth holding onto:

- **Never block a Chrome release on the AMO queue.** Submit both, ship what
  clears.
- **Never withdraw a pending AMO version to replace it with a newer one.** You
  lose the queue position, and AMO locks the version string forever. Two versions
  pending at once is fine: AMO serves the highest approved version, so a late
  approval of an older one cannot downgrade anybody.
- **AMO release notes have to cover the versions Firefox skipped**, since that
  store's users never saw them. In-app is already handled — `help.html#whats-new`
  keeps every prior version's section.

## Shared vs. browser-specific

**Shared — edit once, both builds get it:**
`background.js`, `content.js`, `nostr-provider.js`, `prompt.html` / `prompt.js`,
`sidepanel.html` / `sidepanel.js`, `styles.css`, `welcome.*`, `CHANGELOG.md`,
`FEATURES.md`, and essentially all UI and logic.

**Browser-specific — all of it lives in the one manifest, stripped per store:**

- **`manifest.json`** — `background` (`service_worker` vs `scripts`), `side_panel`
  vs `sidebar_action`, `browser_specific_settings` (Firefox only),
  `minimum_chrome_version` (Chrome only), and the `sidePanel` permission.
- **Extension origin** — never hardcode a scheme. Use `chrome.runtime.getURL('/')`,
  which yields `chrome-extension://<id>/` on Chrome and `moz-extension://<uuid>/` on
  Firefox. Hardcoding `chrome-extension://` in the message-origin gate is exactly what
  blanked the Firefox panel once.
- Any `chrome.*` call that has no Firefox equivalent. Check the floor before using
  a newer API: `chrome.storage.session` needs Firefox 115, so it's safe at the 128
  minimum.

## Release checklist — run for every version bump

- [ ] Bump `version` in `manifest.json` — one file, both builds — and match it in
      `package.json`. Only the manifest reaches the zip (`package.sh` reads it and
      strips `package.json` from the archive), so a stale `package.json` ships
      nothing wrong and gets missed: it sat at 1.5.0 from v1.5.1 through v1.6.0.
- [ ] Any new background module added to **both** `importScripts(...)` in
      `background.js` and `background.scripts` in the manifest.
- [ ] Single shared `CHANGELOG.md` entry — both builds ship the same notes.
- [ ] `grep -rn "chrome-extension://\|moz-extension://"` in logic files → should be
      none outside comments; origins come from `runtime.getURL`.
- [ ] **Chrome smoke test** — load unpacked; exercise the approval popup, side panel,
      wallet, a media upload (kind 24242), and a repost content preview.
- [ ] **Wallet preflight, with a real wallet.** In the unpacked build: Send opens, a
      pasted BOLT11 shows its amount, a lightning address resolves, Receive makes an
      invoice. Wallet code reaches money, so this one is never skipped for a release that
      "did not touch the wallet": a shared style or helper can.
- [ ] **Relay review.** Run `npm run check-relays -- --write-test`: every bootstrap,
      starter and indexer relay must be live, and every starter relay must take a post from
      a brand-new key. Then `npm run review-relays`, which also probes a wider candidate
      list and counts how many published relay lists name each relay. A pool relay it says
      to drop comes out of `relay-policy.js` and `PRIVACY.md` in this release; a candidate it
      suggests is added only with a reason, and either way `docs/relay-pool.md` says why.
- [ ] **Theme check.** Run `test/manual/theme-sweep.html` (instructions at the top of the
      file) and read the pictures as well as the table: it must say every theme passes.
      Then `git diff vPREV..HEAD -- themes/ styles.css` and read every hunk that touches a
      selector list or a blanket rule. The wallet card and a transaction row are in the
      sweep; look at them in the square themes (Werkstätte, Ben Day, Turnstile) in
      particular. A control the release adds has to be drawn in
      `test/manual/theme-surfaces.html` first, or the sweep never sees it.
- [ ] **Lock-screen check.** Run `test/manual/lock-sweep.html` and look at every theme's
      lock screen, not only the summary: it must say no overlaps were measured. Run it again
      at a short panel (`?h=700`) and at the largest panel zoom (`?zoom=1.2`) when a lock
      screen, a theme or the zoom changed this release.
- [ ] **Store screenshots check.** The gallery in the Chrome Web Store, on AMO and in the
      sidecar.top slideshow is one set, and it has to show the product as released. Run
      `node scripts/store-screenshots/needed.js`: it draws the gallery from the last tag and from the
      release commit, compares the pictures, and exits 1 when an image changed (or the capture
      itself did). On a hit, make the set on the release commit
      (`node scripts/store-screenshots/run.js --release X.Y.Z …`, see
      `scripts/store-screenshots/README.md`), look at every image in `store/screenshots-X.Y.Z/chrome`
      and `/firefox`, and upload them to both stores and the site. No hit, no new set. A pull request
      that changes the interface is not done until this pass can be made from it.
- [ ] **Size & cleanup audit.** Run `npm run release-audit` (`scripts/release-audit.mjs`).
      Review oversized directory icons (>128px or >10 KB), heavy help screenshots or theme
      rasters, unreferenced assets, orphaned locale keys, stale `TODO`/`DEPRECATED` markers,
      and oversized historical comment blocks. Downsize media where visual quality holds,
      remove dead code/strings/assets, and condense outdated prose — do **not** minify
      application JS/CSS (keep shipped source readable for store review, per
      `docs/theme-asset-size-audit-2026-10-06.md`).
- [ ] **Directory check.** Run `npm run check-directory` (`scripts/check-directory.js`). Every
      card in the Nostr apps directory and the Wallets list must answer and every logo must draw:
      it fetches each link and logo as a browser asks, judges a logo by its bytes (a bot check
      or a catch-all page answers 200 with HTML), then opens both pages in the real extension
      and checks that every logo drew. It exits 1 on a failure; fix or remove the card, and
      bundle a logo under `icons/apps/` when its host turns browsers away. A warning (a site
      behind a bot check, a link that now lands elsewhere) is opened by hand. Then sync the
      site's catalog, so sidecar.top shows the same cards.
- [ ] **Firefox smoke test** — `about:debugging` → This Firefox → Load Temporary Add-on;
      exercise the sidebar, an approval, and confirm the panel actually renders (the
      blank-panel regression — i.e. the origin gate lets extension pages through).
      Don't skip this when Firefox ships first: **AMO permanently locks a version
      string**, so a Firefox-only bug found after upload can't be fixed as the same
      version — it forces a point release, and the two stores end up on different
      numbers.
- [ ] Tag `vX.Y.Z`, then `scripts/package.sh vX.Y.Z` (it requires the tag and a clean
      tree, and emits both store zips), then `scripts/package-source.sh vX.Y.Z`
      for `dist/sidecar-X.Y.Z-source.zip`.
- [ ] **On AMO, answer YES to the machine-generated-code question and upload the
      source zip.** Every release, without re-arguing it. `nip49.js` is an esbuild
      bundle, which meets AMO's definition on its own, and the store zip strips
      `scripts/` and `VENDOR.md` — every answer a reviewer needs is only in the
      source zip. Paste `REVIEWERS.md` into the build-instructions field.
      Under-declaring this is what gets an add-on rejected and taken down;
      over-declaring only slows the review.
- [ ] Submit to **both** stores at once, and ship whichever clears first — see
      the store gap above.

## Known cross-browser gotchas

- **Origin gate** (`background.js`) — use `runtime.getURL('/')`, not a hardcoded scheme.
- **Side UI** — `chrome.sidePanel` (Chrome) vs `sidebar_action` (Firefox); the manifest
  key and the open/close behavior both differ.
- **Background** — MV3 service worker (Chrome) vs event page `background.scripts`
  (Firefox). Keepalive concerns are Chrome-specific but harmless on Firefox.
- **AMO** — Firefox refuses to install without `browser_specific_settings.gecko.id`,
  and AMO rejects a re-upload of a version string it already has.

## Safari — asked for often, blocked on one thing

**Short answer: no, and the reason is the side panel, not the crypto.**

Safari has shipped Safari Web Extensions since Safari 14, and most of what Sidecar
calls would port. The blocker is the container the whole product lives in.

| What Sidecar needs | Chrome | Firefox | Safari |
| --- | --- | --- | --- |
| `sidebar_action` | no | 54 | **no** |
| `side_panel` / `chrome.sidePanel` | 114 | no | **no** |
| `content_scripts` | yes | 48 | 14 |
| `content_scripts.world` (MAIN) | 111 | 128 | **18** |

Source: MDN browser-compat-data, `webextensions/manifest/` and
`webextensions/api/`, read 2026-09-17. Check it again before quoting this, rather
than quoting this.

**Safari implements neither side-UI API.** Not the Firefox one, not the Chrome one.
The only container a Safari extension gets is a toolbar popup, and a popup is
dismissed the moment focus leaves it. That takes out the composer mid-sentence,
the draft you were writing, the wallet, a payment in flight, and the approval
queue. Sidecar is not a popup with a side panel bolted on; it is a side panel.
Porting it to a popup is not a port, it is a different product with different
guarantees.

**The part people assume is the problem is fine.** `window.nostr` is injected by a
`world: "MAIN"` content script, and Safari has supported that since Safari 18. So
the NIP-07 mechanism, the keystore, WebCrypto, and the relay WebSockets would all
work. It really is only the window it lives in.

**And distribution is a second job.** Safari extensions ship inside a macOS or iOS
app through the App Store, not as a file you can host. That means an Apple
Developer account, Xcode, and App Store review of an extension that holds private
keys and moves Lightning payments.

**What would change this.** Safari shipping any side-UI API. If that happens the
conversation is worth reopening, because nothing else here is a real obstacle.

**The genuinely interesting version of the question is iOS**, where a Safari
extension is the only way to get a signer into the browser at all. That is a
product decision rather than a port, and it faces the same popup constraint.

---

*Keep this doc honest: it described a separate `feat/firefox-port` branch and a second
Firefox manifest long after both were gone, and its checklist told you to bump a file
that no longer exists. If the build layout changes again, fix this in the same PR.*
