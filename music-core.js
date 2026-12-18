/* Pure Nostr music (kind 36787 tracks, kind 34139 releases) parsing & catalog logic.
   No DOM, account, signing, or wallet state belongs here. */
(function (root) {
  'use strict';

  const WAVLAKE_RELAY = 'wss://relay.wavlake.com';
  const WAVLAKE_SEARCH_RELAY = 'wss://search.wavlake.com';
  const MUSIC_RELAYS = [
    WAVLAKE_RELAY,
    'wss://relay.damus.io',
    'wss://relay.primal.net',
    'wss://relay.ditto.pub',
  ];
  const WAVLAKE_GENRES = [
    'rock',
    'electronic',
    'hip-hop/rap',
    'pop',
    'punk',
    'country',
    'singer/songwriter',
    'alternative',
    'dance/edm',
    'indie rock',
    'lofi',
    'jazz',
    'r&b/soul',
    'instrumental',
    'classical',
    'blues',
    'reggae',
    'metal',
    'soundtrack',
    'spoken word',
  ];
  const WAVLAKE_SEED_GENRES = [
    'punk',
    'electronic',
    'pop',
    'singer/songwriter',
    'hip-hop/rap',
    'country',
    'rock',
  ];
  const GENRE_LABELS = {
    'hip-hop/rap': 'Hip-Hop / Rap',
    'dance/edm': 'Dance / EDM',
    'r&b/soul': 'R&B / Soul',
    'contemporary r&b': 'Contemporary R&B',
    lofi: 'Lo-Fi',
    'singer/songwriter': 'Singer / Songwriter',
    'prog-rock/art rock': 'Prog-Rock / Art Rock',
    'idm/experimental': 'IDM / Experimental',
  };

  function normalizeGenre(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizeGenres(input) {
    const out = new Set();
    if (!input) return out;
    if (typeof input === 'string') {
      const g = normalizeGenre(input);
      if (g) out.add(g);
      return out;
    }
    if (typeof input[Symbol.iterator] === 'function') {
      for (const value of input) {
        const g = normalizeGenre(value);
        if (g) out.add(g);
      }
    }
    return out;
  }

  function formatGenreLabel(value) {
    const key = normalizeGenre(value);
    if (!key) return '';
    if (GENRE_LABELS[key]) return GENRE_LABELS[key];
    return key
      .split('/')
      .map((part) => part.trim().replace(/(^|[\s–-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase()))
      .join(' / ');
  }

  function httpsUrl(value) {
    try {
      const u = new URL(value);
      return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
    } catch (_) {
      return null;
    }
  }

  function wssUrl(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!/^wss:\/\/[^\s"'<>\\]{1,200}$/i.test(trimmed)) return null;
    try {
      const u = new URL(trimmed);
      return u.protocol === 'wss:' && !u.username && !u.password ? u.href.replace(/\/$/, '') : null;
    } catch (_) {
      return null;
    }
  }

  // A d-tag may itself contain colons; split on the first two colons only.
  function parseCoordinate(value) {
    const match = /^(\d+):([a-f0-9]{64}):([\s\S]+)$/.exec(String(value || ''));
    if (!match) return null;
    const kind = Number(match[1]);
    if (!Number.isSafeInteger(kind) || kind <= 0) return null;
    return { kind, pubkey: match[2], identifier: match[3] };
  }

  function isMusicAddress(value) {
    const coord = parseCoordinate(value);
    return !!coord && (coord.kind === 36787 || coord.kind === 34139);
  }

  function musicAddress(item) {
    const coord = parseCoordinate(item?.key);
    if (!coord || (coord.kind !== 36787 && coord.kind !== 34139)) return null;
    const relays = [...new Set((Array.isArray(item?.relays) ? item.relays : []).map(wssUrl).filter(Boolean))].slice(0, 3);
    return { kind: coord.kind, pubkey: coord.pubkey, identifier: coord.identifier, relays };
  }

  function decodeMusicNaddr(bech32, decode) {
    if (!/^naddr1[0-9a-z]+$/i.test(bech32 || '')) return null;
    let data;
    try {
      const result = decode(bech32);
      if (!result || result.type !== 'naddr') return { error: 'invalid' };
      data = result.data;
    } catch (_) {
      return { error: 'invalid' };
    }
    if (data.kind !== 36787 && data.kind !== 34139) return null;
    if (!/^[a-f0-9]{64}$/.test(data.pubkey) || typeof data.identifier !== 'string' || !data.identifier) {
      return { error: 'invalid' };
    }
    const relays = [...new Set((Array.isArray(data.relays) ? data.relays : []).map(wssUrl).filter(Boolean))].slice(0, 6);
    return { naddr: { kind: data.kind, pubkey: data.pubkey, identifier: data.identifier, relays } };
  }

  // Accepts a kind 36787 / 34139 naddr (with or without nostr:) or a wavlake.com link
  // carrying an naddr path segment. Returns null for non-music input so stream parsing continues.
  function parseMusicAddress(text, decode) {
    const value = String(text || '').trim().replace(/^nostr:/i, '');
    if (!value || typeof decode !== 'function') return null;
    if (/^naddr1[0-9a-z]+$/i.test(value)) return decodeMusicNaddr(value, decode);
    const url = httpsUrl(value);
    if (!url) return null;
    try {
      const u = new URL(url);
      if (u.hostname !== 'wavlake.com' && u.hostname !== 'www.wavlake.com') return null;
      const segment = u.pathname.split('/').filter(Boolean).find((part) => /^naddr1[0-9a-z]+$/i.test(part));
      if (!segment) return null;
      const decoded = decodeMusicNaddr(segment, decode);
      if (!decoded || decoded.error) return { error: 'invalid' };
      if (!decoded.naddr.relays.includes(WAVLAKE_RELAY)) {
        decoded.naddr.relays = [WAVLAKE_RELAY, ...decoded.naddr.relays].slice(0, 6);
      }
      return decoded;
    } catch (_) {
      return null;
    }
  }

  function positiveInt(value, max = 86400) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const str = String(value).trim();
    if (!/^\d+$/.test(str)) return null;
    const n = Number(str);
    return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null;
  }

  function isWavlakeHost(url) {
    if (!url) return false;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return host === 'wavlake.com' || host.endsWith('.wavlake.com');
    } catch (_) {
      return false;
    }
  }

  function extractExternalUrl(tags) {
    for (const tag of tags) {
      if (!Array.isArray(tag)) continue;
      if (tag[0] === 'r' && typeof tag[1] === 'string') {
        const u = httpsUrl(tag[1]);
        if (u && isWavlakeHost(u)) return u;
      }
      if (tag[0] === 'alt' && typeof tag[1] === 'string') {
        const m = tag[1].match(/https:\/\/[^\s<>]+/i);
        if (m) {
          const u = httpsUrl(m[0].replace(/[.,;!?)]+$/, ''));
          if (u) return u;
        }
      }
    }
    return null;
  }

  function collectRelays(tags, wavlakeHosted) {
    const out = [];
    if (wavlakeHosted) out.push(WAVLAKE_RELAY);
    for (const tag of tags) {
      if (!Array.isArray(tag)) continue;
      if (tag[0] === 'relays') {
        for (const v of tag.slice(1)) { const u = wssUrl(v); if (u) out.push(u); }
      } else if (tag[0] === 'a' && tag[2]) {
        const u = wssUrl(tag[2]);
        if (u) out.push(u);
      }
    }
    return [...new Set(out)].slice(0, 6);
  }

  function parseTrack(event, now = Date.now() / 1000) {
    if (!event || event.kind !== 36787 || !Array.isArray(event.tags) || !/^[a-f0-9]{64}$/.test(event.pubkey || '')
      || !Number.isFinite(event.created_at) || event.created_at < 0 || event.created_at > now + 60) {
      return null;
    }
    const tag = (key) => event.tags.find((t) => Array.isArray(t) && t[0] === key)?.[1];
    const d = tag('d');
    if (typeof d !== 'string' || !d) return null;

    const url = httpsUrl(tag('url'));
    const audio = httpsUrl(tag('audio'));
    const playableUrl = url || audio;
    const rawMode = String(tag('access_mode') || '').trim().toLowerCase();
    const accessMode = rawMode === 'paywall' ? 'paywall' : rawMode === 'honor' ? 'honor' : 'free';
    const isPreview = accessMode === 'paywall';
    const duration = positiveInt(tag('duration'), 86400);
    const previewDuration = positiveInt(tag('preview_duration'), 600) || (isPreview ? 40 : null);
    const priceTag = event.tags.find((t) => Array.isArray(t) && t[0] === 'price' && typeof t[1] === 'string');
    const price = priceTag ? {
      amount: String(priceTag[1]).slice(0, 24),
      currency: String(priceTag[2] || '').slice(0, 12),
      unit: String(priceTag[3] || '').slice(0, 24),
    } : null;

    let releaseAddress = null;
    for (const t of event.tags) {
      if (!Array.isArray(t) || t[0] !== 'a') continue;
      const coord = parseCoordinate(t[1]);
      if (coord && coord.kind === 34139) { releaseAddress = t[1]; break; }
    }

    const externalUrl = extractExternalUrl(event.tags);
    const clientTag = String(tag('client') || '').trim().toLowerCase();
    const wavlakeHosted = clientTag === 'wavlake' || isWavlakeHost(url) || isWavlakeHost(audio) || isWavlakeHost(externalUrl);
    const categories = [...new Set(
      event.tags
        .filter((t) => Array.isArray(t) && t[0] === 't' && typeof t[1] === 'string')
        .map((t) => t[1].trim().slice(0, 80))
        .filter((v) => v && v.toLowerCase() !== 'music')
    )].slice(0, 12);

    return {
      kind: 36787,
      status: 'music',
      key: `36787:${event.pubkey}:${d}`,
      id: event.id,
      updated: event.created_at,
      host: event.pubkey,
      title: String(tag('title') || 'Untitled track').trim().slice(0, 240) || 'Untitled track',
      artist: String(tag('artist') || '').trim().slice(0, 160),
      album: String(tag('album') || '').trim().slice(0, 160),
      url: playableUrl,
      audio,
      image: httpsUrl(tag('image')),
      duration,
      previewDuration,
      accessMode,
      isPreview,
      price,
      releaseAddress,
      externalUrl,
      wavlakeHosted,
      lyrics: String(event.content || '').slice(0, 12000),
      summary: String(event.content || '').slice(0, 12000),
      categories,
      relays: collectRelays(event.tags, wavlakeHosted),
    };
  }

  function parseRelease(event, now = Date.now() / 1000) {
    if (!event || event.kind !== 34139 || !Array.isArray(event.tags) || !/^[a-f0-9]{64}$/.test(event.pubkey || '')
      || !Number.isFinite(event.created_at) || event.created_at < 0 || event.created_at > now + 60) {
      return null;
    }
    const tag = (key) => event.tags.find((t) => Array.isArray(t) && t[0] === key)?.[1];
    const d = tag('d');
    if (typeof d !== 'string' || !d) return null;

    const trackKeys = [];
    const seen = new Set();
    let hasWavlakeHint = false;
    for (const t of event.tags) {
      if (!Array.isArray(t) || t[0] !== 'a') continue;
      const coord = parseCoordinate(t[1]);
      if (coord && coord.kind === 36787 && !seen.has(t[1])) {
        seen.add(t[1]);
        trackKeys.push(t[1]);
        if (t[2] && wssUrl(t[2]) === WAVLAKE_RELAY) hasWavlakeHint = true;
      }
    }

    const categories = [...new Set(
      event.tags
        .filter((t) => Array.isArray(t) && t[0] === 't' && typeof t[1] === 'string')
        .map((t) => t[1].trim().slice(0, 80))
        .filter(Boolean)
    )].slice(0, 12);
    const isAlbum = categories.some((c) => c.toLowerCase() === 'album');
    const externalUrl = extractExternalUrl(event.tags);
    const clientTag = String(tag('client') || '').trim().toLowerCase();
    const wavlakeHosted = clientTag === 'wavlake' || hasWavlakeHint || isWavlakeHost(externalUrl);

    return {
      kind: 34139,
      status: 'release',
      key: `34139:${event.pubkey}:${d}`,
      id: event.id,
      updated: event.created_at,
      host: event.pubkey,
      title: String(tag('title') || 'Untitled release').trim().slice(0, 240) || 'Untitled release',
      artist: String(tag('artist') || '').trim().slice(0, 160),
      image: httpsUrl(tag('image')),
      isAlbum,
      trackKeys,
      summary: String(event.content || '').slice(0, 12000),
      externalUrl,
      wavlakeHosted,
      categories: categories.filter((c) => c.toLowerCase() !== 'album' && c.toLowerCase() !== 'music'),
      relays: collectRelays(event.tags, wavlakeHosted),
    };
  }

  class MusicDirectory {
    constructor(trackLimit = 600, releaseLimit = 200) {
      this.tracks = new Map();
      this.releases = new Map();
      this.trackLimit = trackLimit;
      this.releaseLimit = releaseLimit;
    }

    accept(event, now = Date.now() / 1000) {
      if (!event) return false;
      if (event.kind === 36787) {
        const item = parseTrack(event, now);
        if (!item) return false;
        const old = this.tracks.get(item.key);
        if (old && (old.updated > item.updated || (old.updated === item.updated && old.id <= item.id))) return false;
        this.tracks.set(item.key, item);
        if (this.tracks.size > this.trackLimit) {
          const oldest = [...this.tracks].sort((a, b) => a[1].updated - b[1].updated)[0][0];
          this.tracks.delete(oldest);
        }
        return true;
      }
      if (event.kind === 34139) {
        const item = parseRelease(event, now);
        if (!item) return false;
        const old = this.releases.get(item.key);
        if (old && (old.updated > item.updated || (old.updated === item.updated && old.id <= item.id))) return false;
        this.releases.set(item.key, item);
        if (this.releases.size > this.releaseLimit) {
          const oldest = [...this.releases].sort((a, b) => a[1].updated - b[1].updated)[0][0];
          this.releases.delete(oldest);
        }
        return true;
      }
      return false;
    }

    recent({ freeOnly = false, authors = null, genre = '', genres = null, minDuration = 0 } = {}) {
      const wantedGenres = normalizeGenres(genres);
      const single = normalizeGenre(genre);
      if (single) wantedGenres.add(single);
      const minSec = Number.isFinite(minDuration) && minDuration > 0 ? minDuration : 0;
      return [...this.tracks.values()]
        .filter((item) => !!item.url
          && (!freeOnly || !item.isPreview)
          && (!authors || authors.has(item.host))
          && (!wantedGenres.size || item.categories.some((c) => wantedGenres.has(normalizeGenre(c))))
          && (!minSec || (typeof item.duration === 'number' && item.duration >= minSec)))
        .sort((a, b) => b.updated - a.updated || a.key.localeCompare(b.key));
    }

    listTracks(opts) {
      return this.recent(opts);
    }

    genres({ freeOnly = false, authors = null, minDuration = 0 } = {}) {
      const counts = new Map();
      for (const item of this.recent({ freeOnly, authors, minDuration })) {
        const seen = new Set();
        for (const cat of item.categories) {
          const key = normalizeGenre(cat);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
      return [...counts.entries()]
        .map(([value, count]) => ({ value, label: formatGenreLabel(value), count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    }

    releaseList({ authors = null, genre = '', genres = null } = {}) {
      const wantedGenres = normalizeGenres(genres);
      const single = normalizeGenre(genre);
      if (single) wantedGenres.add(single);
      return [...this.releases.values()]
        .filter((item) => item.trackKeys.length > 0
          && (!authors || authors.has(item.host))
          && (!wantedGenres.size
            || item.categories.some((c) => wantedGenres.has(normalizeGenre(c)))
            || item.trackKeys.some((k) => this.tracks.get(k)?.categories?.some((c) => wantedGenres.has(normalizeGenre(c))))))
        .sort((a, b) => b.updated - a.updated || a.key.localeCompare(b.key));
    }

    listReleases(opts) {
      return this.releaseList(opts);
    }

    releaseTracks(releaseOrKey, { freeOnly = false, minDuration = 0 } = {}) {
      const release = typeof releaseOrKey === 'string'
        ? (this.releases.get(releaseOrKey) || null)
        : (this.releases.get(releaseOrKey?.key) || releaseOrKey || null);
      if (!release || !Array.isArray(release.trackKeys)) return { release: null, tracks: [], missing: [] };
      const minSec = Number.isFinite(minDuration) && minDuration > 0 ? minDuration : 0;
      const tracks = [];
      const missing = [];
      for (const key of release.trackKeys) {
        const track = this.tracks.get(key);
        if (!track) missing.push(key);
        else if (track.url
          && (!freeOnly || !track.isPreview)
          && (!minSec || (typeof track.duration === 'number' && track.duration >= minSec))) {
          tracks.push(track);
        }
      }
      return { release, tracks, missing };
    }
  }

  function shuffleTracks(tracks, { excludeKeys = null, rng = Math.random } = {}) {
    const eligible = (Array.isArray(tracks) ? tracks : []).filter((t) => t && t.url && !t.isPreview);
    if (!eligible.length) return [];
    const seen = excludeKeys instanceof Set ? excludeKeys : null;
    const fresh = seen ? eligible.filter((t) => !seen.has(t.key)) : eligible;
    const pool = (fresh.length ? fresh : eligible).slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }
    // Spread out consecutive tracks from the same artist/host when alternatives exist.
    for (let i = 1; i < pool.length; i++) {
      const prevArtist = (pool[i - 1].artist || pool[i - 1].host || '').toLowerCase();
      const curArtist = (pool[i].artist || pool[i].host || '').toLowerCase();
      if (!prevArtist || curArtist !== prevArtist) continue;
      const swap = pool.findIndex((t, idx) => idx > i && (t.artist || t.host || '').toLowerCase() !== prevArtist);
      if (swap !== -1) {
        const tmp = pool[i];
        pool[i] = pool[swap];
        pool[swap] = tmp;
      }
    }
    return pool;
  }

  function formatDuration(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
  }

  function timestampTag(event) {
    if (!event) return null;
    if (Array.isArray(event.tags)) {
      const direct = event.tags.find((t) => Array.isArray(t) && t[0] === 'timestamp')?.[1];
      const parsed = positiveInt(direct, 86400);
      if (parsed !== null) return parsed;
      if (event.kind === 9735) {
        const desc = event.tags.find((t) => Array.isArray(t) && t[0] === 'description')?.[1];
        if (typeof desc === 'string') {
          try {
            const req = JSON.parse(desc);
            const nested = Array.isArray(req?.tags) && req.tags.find((t) => Array.isArray(t) && t[0] === 'timestamp')?.[1];
            return positiveInt(nested, 86400);
          } catch (_) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function wavlakeTrackUrl(item, encodeNaddr) {
    if (!item) return null;
    if (item.externalUrl && httpsUrl(item.externalUrl)) return item.externalUrl;
    if (!item.wavlakeHosted || typeof encodeNaddr !== 'function') return null;
    const addr = musicAddress(item);
    if (!addr) return null;
    try {
      const encoded = encodeNaddr(addr);
      return addr.kind === 34139
        ? `https://wavlake.com/album/${encoded}`
        : `https://wavlake.com/track/${encoded}`;
    } catch (_) {
      return null;
    }
  }

  const FAVORITES_STORAGE_KEY = 'sidecar_music_favorites';
  const MAX_FAVORITE_TRACKS = 500;

  function normalizeFavoriteTrack(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.isPreview || String(raw.accessMode || '').trim().toLowerCase() === 'paywall') return null;
    const coord = parseCoordinate(raw.key);
    if (!coord || coord.kind !== 36787) return null;
    const url = httpsUrl(raw.url || raw.audio);
    if (!url) return null;
    const externalUrl = httpsUrl(raw.externalUrl);
    const relays = [...new Set((Array.isArray(raw.relays) ? raw.relays : []).map(wssUrl).filter(Boolean))].slice(0, 6);
    const wavlakeHosted = Boolean(
      raw.wavlakeHosted
      || isWavlakeHost(url)
      || isWavlakeHost(externalUrl)
      || relays.includes(WAVLAKE_RELAY)
    );
    if (wavlakeHosted && !relays.includes(WAVLAKE_RELAY)) {
      relays.unshift(WAVLAKE_RELAY);
      if (relays.length > 6) relays.length = 6;
    }
    const releaseCoord = parseCoordinate(raw.releaseAddress);
    const releaseAddress = releaseCoord && releaseCoord.kind === 34139 ? raw.releaseAddress : null;
    const categories = [...new Set(
      (Array.isArray(raw.categories) ? raw.categories : [])
        .filter((c) => typeof c === 'string')
        .map((c) => c.trim().slice(0, 80))
        .filter((c) => c && c.toLowerCase() !== 'music')
    )].slice(0, 12);
    const id = /^[a-f0-9]{64}$/.test(raw.id || '') ? raw.id : null;
    const updated = Number.isSafeInteger(raw.updated) && raw.updated >= 0 ? raw.updated : 0;
    const savedAt = Number.isFinite(Number(raw.savedAt)) && Number(raw.savedAt) > 0 ? Math.round(Number(raw.savedAt)) : 0;
    return {
      kind: 36787,
      status: 'music',
      key: raw.key,
      id,
      updated,
      host: /^[a-f0-9]{64}$/.test(raw.host || '') ? raw.host : coord.pubkey,
      title: String(raw.title || 'Untitled track').trim().slice(0, 240) || 'Untitled track',
      artist: String(raw.artist || '').trim().slice(0, 160),
      album: String(raw.album || '').trim().slice(0, 160),
      url,
      audio: url,
      image: httpsUrl(raw.image),
      duration: positiveInt(raw.duration, 86400),
      previewDuration: null,
      accessMode: String(raw.accessMode || '').trim().toLowerCase() === 'honor' ? 'honor' : 'free',
      isPreview: false,
      price: null,
      releaseAddress,
      externalUrl,
      wavlakeHosted,
      lyrics: '',
      summary: '',
      categories,
      relays,
      savedAt,
    };
  }

  function upsertFavoriteTrack(list, track, { now = Date.now() } = {}) {
    const clean = normalizeFavoriteTrack({ ...track, savedAt: track?.savedAt || now });
    const existing = (Array.isArray(list) ? list : []).map(normalizeFavoriteTrack).filter(Boolean);
    if (!clean) return existing;
    const rest = existing.filter((item) => item.key !== clean.key);
    return [{ ...clean, savedAt: now }, ...rest].slice(0, MAX_FAVORITE_TRACKS);
  }

  function removeFavoriteTrack(list, target) {
    const targetKey = typeof target === 'string' ? target : target?.key;
    const existing = (Array.isArray(list) ? list : []).map(normalizeFavoriteTrack).filter(Boolean);
    if (!targetKey) return existing;
    return existing.filter((item) => item.key !== targetKey);
  }

  function isFavoriteTrack(list, target) {
    const targetKey = typeof target === 'string' ? target : target?.key;
    if (!targetKey || !Array.isArray(list)) return false;
    return list.some((item) => item && item.key === targetKey);
  }

  function filterFavoriteTracks(list, query = '') {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    const seen = new Set();
    for (const raw of (Array.isArray(list) ? list : [])) {
      const tr = normalizeFavoriteTrack(raw);
      if (!tr || seen.has(tr.key)) continue;
      seen.add(tr.key);
      if (!q) { out.push(tr); continue; }
      const hay = [tr.title, tr.artist, tr.album, ...(tr.categories || [])].join(' ').toLowerCase();
      if (hay.includes(q)) out.push(tr);
    }
    return out;
  }

  const FAVORITES_BACKUP_DTAG = 'sidecar:audio-favorites';
  const FAVORITES_BACKUP_MAX_PLAINTEXT = 60000;
  const MAX_BACKUP_STATIONS = 200;

  function mergeFavoriteTracks(local, remote) {
    const byKey = new Map();
    const put = (raw, preferOnTie) => {
      const tr = normalizeFavoriteTrack(raw);
      if (!tr) return;
      const existing = byKey.get(tr.key);
      if (!existing) { byKey.set(tr.key, tr); return; }
      const incomingNewer = (tr.savedAt || 0) > (existing.savedAt || 0);
      const tie = (tr.savedAt || 0) === (existing.savedAt || 0);
      if (incomingNewer || (tie && preferOnTie)) {
        byKey.set(tr.key, {
          ...existing,
          ...tr,
          savedAt: Math.max(existing.savedAt || 0, tr.savedAt || 0),
        });
      }
    };
    for (const item of (Array.isArray(remote) ? remote : [])) put(item, false);
    for (const item of (Array.isArray(local) ? local : [])) put(item, true);
    return [...byKey.values()]
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0) || (b.updated || 0) - (a.updated || 0))
      .slice(0, MAX_FAVORITE_TRACKS);
  }

  function compactFavoriteTrack(tr) {
    const out = { key: tr.key, title: tr.title, url: tr.url };
    if (tr.id) out.id = tr.id;
    if (tr.updated) out.updated = tr.updated;
    if (tr.host) out.host = tr.host;
    if (tr.artist) out.artist = tr.artist;
    if (tr.album) out.album = tr.album;
    if (tr.image) out.image = tr.image;
    if (tr.duration) out.duration = tr.duration;
    if (tr.accessMode && tr.accessMode !== 'free') out.accessMode = tr.accessMode;
    if (tr.releaseAddress) out.releaseAddress = tr.releaseAddress;
    if (tr.externalUrl) out.externalUrl = tr.externalUrl;
    if (tr.wavlakeHosted) out.wavlakeHosted = true;
    if (tr.categories?.length) out.categories = tr.categories;
    if (tr.relays?.length) out.relays = tr.relays;
    if (tr.savedAt) out.savedAt = tr.savedAt;
    return out;
  }

  function compactStation(st) {
    const out = { name: st.name, url: st.url };
    if (st.sourceUrl && st.sourceUrl !== st.url) out.sourceUrl = st.sourceUrl;
    if (Array.isArray(st.candidates) && (st.candidates.length > 1 || (st.candidates.length === 1 && st.candidates[0] !== st.url))) {
      out.candidates = st.candidates;
    }
    if (st.hls) out.hls = true;
    if (st.image) out.image = st.image;
    if (st.homepage) out.homepage = st.homepage;
    if (st.tags?.length) out.tags = st.tags;
    if (st.country) out.country = st.country;
    if (st.codec) out.codec = st.codec;
    if (st.bitrate) out.bitrate = st.bitrate;
    if (st.savedAt) out.savedAt = st.savedAt;
    return out;
  }

  function encodeFavoritesBackup(bundle, { normalizeStation } = {}) {
    const songs = mergeFavoriteTracks(bundle?.songs || [], []);
    const rawStations = Array.isArray(bundle?.stations) ? bundle.stations : [];
    const stations = typeof normalizeStation === 'function'
      ? rawStations.map(normalizeStation).filter(Boolean).slice(0, MAX_BACKUP_STATIONS)
      : [];
    const payload = {
      version: 1,
      songs: songs.map(compactFavoriteTrack),
      stations: stations.map(compactStation),
    };
    const result = JSON.stringify(payload);
    if (songs.length > MAX_FAVORITE_TRACKS || stations.length > MAX_BACKUP_STATIONS || result.length > FAVORITES_BACKUP_MAX_PLAINTEXT) {
      throw new Error('Too many favorites');
    }
    return result;
  }

  function decodeFavoritesBackup(text, { normalizeStation } = {}) {
    if (typeof text !== 'string' || text.length > FAVORITES_BACKUP_MAX_PLAINTEXT) {
      throw new Error('Invalid favorites backup');
    }
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || data.version !== 1 || !Array.isArray(data.songs) || !Array.isArray(data.stations)) {
      throw new Error('Invalid favorites backup');
    }
    if (data.songs.length > MAX_FAVORITE_TRACKS || data.stations.length > MAX_BACKUP_STATIONS) {
      throw new Error('Invalid favorites backup');
    }
    const songs = [];
    for (const item of data.songs) {
      const clean = normalizeFavoriteTrack(item);
      if (!clean) throw new Error('Invalid favorite track');
      songs.push(clean);
    }
    const stations = [];
    if (typeof normalizeStation === 'function') {
      for (const item of data.stations) {
        const clean = normalizeStation(item);
        if (!clean) throw new Error('Invalid favorite station');
        stations.push(clean);
      }
    }
    return {
      songs: mergeFavoriteTracks(songs, []),
      stations,
    };
  }

  // The genre filter you last used, and the sets you recently started the jukebox with.
  // Stored on this device only; every read is cleaned, since storage can hold anything.
  const GENRE_PREFS_STORAGE_KEY = 'sidecar_music_genres';
  const MAX_RECENT_GENRE_SETS = 4;
  const MAX_GENRES_PER_SET = 40;
  const MIN_DURATION_CHOICES = [0, 30, 60, 120];
  function genreSetList(input) {
    const out = [];
    for (const value of (Array.isArray(input) ? input : [])) {
      if (typeof value !== 'string') continue;
      const g = normalizeGenre(value).slice(0, 80);
      if (g && !out.includes(g)) out.push(g);
      if (out.length >= MAX_GENRES_PER_SET) break;
    }
    return out;
  }
  const genreSetKey = (set) => [...set].sort().join('\u0000');
  function recordGenreSet(recent, set) {
    const next = genreSetList(set);
    const prior = Array.isArray(recent) ? recent : [];
    if (next.length < 2) return prior.slice(0, MAX_RECENT_GENRE_SETS);
    const key = genreSetKey(next);
    return [next, ...prior.filter((s) => genreSetKey(s) !== key)].slice(0, MAX_RECENT_GENRE_SETS);
  }
  function normalizeGenrePrefs(raw) {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const minDuration = MIN_DURATION_CHOICES.includes(obj.minDuration) ? obj.minDuration : 60;
    let recent = [];
    for (const set of (Array.isArray(obj.recent) ? obj.recent : []).slice(0, 20).reverse()) recent = recordGenreSet(recent, genreSetList(set));
    return { genres: genreSetList(obj.genres), minDuration, recent };
  }

  const api = {
    WAVLAKE_RELAY,
    WAVLAKE_SEARCH_RELAY,
    MUSIC_RELAYS,
    WAVLAKE_GENRES,
    WAVLAKE_SEED_GENRES,
    FAVORITES_STORAGE_KEY,
    MAX_FAVORITE_TRACKS,
    GENRE_PREFS_STORAGE_KEY,
    MAX_RECENT_GENRE_SETS,
    normalizeGenrePrefs,
    recordGenreSet,
    FAVORITES_BACKUP_DTAG,
    FAVORITES_BACKUP_MAX_PLAINTEXT,
    normalizeGenre,
    normalizeGenres,
    formatGenreLabel,
    httpsUrl,
    wssUrl,
    parseCoordinate,
    isMusicAddress,
    musicAddress,
    parseMusicAddress,
    parseTrack,
    parseRelease,
    MusicDirectory,
    shuffleTracks,
    formatDuration,
    timestampTag,
    wavlakeTrackUrl,
    normalizeFavoriteTrack,
    upsertFavoriteTrack,
    removeFavoriteTrack,
    isFavoriteTrack,
    filterFavoriteTracks,
    mergeFavoriteTracks,
    encodeFavoritesBackup,
    decodeFavoritesBackup,
  };

  root.SidecarMusic = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
