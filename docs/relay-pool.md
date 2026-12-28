# The starter relay pool

The relays in `STARTER_RELAYS` (`relay-policy.js`) are what a new account is offered at the
end of setup, and what the Profile tab lists under **Suggested relays**. This file records
why each one is there, so that dropping or adding one is a decision with a reason.

## What a relay needs to be in the pool

- **Open and free.** It answers reads without sign-in and takes posts without payment.
- **Takes a post from a brand-new key.** Web-of-trust and membership relays turn away a
  key nobody follows yet, which is every new account. `npm run check-relays -- --write-test`
  checks this from a throwaway key.
- **Not an indexer.** Indexers keep profiles and lists, not notes.
- **Read by someone.** `npm run review-relays` counts how many published relay lists name it.
  A relay almost nobody reads from is fine to offer, but is never the only one ticked.

## How accounts are spread across it

Setup ticks three relays for each account, chosen from the account's key:

1. the first relay in the pool, always;
2. one of the next three, the most-read relays that are not the largest;
3. one more from anything except the largest (Primal, Ditto and Damus, `STARTER_LARGE`).

Primal, Ditto and Damus stay in the pool to choose, but are never ticked by default: every
new account used to start on the largest relays, which put every new key on the same few
servers.

## The pool

Reach is the number of sampled relay lists that name the relay as a read relay. Measured
2026-12-06 from the NIP-65 indexers (two samples, 7,288 and 3,631 lists).

| Relay | Why it is in | Reach |
| --- | --- | --- |
| relay.btcforplebs.com | Always ticked first, chosen to spread new accounts off the largest relays | 3–4 |
| nostr.data.haus | Widely read, open, fast to take a new key | 34–287 |
| relay.snort.social | Widely read, open | 74–166 |
| relay.nostr.net | Widely read, open | 22–82 |
| relay.primal.net | Largest; offered, never ticked by default | 663–993 |
| relay.ditto.pub | Large; offered, never ticked by default | 392–534 |
| relay.damus.io | Large; offered, never ticked by default. Added 2026-12-07 in place of offchain.pub | not sampled |
| relay.coinos.io | Open, takes a new key | 7–20 |

## Left out, and why

| Relay | Why not (as of 2026-12-06) |
| --- | --- |
| offchain.pub | Stopped accepting connections (2026-12-07) |
| nostr.bitcoiner.social | Asked for sign-in (2026-12-22), then refused connections (2026-12-27) |
| nos.lol, nostr.mom, nostr.oxtr.dev | Connection timeouts |
| nostr-pub.wellorder.net, relay.nostr.bg, relay.mostr.pub, relay.0xchat.com | Refused connections |
| relay.nostrplebs.com | Turns away keys without its own NIP-05 |
| wot.utxo.one, relay.lexingtonbitcoin.org | Web-of-trust: turns away new keys |
| nostr.wine, theforest.nostr1.com, nostr.einundzwanzig.space | Paid or restricted writes |
| relay.fountain.fm | Took about five seconds to answer a read |
| relay.nos.social | Read-only in the bootstrap set; little reach |

## Changing it

Run `npm run review-relays` before each release (it is on the release checklist in
`BROWSER_PARITY.md`). A pool relay it says to drop comes out of `STARTER_RELAYS` and
`PRIVACY.md` in that release, with a line here. A candidate it suggests goes in only with a
reason written here. `test/relay-privacy-sync.test.js` fails if `PRIVACY.md` misses a host.

relay.damus.io answers a browser but turns away other clients with a 503, so
`npm run check-relays` reports it down from a script. Check it from a browser before
dropping it: on 2026-12-07 it took a list from a brand-new key there and served it back.
