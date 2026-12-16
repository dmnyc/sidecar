# Vendored code provenance

Sidecar has no build step: what ships is what's committed. Third-party code is
vendored as six bundled files, each traceable to official artifacts published
on registry.npmjs.org. This file records exactly where each bundle comes from so
that anyone can re-derive and verify them — no trust in this repo required.

`scripts/vendor-hashes.sha256` holds the SHA-256 of each vendored file and is
checked by CI on every push and pull request. To verify a checkout yourself:

```sh
sha256sum -c scripts/vendor-hashes.sha256
```

To verify provenance from scratch (or refresh the bundles), run
`scripts/update-vendor.sh`: it downloads the pinned versions below from
registry.npmjs.org, copies the official files into place, rebuilds `nip49.js` and `nip06.js`,
and rewrites the hash file. After running it against a clean checkout,
`git diff` should be empty.

## The bundles

| File | Package | Upstream file | License | SHA-256 |
|---|---|---|---|---|
| `nostr-tools.js` | [`nostr-tools@2.23.11`](https://www.npmjs.com/package/nostr-tools/v/2.23.11) | `lib/nostr.bundle.js` (byte-exact) | Unlicense | `ad5733e6a9bef26e60f61d712a073ff79263b678d7dcf0c562e26dc389a89562` |
| `nip49.js` | built from `nostr-tools@2.23.11` (see below) | — (reproducible local build) | Unlicense (+ MIT deps) | `bf2f461cfc78120933e1a745697f7a5cc735d535353b38fbba2dbeb96231fd6a` |
| `nip06.js` | built from `nostr-tools@2.23.11` (see below) | — (reproducible local build) | Unlicense (+ MIT deps) | `c28b0bea3414ded55e9c8c03ef8b7cd50c22439c84db641ee50eda773efc269f` |
| `jsqr.js` | [`jsqr@1.4.0`](https://www.npmjs.com/package/jsqr/v/1.4.0) | `dist/jsQR.js` (byte-exact) | Apache-2.0 | `bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859` |
| `qrcode-generator.js` | [`qrcode-generator@2.0.4`](https://www.npmjs.com/package/qrcode-generator/v/2.0.4) | `dist/qrcode.js` (byte-exact) | MIT | `79ec86f82856005b1c887905cfccfcfbec3821ca61c7fd5a952faa5f778f791c` |
| `emoji-data.js` | [`unicode-emoji-json@0.9.0`](https://www.npmjs.com/package/unicode-emoji-json/v/0.9.0) + [`emojibase-data@17.0.0`](https://www.npmjs.com/package/emojibase-data/v/17.0.0) | `data-by-group.json` + `en/compact.json` (reduced and joined, see below) | MIT | `b031347618b2b5cb9e1ac505b4ebacb4ed067e33a4a11b700755786ebeff11c5` |

## The nspam model

`models/nspam.bin` is data, not code: the reply-spam model
[nspam](https://huggingface.co/barrydeen/nspam) v2.4 (MIT), 500 LightGBM trees and an
isotonic calibration table, repacked from the published `model.txt` and `calibration.npz`
into the compact format `nspam.js` reads. `scripts/build-nspam-model.py` downloads both at
a pinned revision (`29f76c80010554f64ef385608b20aad50ea0498e`), checks each against a pinned
SHA-256, and writes the file byte-reproducibly; it also copies the model's reference cases
into `test/fixtures/nspam/`, which `test/nspam.test.js` runs `nspam.js` against.

| File | Source | License | SHA-256 |
|---|---|---|---|
| `models/nspam.bin` | `barrydeen/nspam` v2.4, `model.txt` + `calibration.npz` (repacked) | MIT | `67e3f69c5bcde9e5ec14d68382665aa3f5d72b6deed8d9235dd2d110e7b642c8` |

`nspam.js` is first-party: a port of the model's feature pipeline, written from the Go port
in `nspam-strfry` (MIT) and corrected to Python's whitespace and word classes where the
reference cases showed it differed.

All licenses are permissive and compatible with this repository's MIT license.
(The previous QR renderer, `qrious`, was GPL-3.0 and has been replaced by
`qrcode-generator` plus the first-party `qr.js` adapter.)

## How `nip49.js` is built

nostr-tools' prebuilt browser bundle doesn't export the NIP-49 module, so
`nip49.js` is bundled by `scripts/update-vendor.sh` from official packages only:

- Entry: `export * from "nostr-tools/nip49";`
- Bundler: `esbuild@0.28.1`, `--bundle --format=iife --global-name=SidecarNip49`
- Input: `nostr-tools@2.23.11`, which pins its own dependencies **exactly**
  (`@noble/ciphers@2.1.1`, `@noble/hashes@2.0.1`, `@scure/base@2.0.0`, …), so
  the entire input set is deterministic and the output is byte-reproducible.
- npm is invoked with `--ignore-scripts`; nothing from the registry executes
  during the build.

Rebuilding with the same pins yields the same SHA-256 as the table above.
The build is verified against the NIP-49 spec test vector
(`ncryptsec1qgg99…` + password `nostr` → `35014541…378683`).

## How `nip06.js` is built

The same way and from the same install as `nip49.js`, for recovery words: the dice and
coin page turns its results into 24 words, and the panel turns words into a key.

- Entry: `privateKeyFromSeedWords` and `validateWords` from `nostr-tools/nip06`,
  `entropyToMnemonic` from `@scure/bip39`, and its English `wordlist`.
- Bundler: `esbuild@0.28.1`, `--bundle --format=iife --global-name=SidecarNip06`
- Input: `nostr-tools@2.23.11` and the `@scure/bip39@2.0.1` and `@scure/bip32@2.0.1` it
  pins exactly, so the output is byte-reproducible.

The build is checked by `test/dice-entropy.test.js` against two published vectors:
SeedSigner's 99-roll dice vector (`655152…234612` → `eyebrow obvious such … claim radio`)
and NIP-06's first (`leader monkey parrot …` → `7f7ff03d…f1ccba9a`).

## How `emoji-data.js` is built

It is the one bundle assembled from TWO packages, because neither ships both halves.

`unicode-emoji-json`'s `data-by-group.json` gives the character, its name and the group
it sits in. It is 838KB, because it also carries a slug, a Unicode version, an emoji
version and a skin-tone flag for each of the 1,914 entries.

`emojibase-data`'s `en/compact.json` gives the search keywords, which are
[CLDR 48 annotations](http://cldr.unicode.org/index/downloads/cldr-48) as defined by
[UTS #35](http://unicode.org/reports/tr35/tr35-general.html#Annotations). They are here
because names are descriptions of pictures rather than words for things: the face most
people would call "happy" is named `grinning face`, so before this, searching the picker
for how you feel returned nothing at all. These are Unicode's own vocabulary for that
problem, which is the reason to take them from a source rather than invent them.

`scripts/update-vendor.sh` joins the two on the character, normalizing away the
variation selector, since the sets disagree about VS16 for 152 emoji. The join is total,
and the script fails rather than emitting a table where any emoji silently lost its
keywords. Keywords already contained in the name are dropped, because the search reads
both and storing `pizza` twice pays bytes for nothing. The result is
`[[group, [[char, name, keywords?], …]], …]` and 100KB, against 838KB + 558KB of input.

Reproducible for the same reasons `nip49.js` is: both inputs are pinned tarballs already
checked against the registry's integrity hashes, the order is the source file's own
(CLDR order, which is the order a picker should present), and `JSON.stringify` over the
same structure is byte-stable. Nothing from either package executes; both are read as
JSON.

## Updating

1. Edit the version pins at the top of `scripts/update-vendor.sh`.
2. Run the script. With new pins it refuses the resulting hash change on the
   first run (leaving the tree untouched) — re-run it with
   `--accept-hash-change` to write the new bundles and hashes, then review
   the diff of the regenerated bundles.
3. Update the version/hash table above to match `scripts/vendor-hashes.sha256`.
4. Commit the bundles, the hash file, and this table together — CI fails if
   the files and the hash file ever disagree.

## Streaming prototype

`hls.js` is the byte-exact, unminified `dist/hls.js` from the official npm `hls.js@1.7.3` archive (Apache-2.0). SHA-256: `81b783697c4a08d7e7218303665f49e04b72dda1c67ff9677719586fcfe25fb7`. The registry SHA-512 integrity was verified before extraction. `scripts/update-vendor.sh` reproduces the copy. No CDN scripts, new first-party minification, or remote executable code are used. The full build supports separate HLS audio renditions, including radio streams.
