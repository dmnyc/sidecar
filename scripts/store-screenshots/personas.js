'use strict';
// The people in a store screenshot, and the pretend wallet's history.
//
// Scott, Zelda and Langston are the demo accounts: their keys come from the demo vault when a run
// is given one, so the panel shows their real public keys. Without a vault they get fixed
// test keys, enough to see a layout but not to publish. The others only ever appear as a
// name and a face beside a transaction. Everyone's picture is <id>-avatar in the fixtures folder.

const AVATAR_HOST = 'avatars.example';

// The public keys these people have, so a vault that gives someone else's key under their name is
// noticed rather than shown. Public keys only.
const EXPECTED_NPUB = {
  scott: 'npub1mkaf4dmankunpl9rczs7sm4vnlw3q4m0uyl4tpsy79gmwrqlmxmqdmpntc',
  zelda: 'npub1lgsnzc654mnckuls2lye3aca6mc6c6hadr5eptu263r3yx2twsrs093vgc',
  langston: 'npub1jy2m3yfyuhlnsl55a4hvy62a5l0cpte5e9uvadfxzejnzy4v08fskrgkgf',
};
const hex = (n) => n.toString(16).padStart(2, '0').repeat(32);

// `vaultAccounts`: [{ name, nsec }] from the demo vault, or null.
function personasFor({ NT, vaultAccounts }) {
  const fromVault = (name) => (vaultAccounts || []).find((a) => String(a.name || '').toLowerCase() === name);
  const make = (id, name, fixtureByte, extra = {}) => {
    const v = fromVault(id);
    let secretHex = hex(fixtureByte);
    if (v && v.nsec) {
      const d = v.nsec.startsWith('nsec1') ? NT.nip19.decode(v.nsec).data : v.nsec;
      secretHex = typeof d === 'string' ? d : Array.from(d).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    const sk = Uint8Array.from(secretHex.match(/../g).map((h) => parseInt(h, 16)));
    const pubkey = NT.getPublicKey(sk);
    const expected = EXPECTED_NPUB[id];
    return {
      id, name, secretHex, sk, pubkey, fromVault: !!v,
      keyMatches: !v || !expected || NT.nip19.npubEncode(pubkey) === expected,
      picture: `https://${AVATAR_HOST}/${id}.svg`,
      ...extra,
    };
  };
  return {
    scott: make('scott', 'Scott', 0x31, { lud16: 'scott@sidecar.top', following: 101, sats: 206845, walletSecretHex: hex(0xb2) }),
    zelda: make('zelda', 'Zelda', 0x32, { lud16: 'zelda@sidecar.top', following: 87, sats: 61920, walletSecretHex: hex(0xb3) }),
    dorothy: make('dorothy', 'Dorothy', 0x33),
    langston: make('langston', 'Langston', 0x34, { lud16: 'langston@sidecar.top', following: 214, sats: 438175, walletSecretHex: hex(0xb4) }),
  };
}

// Colored initials, for anyone without a picture in the fixtures folder.
function avatarSvg(name, seed) {
  const hues = [265, 28, 160, 330, 200];
  const hue = hues[seed % hues.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">`
    + `<rect width="256" height="256" fill="hsl(${hue} 45% 32%)"/>`
    + `<text x="128" y="128" font-family="Helvetica, Arial, sans-serif" font-size="120" font-weight="600" fill="#f4ecff" `
    + `text-anchor="middle" dominant-baseline="central">${name[0].toUpperCase()}</text></svg>`;
}

// The Wallet tab's history, newest first, the way a wallet answers list_transactions.
// A zap received carries the sender's signed zap request as its description (that is how the
// panel learns who it came from); a zap sent carries nothing, so those are named through the
// pay-meta record the panel keeps for what it paid. Amounts are in millisatoshis.
function historyFor({ NT, personas, now }) {
  const { scott, zelda, dorothy, langston } = personas;
  const zapRequest = (from, to, sats, note) => JSON.stringify(NT.finalizeEvent({
    kind: 9734, created_at: now, content: note || '', tags: [['p', to.pubkey], ['amount', String(sats * 1000)], ['relays', 'wss://nos.lol']],
  }, from.sk));
  let n = 0;
  const id = () => (++n).toString(16).padStart(64, '0');
  const rows = [];
  const payMeta = {};
  const add = (type, sats, ago, fields) => {
    const settled = now - ago;
    const hash = id();
    const row = { type, payment_hash: hash, invoice: 'lnbc' + hash.slice(-40), amount: sats * 1000, fees_paid: 0, created_at: settled - 5, settled_at: settled, preimage: id(), ...fields };
    rows.push(row);
    return row;
  };
  const MIN = 60; const HOUR = 3600;
  add('incoming', 500, 6 * MIN, { description: '' });
  add('incoming', 1000, 41 * MIN, { description: zapRequest(langston, scott, 1000, 'Lovely manuscript') });
  const toZelda = add('outgoing', 210, 2 * HOUR, { description: '' });
  payMeta[toZelda.invoice] = { zapPubkey: zelda.pubkey };
  add('incoming', 21, 3 * HOUR, { description: '' });
  const toDorothy = add('outgoing', 5000, 8 * HOUR, { description: '' });
  payMeta[toDorothy.invoice] = { zapPubkey: dorothy.pubkey };
  add('incoming', 12206, 19 * HOUR, { description: 'Invoice — manuscript' });
  const toLangston = add('outgoing', 2100, 26 * HOUR, { description: '' });
  payMeta[toLangston.invoice] = { zapPubkey: langston.pubkey };
  return { rows, payMeta };
}

module.exports = { personasFor, historyFor, avatarSvg, AVATAR_HOST, EXPECTED_NPUB };
