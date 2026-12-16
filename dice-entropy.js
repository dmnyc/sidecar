// Sidecar — a key from dice rolls or coin flips: the arithmetic, with nothing on screen.
//
// The method and the fairness thresholds follow the dice and coin design in Nostr WoT,
// the Nostr signer and wallet extension by Leon Acosta (github.com/nostr-wot), and its
// derivation is SeedSigner's for dice, so a person can check the result on other tools.
// Nostr WoT's code is GPL-3.0 and Sidecar is MIT: this is written from the documented
// behavior, not from that code.
//
// THE RESULTS ARE THE KEY, AND NOTHING ELSE IS. The digits are hashed exactly as they were
// entered: no browser randomness, salt or clock goes in, because then the same rolls would
// not give the same words anywhere else and nobody could check them by hand. The cost of
// that is the person's: a bad die or a pattern typed by hand makes a weak key, which is why
// the count is the full 256 bits and assess() looks for the giveaways.
//
//   entropy = SHA-256(the results as ASCII digits, in order)   all 32 bytes
//   words   = BIP-39(entropy)                                   24 words
//   key     = NIP-06(words)                                     m/44'/1237'/0'/0/0
//
// A die is its face, 1 to 6 (a six stays 6); a coin is heads 1, tails 0.
(function (root) {
  'use strict';

  const DICE_ROLLS = 99;   // 99 × log2(6) ≈ 255.9 bits, the usual count for 24 words
  const COIN_FLIPS = 256;  // one bit each

  const SOURCES = {
    dice: { count: DICE_ROLLS, min: 1, max: 6, bits: Math.log2(6) },
    coin: { count: COIN_FLIPS, min: 0, max: 1, bits: 1 },
  };

  function spec(source) {
    const s = SOURCES[source];
    if (!s) throw new Error('Unknown source: ' + source);
    return s;
  }

  function required(source) { return spec(source).count; }

  // Bits so far, for the progress line. Never more than the 256 the words can hold.
  function bitsFor(source, n) { return Math.min(256, n * spec(source).bits); }

  function isValid(source, value) {
    const s = spec(source);
    return Number.isInteger(value) && value >= s.min && value <= s.max;
  }

  function encode(source, results) {
    for (const v of results) {
      if (!isValid(source, v)) throw new Error('Not a ' + (source === 'dice' ? 'die roll' : 'coin flip') + ': ' + v);
    }
    return results.join('');
  }

  // The 32 bytes. Async because the browser's SHA-256 is.
  async function entropyOf(source, results) {
    const need = required(source);
    if (results.length < need) throw new Error('Needs ' + need + ' results, has ' + results.length + '.');
    const digits = new TextEncoder().encode(encode(source, results));
    return new Uint8Array(await root.crypto.subtle.digest('SHA-256', digits));
  }

  // The 24 words, as an array. `bip39` is SidecarNip06 (nip06.js); passed in so the tests
  // can load the same vendored file.
  async function wordsFor(source, results, bip39) {
    const lib = bip39 || root.SidecarNip06;
    const entropy = await entropyOf(source, results);
    try {
      return lib.entropyToMnemonic(entropy, lib.wordlist).split(' ');
    } finally {
      entropy.fill(0); // best effort: the words are still a string somewhere
    }
  }

  // FAIRNESS: WARN, NEVER REFUSE. Each check fires on honest results well under one time
  // in a thousand, and none can prove a sequence is good, only that some look wrong: a
  // face that never came up, a long run of one value (a held key), or counts too lopsided
  // for a fair die or coin. Run on a full set only.
  //   dice: a face missing (≈1e-7), a run of 8 or more (≈3e-4), chi-square over 5 degrees
  //         of freedom above 20.5 (the 0.1% critical value)
  //   coin: a run of 20 or more (≈2e-4), heads more than 5 standard deviations from half
  //         (≈6e-7), where the deviation is √n / 2
  function assess(source, results) {
    const out = [];
    if (results.length < required(source)) return out;
    let run = 1;
    let longest = 1;
    for (let i = 1; i < results.length; i++) {
      run = results[i] === results[i - 1] ? run + 1 : 1;
      if (run > longest) longest = run;
    }
    const n = results.length;
    if (source === 'dice') {
      const counts = [0, 0, 0, 0, 0, 0];
      for (const v of results) counts[v - 1]++;
      if (counts.includes(0)) out.push('missing-face');
      if (longest >= 8) out.push('long-run');
      const e = n / 6;
      let chi = 0;
      for (const c of counts) chi += (c - e) * (c - e) / e;
      if (chi > 20.5) out.push('lopsided');
    } else {
      let heads = 0;
      for (const v of results) heads += v;
      if (longest >= 20) out.push('long-run');
      if (Math.abs(heads - n / 2) > 5 * (Math.sqrt(n) / 2)) out.push('lopsided');
    }
    return out;
  }

  const api = { DICE_ROLLS, COIN_FLIPS, required, bitsFor, isValid, encode, entropyOf, wordsFor, assess };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SidecarDice = api;
})(typeof self !== 'undefined' ? self : globalThis);
