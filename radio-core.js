/* Public internet radio core: playlist parsing (.pls / .m3u), Radio Browser search,
 * URL safety/canonicalization, and saved-station deduplication. No DOM or account state. */
(function (root) {
  'use strict';

  const RADIO_BROWSER_HOSTS = [
    'https://de1.api.radio-browser.info',
    'https://fi1.api.radio-browser.info',
  ];
  const STORAGE_KEY = 'sidecar_radio_stations';
  const MAX_SAVED_STATIONS = 200;
  // Recently played stations stay in this browser only: never synced or backed up.
  const RECENT_STORAGE_KEY = 'sidecar_radio_recent';
  const MAX_RECENT_STATIONS = 8;
  const MAX_NOW_PLAYING = 200;
  const MAX_PLAYLIST_BYTES = 262144;
  const TRACKING_PARAMS = new Set([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
    'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref', 'cb', 'cachebust', '_', 't', 'r',
  ]);

  function fallbackPrivateHost(host) {
    const h = String(host || '').toLowerCase().replace(/^\[(.*)\]$/, '$1');
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (v4) {
      const a = +v4[1], b = +v4[2];
      if ([a, b, +v4[3], +v4[4]].some(n => n > 255)) return true;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224) return true;
      return false;
    }
    if (h.includes(':')) {
      if (h === '::1' || h === '::') return true;
      if (h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:')) return true;
    }
    return false;
  }

  function isBlockedHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!h || h.endsWith('.onion')) return true;
    const checker = root.SidecarPrivateHost && typeof root.SidecarPrivateHost.isPrivateHostname === 'function'
      ? root.SidecarPrivateHost.isPrivateHostname
      : fallbackPrivateHost;
    return checker(h);
  }

  function safeRadioUrl(raw, { allowHttp = false } = {}) {
    const text = String(raw || '').trim();
    if (!text) return null;
    try {
      const u = new URL(text);
      if (u.username || u.password) return null;
      if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return null;
      if (isBlockedHost(u.hostname)) return null;
      return u.href;
    } catch (_) {
      return null;
    }
  }

  // A body read up to a limit and no further: a missing or false content-length cannot make
  // Sidecar download an endless stream into memory. null when it is larger than max.
  async function readLimitedText(res, max) {
    const declared = Number(res?.headers?.get?.('content-length') || 0);
    if (declared > max) return null;
    const reader = res?.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
    if (!reader) {
      const text = typeof res?.text === 'function' ? await res.text() : '';
      return text.length > max ? null : text;
    }
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { try { await reader.cancel(); } catch (_) {} return null; }
      chunks.push(value);
    }
    const all = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(all);
  }

  function upgradeHttps(raw) {
    const valid = safeRadioUrl(raw, { allowHttp: true });
    if (!valid) return null;
    try {
      const u = new URL(valid);
      if (u.protocol === 'http:') {
        u.protocol = 'https:';
        if (u.port === '80') u.port = '';
      }
      return u.href;
    } catch (_) {
      return null;
    }
  }

  function httpsCandidates(raw) {
    const valid = safeRadioUrl(raw, { allowHttp: true });
    if (!valid) return [];
    const upgraded = upgradeHttps(valid);
    if (!upgraded || upgraded === valid) return [valid];
    return [upgraded, valid];
  }

  function canonicalUrl(raw) {
    const valid = safeRadioUrl(raw, { allowHttp: true });
    if (!valid) return '';
    try {
      const u = new URL(valid);
      const host = u.hostname.toLowerCase();
      const port = u.port && !((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443'))
        ? ':' + u.port
        : '';
      let pathname = u.pathname.replace(/\/{2,}/g, '/');
      if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
      const kept = [];
      for (const [k, v] of u.searchParams.entries()) {
        if (!TRACKING_PARAMS.has(k.toLowerCase())) kept.push([k, v]);
      }
      kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
      const qs = kept.length ? '?' + kept.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') : '';
      return `${host}${port}${pathname === '/' ? '' : pathname}${qs}`;
    } catch (_) {
      return '';
    }
  }

  function isPlaylistUrl(raw) {
    const valid = safeRadioUrl(raw, { allowHttp: true });
    if (!valid) return false;
    try {
      const p = new URL(valid).pathname.toLowerCase();
      return p.endsWith('.pls') || p.endsWith('.m3u');
    } catch (_) {
      return false;
    }
  }

  function isHlsUrl(raw) {
    const valid = safeRadioUrl(raw, { allowHttp: true });
    if (!valid) return false;
    try {
      const p = new URL(valid).pathname.toLowerCase();
      return p.endsWith('.m3u8');
    } catch (_) {
      return false;
    }
  }

  function fallbackStationName(raw) {
    try {
      const u = new URL(raw);
      const segs = u.pathname.split('/').filter(Boolean);
      const tail = segs.length ? decodeURIComponent(segs[segs.length - 1]).replace(/\.(pls|m3u8?|mp3|aacp?|ogg|opus)$/i, '') : '';
      return tail && tail.length > 2 ? `${u.hostname} (${tail})`.slice(0, 120) : u.hostname.slice(0, 120);
    } catch (_) {
      return 'Radio station';
    }
  }

  function parsePls(text) {
    const lines = String(text || '').split(/\r?\n/);
    const files = new Map();
    const titles = new Map();
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      const val = line.slice(eq + 1).trim();
      const fileMatch = /^file(\d+)$/.exec(key);
      if (fileMatch) { files.set(Number(fileMatch[1]), val); continue; }
      const titleMatch = /^title(\d+)$/.exec(key);
      if (titleMatch) { titles.set(Number(titleMatch[1]), val); continue; }
    }
    const indices = [...files.keys()].sort((a, b) => a - b);
    const streams = [];
    const seen = new Set();
    let stationTitle = '';
    for (const idx of indices) {
      const rawUrl = files.get(idx);
      const valid = safeRadioUrl(rawUrl, { allowHttp: true });
      if (!valid) continue;
      const title = String(titles.get(idx) || '').trim().slice(0, 160);
      if (!stationTitle && title) stationTitle = title;
      for (const candidate of httpsCandidates(valid)) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        streams.push({ url: candidate, title });
      }
    }
    return { title: stationTitle, streams };
  }

  function parseM3u(text) {
    const body = String(text || '');
    const lines = body.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.some(l => /^#EXT-X-(?:VERSION|TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE)\b/i.test(l))) {
      return { isHls: true, title: '', streams: [] };
    }
    const streams = [];
    const seen = new Set();
    let pendingTitle = '';
    let stationTitle = '';
    for (const line of lines) {
      if (line.startsWith('#EXTINF:')) {
        const comma = line.indexOf(',');
        pendingTitle = comma >= 0 ? line.slice(comma + 1).trim().slice(0, 160) : '';
        continue;
      }
      if (line.startsWith('#')) continue;
      const valid = safeRadioUrl(line, { allowHttp: true });
      if (!valid) { pendingTitle = ''; continue; }
      if (!stationTitle && pendingTitle) stationTitle = pendingTitle;
      for (const candidate of httpsCandidates(valid)) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        streams.push({ url: candidate, title: pendingTitle });
      }
      pendingTitle = '';
    }
    return { isHls: false, title: stationTitle, streams };
  }

  function cleanTags(raw) {
    const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const t = String(item || '').trim().replace(/\s+/g, ' ').slice(0, 32);
      const key = t.toLowerCase();
      if (!t || seen.has(key)) continue;
      seen.add(key);
      out.push(t);
      if (out.length >= 4) break;
    }
    return out;
  }

  const MULTI_PART_TLDS = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
    'com.au', 'net.au', 'org.au', 'co.nz', 'org.nz',
    'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'com.cn', 'com.tw', 'com.hk', 'com.sg',
    'com.br', 'org.br', 'com.mx', 'com.ar', 'com.co', 'com.pe',
    'com.tr', 'co.za', 'co.in', 'co.il', 'com.ua', 'com.pl', 'com.es', 'com.fr',
    'co.id', 'com.my', 'com.ph', 'com.vn',
  ]);

  function registrableDomain(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
    if (!h) return '';
    if (h.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return h;
    const parts = h.split('.').filter(Boolean);
    if (parts.length <= 2) return parts.join('.');
    const tail2 = parts.slice(-2).join('.');
    if (MULTI_PART_TLDS.has(tail2) && parts.length >= 3) {
      return parts.slice(-3).join('.');
    }
    return tail2;
  }

  // STATION LOGOS: THE ICON RADIO BROWSER LISTS, from wherever it is hosted: a station's
  // own site, a broadcaster's or site builder's CDN, or a directory such as TuneIn. A wrong
  // one is a wrong entry (WFMU's pointed at another station's TuneIn ID), and it is fixed
  // in Radio Browser, where the fix shows here at once; refusing whole hosts hid the right
  // logos with the wrong ones and hid the fixes too. What is still refused: anything not
  // HTTPS, private and local hosts, and avatar generators, which draw initials rather than
  // a logo. An image under 16px is treated as missing where it loads (streams.js).
  // The second argument is unused, kept so older callers still work.
  const AVATAR_GENERATOR_HOSTS = new Set(['ui-avatars.com']);

  // Known wrong logos, corrected by hand in radio-logo-fixes.js until Radio Browser has the
  // fix. Keyed by station UUID or by canonical stream URL; read when first needed, so the
  // page's script order does not matter.
  let logoFixes = null;
  function logoFixFor(id, urls) {
    if (!logoFixes) {
      logoFixes = new Map();
      let list = root.SidecarRadioLogoFixes;
      if (!list && typeof require === 'function') { try { list = require('./radio-logo-fixes.js'); } catch (_) {} }
      for (const fix of (Array.isArray(list) ? list : [])) {
        const logo = safeRadioUrl(fix && fix.logo, { allowHttp: false });
        const station = String((fix && fix.station) || '').trim();
        if (!logo || !station) continue;
        logoFixes.set(/^https?:\/\//i.test(station) ? (canonicalUrl(station) || station) : station.toLowerCase(), logo);
      }
    }
    if (!logoFixes.size) return null;
    if (id && logoFixes.has(String(id).toLowerCase())) return logoFixes.get(String(id).toLowerCase());
    for (const url of urls) {
      const canon = url && canonicalUrl(url);
      if (canon && logoFixes.has(canon)) return logoFixes.get(canon);
    }
    return null;
  }
  function trustedStationImage(imageUrl, _refUrls) {
    const valid = safeRadioUrl(imageUrl, { allowHttp: false });
    if (!valid) return null;
    try {
      const host = new URL(valid).hostname;
      if (isBlockedHost(host)) return null;
      if (AVATAR_GENERATOR_HOSTS.has(registrableDomain(host))) return null;
    } catch (_) { return null; }
    return valid;
  }

  function stationMonogram(name, fallbackUrl = '') {
    const raw = String(name || '').trim();
    const cleaned = raw
      .replace(/^(?:the|radio|fm|am)\s+/i, '')
      .replace(/["""'`()\[\]{}]/g, ' ')
      .trim();
    const tokens = cleaned
      .split(/[\s\-–—|/·•,:;]+/)
      .map(tok => tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter(Boolean);
    const first = tokens[0] || '';
    const firstChars = [...first];
    // Preserve recognizable radio call signs / short station brands (e.g. WFMU, KEXP, SWR3, BBC, NPR, DLF).
    if (firstChars.length >= 2 && firstChars.length <= 4) {
      const hasDigit = /\d/.test(first);
      const isAllUpper = first === first.toUpperCase() && first !== first.toLowerCase();
      if (isAllUpper || hasDigit) return first.toUpperCase();
    }
    const letterTokens = tokens.filter(tok => /\p{L}/u.test(tok));
    if (letterTokens.length >= 2) {
      return ([...letterTokens[0]][0] + [...letterTokens[1]][0]).toUpperCase();
    }
    if (firstChars.length >= 2) {
      return firstChars.slice(0, 2).join('').toUpperCase();
    }
    if (firstChars.length === 1) return firstChars[0].toUpperCase();
    if (fallbackUrl) {
      try {
        const host = registrableDomain(new URL(fallbackUrl).hostname).split('.')[0] || '';
        const hostChars = [...host.replace(/[^a-z0-9]/gi, '')];
        if (hostChars.length >= 2) return hostChars.slice(0, 2).join('').toUpperCase();
      } catch (_) {}
    }
    return '';
  }

  function buildStationRecord(fields) {
    const candidates = [];
    const seen = new Set();
    const rawList = Array.isArray(fields.candidates) && fields.candidates.length
      ? fields.candidates
      : [fields.url];
    for (const item of rawList) {
      const valid = safeRadioUrl(item, { allowHttp: true });
      if (!valid || seen.has(valid)) continue;
      seen.add(valid);
      candidates.push(valid);
    }
    if (!candidates.length) return null;
    const primary = candidates[0];
    const canon = canonicalUrl(primary);
    if (!canon) return null;
    const sourceUrl = safeRadioUrl(fields.sourceUrl, { allowHttp: true }) || primary;
    const homepage = safeRadioUrl(fields.homepage, { allowHttp: false }) || null;
    const name = String(fields.name || '').trim().replace(/\s+/g, ' ').slice(0, 160) || fallbackStationName(sourceUrl);
    return {
      key: `radio:${canon}`,
      id: String(fields.id || canon).slice(0, 200),
      source: fields.source === 'custom' ? 'custom' : 'directory',
      name,
      url: primary,
      candidates: candidates.slice(0, 12),
      sourceUrl,
      hls: Boolean(fields.hls || isHlsUrl(primary)),
      image: logoFixFor(fields.id, [sourceUrl, primary, ...candidates]) || trustedStationImage(fields.image),
      homepage,
      tags: cleanTags(fields.tags),
      country: String(fields.country || '').trim().toUpperCase().slice(0, 4),
      codec: String(fields.codec || '').trim().toUpperCase().slice(0, 12),
      bitrate: Number.isFinite(Number(fields.bitrate)) && Number(fields.bitrate) > 0 ? Math.round(Number(fields.bitrate)) : 0,
      savedAt: Number.isFinite(Number(fields.savedAt)) && Number(fields.savedAt) > 0 ? Math.round(Number(fields.savedAt)) : 0,
    };
  }

  function normalizeSavedStation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return buildStationRecord({ ...raw, source: 'custom' });
  }

  function normalizeRadioBrowserStation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const primary = safeRadioUrl(raw.url_resolved, { allowHttp: false })
      || safeRadioUrl(raw.url, { allowHttp: false })
      || upgradeHttps(raw.url_resolved || raw.url);
    if (!primary) return null;
    const extras = [];
    const rawAlt = safeRadioUrl(raw.url, { allowHttp: false });
    if (rawAlt && rawAlt !== primary && !isPlaylistUrl(rawAlt)) extras.push(rawAlt);
    return buildStationRecord({
      id: raw.stationuuid || '',
      source: 'directory',
      name: raw.name || '',
      url: primary,
      candidates: [primary, ...extras],
      sourceUrl: safeRadioUrl(raw.url, { allowHttp: true }) || primary,
      hls: raw.hls === 1 || raw.hls === true || isHlsUrl(primary),
      image: raw.favicon || null,
      homepage: raw.homepage || null,
      tags: raw.tags || '',
      country: raw.countrycode || '',
      codec: raw.codec || '',
      bitrate: raw.bitrate || 0,
    });
  }

  function stationKeys(station) {
    const keys = new Set();
    if (!station) return keys;
    const add = u => { const c = canonicalUrl(u); if (c) keys.add(c); };
    add(station.url);
    add(station.sourceUrl);
    if (Array.isArray(station.candidates)) {
      for (const c of station.candidates) add(c);
    }
    return keys;
  }

  function stationsOverlap(a, b) {
    const ka = stationKeys(a);
    if (!ka.size) return false;
    for (const k of stationKeys(b)) {
      if (ka.has(k)) return true;
    }
    return false;
  }

  function findMatchingStation(target, list) {
    if (!target || !Array.isArray(list)) return null;
    for (const item of list) {
      if (stationsOverlap(target, item)) return item;
    }
    return null;
  }

  function matchesQuery(station, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    const hay = [
      station.name,
      station.url,
      station.sourceUrl,
      station.country,
      station.codec,
      ...(station.tags || []),
    ].join(' ').toLowerCase();
    return hay.includes(q);
  }

  function dedupeStations(savedStations, searchResults, query = '') {
    const saved = [];
    const seenKeys = new Set();
    for (const raw of (Array.isArray(savedStations) ? savedStations : [])) {
      const st = normalizeSavedStation(raw);
      if (!st) continue;
      const ks = stationKeys(st);
      if ([...ks].some(k => seenKeys.has(k))) continue;
      for (const k of ks) seenKeys.add(k);
      if (matchesQuery(st, query)) saved.push(st);
    }
    const results = [];
    for (const st of (Array.isArray(searchResults) ? searchResults : [])) {
      if (!st || !st.url) continue;
      const ks = stationKeys(st);
      if (!ks.size || [...ks].some(k => seenKeys.has(k))) continue;
      for (const k of ks) seenKeys.add(k);
      results.push(st);
    }
    return { saved, results };
  }

  function upsertStation(savedList, station, { preferName = false, now = Date.now() } = {}) {
    const clean = normalizeSavedStation({ ...station, savedAt: station?.savedAt || now });
    if (!clean) return Array.isArray(savedList) ? savedList.slice() : [];
    const next = [];
    let merged = clean;
    for (const item of (Array.isArray(savedList) ? savedList : [])) {
      const existing = normalizeSavedStation(item);
      if (!existing) continue;
      if (stationsOverlap(existing, clean)) {
        const mergedCandidates = [...new Set([...clean.candidates, ...existing.candidates])].slice(0, 12);
        merged = normalizeSavedStation({
          ...existing,
          ...clean,
          name: preferName ? clean.name : (clean.name || existing.name),
          image: clean.image || existing.image,
          homepage: clean.homepage || existing.homepage,
          tags: clean.tags.length ? clean.tags : existing.tags,
          country: clean.country || existing.country,
          codec: clean.codec || existing.codec,
          bitrate: clean.bitrate || existing.bitrate,
          candidates: mergedCandidates,
          savedAt: now,
        });
      } else {
        next.push(existing);
      }
    }
    return [merged, ...next].slice(0, MAX_SAVED_STATIONS);
  }

  // RECENTLY PLAYED: the station moves to the front, stamped with when it played, and the
  // list keeps the last few. The same merge as a favorite, so a station heard through two
  // stream URLs is one entry.
  function pushRecentStation(list, station, { now = Date.now() } = {}) {
    if (!station) return Array.isArray(list) ? list.slice(0, MAX_RECENT_STATIONS) : [];
    return upsertStation(list, { ...station, savedAt: now }, { now }).slice(0, MAX_RECENT_STATIONS);
  }

  // ---- What's playing now --------------------------------------------------------------
  // Station-supplied text, shown as text only. Some servers send the raw ICY form
  // (StreamTitle='Artist - Title';), and some send a bare dash or the station's own name
  // when nothing is known; neither says anything, so both read as no title.
  function cleanNowPlaying(raw, stationName = '') {
    let text = String(raw == null ? '' : raw);
    const icy = text.match(/StreamTitle='([^']*)'/i);
    if (icy) text = icy[1];
    text = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text || /^[-–—\s|:.]+$/.test(text)) return '';
    if (/^(unknown|n\/a|null|undefined|-\s*-)$/i.test(text)) return '';
    if (stationName && text.toLowerCase() === String(stationName).trim().toLowerCase()) return '';
    return [...text].slice(0, MAX_NOW_PLAYING).join('');
  }

  function joinArtistTitle(artist, title) {
    const a = String(artist || '').trim();
    const t = String(title || '').trim();
    if (!a) return t;
    if (!t) return a;
    if (t.toLowerCase().includes(a.toLowerCase())) return t;
    return `${a} – ${t}`;
  }

  function decodeId3Text(bytes, encoding) {
    if (!bytes || !bytes.length) return '';
    try {
      if (encoding === 1 || encoding === 2) {
        let view = bytes;
        let label = encoding === 2 ? 'utf-16be' : 'utf-16le';
        if (view.length >= 2 && view[0] === 0xfe && view[1] === 0xff) { label = 'utf-16be'; view = view.subarray(2); }
        else if (view.length >= 2 && view[0] === 0xff && view[1] === 0xfe) { label = 'utf-16le'; view = view.subarray(2); }
        return new TextDecoder(label).decode(view).replace(/\u0000+$/g, '');
      }
      return new TextDecoder(encoding === 3 ? 'utf-8' : 'latin1').decode(bytes).replace(/\u0000+$/g, '');
    } catch (_) {
      return '';
    }
  }

  function splitId3Terminated(bytes, encoding) {
    const wide = encoding === 1 || encoding === 2;
    for (let i = 0; i + (wide ? 1 : 0) < bytes.length; i += wide ? 2 : 1) {
      if (bytes[i] === 0 && (!wide || bytes[i + 1] === 0)) {
        return [bytes.subarray(0, i), bytes.subarray(i + (wide ? 2 : 1))];
      }
    }
    return [bytes, new Uint8Array(0)];
  }

  // A minimal ID3v2.3/2.4 reader for the timed metadata HLS radio carries: the title,
  // artist and free-text frames, nothing else. Malformed input returns what was read
  // before the fault, never throws.
  function parseId3(input) {
    const out = { title: '', artist: '', text: '' };
    let bytes;
    try { bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []); } catch (_) { return out; }
    if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return out;
    const version = bytes[3];
    if (version !== 3 && version !== 4) return out;
    const synchsafe = (o) => ((bytes[o] & 0x7f) << 21) | ((bytes[o + 1] & 0x7f) << 14) | ((bytes[o + 2] & 0x7f) << 7) | (bytes[o + 3] & 0x7f);
    const tagSize = synchsafe(6);
    const end = Math.min(bytes.length, 10 + tagSize);
    let pos = 10;
    if (bytes[5] & 0x40) { // extended header
      const extSize = version === 4 ? synchsafe(10) : ((bytes[10] << 24) | (bytes[11] << 16) | (bytes[12] << 8) | bytes[13]) + 4;
      pos += Math.max(0, extSize);
    }
    while (pos + 10 <= end) {
      const id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const size = version === 4 ? synchsafe(pos + 4) : ((bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7]) >>> 0;
      const start = pos + 10;
      if (size <= 0 || start + size > end) break;
      const body = bytes.subarray(start, start + size);
      const enc = body[0];
      if (id === 'TIT2') out.title = decodeId3Text(body.subarray(1), enc).trim();
      else if (id === 'TPE1') out.artist = decodeId3Text(body.subarray(1), enc).trim();
      else if (id === 'TXXX') {
        const [desc, value] = splitId3Terminated(body.subarray(1), enc);
        const key = decodeId3Text(desc, enc).trim().toLowerCase();
        const val = decodeId3Text(value, enc).trim();
        if (/streamtitle|title|now ?playing|song/.test(key) && val && !out.text) out.text = val;
      }
      pos = start + size;
    }
    return out;
  }

  function nowPlayingFromId3(input, stationName = '') {
    const tags = parseId3(input);
    const joined = joinArtistTitle(tags.artist, tags.title);
    return cleanNowPlaying(joined || tags.text, stationName);
  }

  // Icecast's status page sits at the root of the server that sends the stream: the same
  // host the listener already connects to, so asking it what is playing tells no one new.
  // HTTPS only, since that is what Sidecar may fetch across origins.
  function icecastStatusUrl(streamUrl) {
    try {
      const u = new URL(streamUrl);
      if (u.protocol !== 'https:' || isBlockedHost(u.hostname)) return '';
      return `${u.origin}/status-json.xsl`;
    } catch (_) {
      return '';
    }
  }

  function parseIcecastStatus(json, streamUrl, stationName = '') {
    const stats = json && typeof json === 'object' ? json.icestats : null;
    if (!stats || typeof stats !== 'object') return '';
    const sources = Array.isArray(stats.source) ? stats.source : (stats.source && typeof stats.source === 'object' ? [stats.source] : []);
    if (!sources.length) return '';
    let path = '';
    try { path = new URL(streamUrl).pathname.replace(/\/+$/, ''); } catch (_) {}
    const pathOf = (src) => { try { return new URL(String(src.listenurl || ''), 'https://x.invalid').pathname.replace(/\/+$/, ''); } catch (_) { return ''; } };
    const match = (path && sources.find((src) => src && pathOf(src) === path)) || (sources.length === 1 ? sources[0] : null);
    if (!match) return '';
    const text = joinArtistTitle(match.artist, match.title) || match.yp_currently_playing || '';
    return cleanNowPlaying(text, stationName || match.server_name || '');
  }

  function removeStation(savedList, target) {
    const targetKey = typeof target === 'string' ? target : target?.key;
    return (Array.isArray(savedList) ? savedList : [])
      .map(normalizeSavedStation)
      .filter(st => {
        if (!st) return false;
        if (targetKey && st.key === targetKey) return false;
        if (typeof target === 'object' && target && stationsOverlap(st, target)) return false;
        return true;
      });
  }

  function mergeStations(local, remote) {
    const merged = [];
    const combine = (raw) => {
      const st = normalizeSavedStation(raw);
      if (!st) return;
      const idx = merged.findIndex(item => stationsOverlap(item, st));
      if (idx === -1) {
        merged.push(st);
        return;
      }
      const existing = merged[idx];
      const candidates = [...new Set([...existing.candidates, ...st.candidates])].slice(0, 12);
      const preferIncoming = (st.savedAt || 0) > (existing.savedAt || 0);
      merged[idx] = normalizeSavedStation({
        ...(preferIncoming ? existing : st),
        ...(preferIncoming ? st : existing),
        name: (preferIncoming ? st.name : existing.name) || existing.name || st.name,
        image: (preferIncoming ? st.image : existing.image) || existing.image || st.image,
        homepage: (preferIncoming ? st.homepage : existing.homepage) || existing.homepage || st.homepage,
        tags: (preferIncoming ? st.tags : existing.tags).length ? (preferIncoming ? st.tags : existing.tags) : (preferIncoming ? existing.tags : st.tags),
        country: (preferIncoming ? st.country : existing.country) || existing.country || st.country,
        codec: (preferIncoming ? st.codec : existing.codec) || existing.codec || st.codec,
        bitrate: (preferIncoming ? st.bitrate : existing.bitrate) || existing.bitrate || st.bitrate,
        candidates,
        savedAt: Math.max(existing.savedAt || 0, st.savedAt || 0),
      });
    };
    for (const item of (Array.isArray(local) ? local : [])) combine(item);
    for (const item of (Array.isArray(remote) ? remote : [])) combine(item);
    return merged
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
      .slice(0, MAX_SAVED_STATIONS);
  }

  async function resolveStationInput(rawUrl, { name = '', fetchImpl = globalThis.fetch, signal, fileText = null, fileName = '' } = {}) {
    const customName = String(name || '').trim().slice(0, 160);
    if (typeof fileText === 'string' && fileText.trim()) {
      const trimmed = fileText.trim();
      const parsed = /^\[playlist\]/i.test(trimmed) || /\.pls$/i.test(fileName)
        ? parsePls(trimmed)
        : parseM3u(trimmed);
      if (!parsed.streams || !parsed.streams.length) return { error: 'empty-playlist' };
      const station = buildStationRecord({
        source: 'custom',
        name: customName || parsed.title || String(fileName || '').replace(/\.(pls|m3u8?)$/i, '') || fallbackStationName(parsed.streams[0].url),
        url: parsed.streams[0].url,
        candidates: parsed.streams.map(s => s.url),
        sourceUrl: parsed.streams[0].url,
        hls: isHlsUrl(parsed.streams[0].url),
      });
      return station ? { station } : { error: 'invalid-url' };
    }

    const raw = String(rawUrl || '').trim();
    const valid = safeRadioUrl(raw, { allowHttp: true });
    if (!valid) return { error: 'invalid-url' };

    if (isPlaylistUrl(valid)) {
      const fetchUrl = upgradeHttps(valid);
      if (!fetchUrl || typeof fetchImpl !== 'function') return { error: 'playlist-fetch-failed' };
      let body = '';
      try {
        const res = await fetchImpl(fetchUrl, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
        if (!res || !res.ok) return { error: 'playlist-fetch-failed' };
        // A playlist that redirected to a private or local address is refused, like one
        // given there directly.
        if (res.redirected && res.url && !safeRadioUrl(res.url)) return { error: 'playlist-fetch-failed' };
        body = await readLimitedText(res, MAX_PLAYLIST_BYTES);
        if (body == null) return { error: 'playlist-fetch-failed' }; // larger than any real playlist
      } catch (_) {
        return { error: 'playlist-fetch-failed' };
      }
      if (!body || body.length > MAX_PLAYLIST_BYTES) return { error: 'empty-playlist' };
      const isPls = /\.pls(?:[?#]|$)/i.test(valid) || /^\s*\[playlist\]/i.test(body);
      const parsed = isPls ? parsePls(body) : parseM3u(body);
      if (parsed.isHls) {
        const cands = httpsCandidates(valid);
        const station = buildStationRecord({
          source: 'custom',
          name: customName || fallbackStationName(valid),
          url: cands[0],
          candidates: cands,
          sourceUrl: valid,
          hls: true,
        });
        return station ? { station } : { error: 'invalid-url' };
      }
      if (!parsed.streams.length) return { error: 'empty-playlist' };
      const station = buildStationRecord({
        source: 'custom',
        name: customName || parsed.title || fallbackStationName(valid),
        url: parsed.streams[0].url,
        candidates: parsed.streams.map(s => s.url),
        sourceUrl: valid,
        hls: isHlsUrl(parsed.streams[0].url),
      });
      return station ? { station } : { error: 'invalid-url' };
    }

    const cands = httpsCandidates(valid);
    const station = buildStationRecord({
      source: 'custom',
      name: customName || fallbackStationName(valid),
      url: cands[0],
      candidates: cands,
      sourceUrl: valid,
      hls: isHlsUrl(valid),
    });
    return station ? { station } : { error: 'invalid-url' };
  }

  async function fetchRadioBrowserPath(pathAndQuery, { fetchImpl = globalThis.fetch, signal, hosts = RADIO_BROWSER_HOSTS } = {}) {
    if (typeof fetchImpl !== 'function') return [];
    let lastErr = null;
    for (const host of hosts) {
      if (signal?.aborted) return [];
      try {
        const res = await fetchImpl(`${host}${pathAndQuery}`, {
          signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          headers: { Accept: 'application/json' },
        });
        if (!res || !res.ok) continue;
        const json = await res.json();
        if (Array.isArray(json)) return json;
      } catch (err) {
        if (signal?.aborted) return [];
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;
    return [];
  }

  // A tag is matched whole (tagExact), so "rock" is not also "rockabilly"; a country is
  // its ISO 3166-1 code. Free text searches names first and adds tag matches when names
  // alone come up short, but only while no genre is chosen, since that would widen it.
  async function searchRadioStations(query, { fetchImpl = globalThis.fetch, signal, limit = 25, hosts = RADIO_BROWSER_HOSTS, tag = '', country = '' } = {}) {
    const q = String(query || '').trim();
    const max = Math.max(1, Math.min(50, Number(limit) || 25));
    const tagName = cleanFilterTag(tag);
    const cc = /^[A-Za-z]{2}$/.test(String(country || '').trim()) ? String(country).trim().toUpperCase() : '';
    let filters = '';
    if (tagName) filters += `&tag=${encodeURIComponent(tagName)}&tagExact=true`;
    if (cc) filters += `&countrycode=${cc}`;
    const baseParams = `hidebroken=true&is_https=true&order=clickcount&reverse=true&limit=${max}${filters}`;
    let rows = [];
    if (!q) {
      rows = await fetchRadioBrowserPath(`/json/stations/search?${baseParams}`, { fetchImpl, signal, hosts });
    } else {
      const enc = encodeURIComponent(q);
      rows = await fetchRadioBrowserPath(`/json/stations/search?name=${enc}&${baseParams}`, { fetchImpl, signal, hosts });
      if (!tagName && !signal?.aborted && rows.length < 10) {
        try {
          const byTag = await fetchRadioBrowserPath(`/json/stations/search?tag=${enc}&${baseParams}`, { fetchImpl, signal, hosts });
          rows = [...rows, ...byTag];
        } catch (_) {}
      }
    }
    const normalized = [];
    const seen = new Set();
    for (const raw of rows) {
      const st = normalizeRadioBrowserStation(raw);
      if (!st) continue;
      const ks = stationKeys(st);
      if ([...ks].some(k => seen.has(k))) continue;
      for (const k of ks) seen.add(k);
      normalized.push(st);
      if (normalized.length >= max) break;
    }
    return normalized;
  }

  function cleanFilterTag(raw) {
    const tag = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return /^[\p{L}\p{N}][\p{L}\p{N} &'+./-]{0,30}$/u.test(tag) ? tag : '';
  }

  // GENRES ARE OURS, NOT RADIO BROWSER'S. Its tags are free text typed by whoever added
  // each station, so its most-used list is half places ("usa", "united states", "brazil"),
  // filler ("music", "radio", "estación") and duplicates. The picker offers this list
  // instead: real genres, each shown only when Radio Browser has stations under it, with
  // spelling variants folded together. A genre searches the one spelling most stations use,
  // since a search takes a single tag.
  const RADIO_GENRES = Object.freeze([
    ['pop', ['pop']],
    ['rock', ['rock']],
    ['news', ['news']],
    ['talk', ['talk', 'talk radio']],
    ['classical', ['classical']],
    ['jazz', ['jazz']],
    ['dance', ['dance']],
    ['electronic', ['electronic', 'electronica', 'edm']],
    ['house', ['house']],
    ['techno', ['techno']],
    ['hiphop', ['hip hop', 'hiphop', 'hip-hop']],
    ['rnb', ['rnb', 'r&b']],
    ['soul', ['soul']],
    ['funk', ['funk']],
    ['blues', ['blues']],
    ['country', ['country']],
    ['folk', ['folk']],
    ['reggae', ['reggae']],
    ['latin', ['latin', 'latino', 'latin music']],
    ['metal', ['metal', 'heavy metal']],
    ['alternative', ['alternative', 'alternative rock']],
    ['indie', ['indie']],
    ['punk', ['punk']],
    ['oldies', ['oldies']],
    ['60s', ['60s', '1960s']],
    ['70s', ['70s', '1970s']],
    ['80s', ['80s', '1980s']],
    ['90s', ['90s', '1990s']],
    ['ambient', ['ambient']],
    ['chillout', ['chillout', 'chill out', 'chill']],
    ['lounge', ['lounge']],
    ['easy', ['easy listening']],
    ['world', ['world music', 'world']],
    ['christian', ['christian', 'christian music']],
    ['gospel', ['gospel']],
    ['sports', ['sports', 'sport']],
    ['comedy', ['comedy']],
    ['kids', ['children', 'kids']],
  ].map(([genre, tags]) => Object.freeze({ genre, tags: Object.freeze(tags) })));

  async function fetchRadioTags({ fetchImpl = globalThis.fetch, signal, hosts = RADIO_BROWSER_HOSTS, minStations = 30 } = {}) {
    const rows = await fetchRadioBrowserPath('/json/tags?order=stationcount&reverse=true&hidebroken=true&limit=600', { fetchImpl, signal, hosts });
    const counts = new Map();
    for (const row of rows) {
      const name = cleanFilterTag(row?.name);
      const count = Number(row?.stationcount) || 0;
      if (name && count > (counts.get(name) || 0)) counts.set(name, count);
    }
    const out = [];
    for (const { genre, tags } of RADIO_GENRES) {
      let best = '', bestCount = 0;
      for (const tag of tags) {
        const count = counts.get(tag) || 0;
        if (count > bestCount) { best = tag; bestCount = count; }
      }
      if (best && bestCount >= minStations) out.push({ value: best, genre, count: bestCount });
    }
    return out.sort((a, b) => b.count - a.count);
  }

  function radioGenreOf(tag) {
    const clean = cleanFilterTag(tag);
    return RADIO_GENRES.find(g => g.tags.includes(clean))?.genre || '';
  }

  async function fetchRadioCountries({ fetchImpl = globalThis.fetch, signal, hosts = RADIO_BROWSER_HOSTS, limit = 80 } = {}) {
    const rows = await fetchRadioBrowserPath('/json/countries?order=stationcount&reverse=true&hidebroken=true', { fetchImpl, signal, hosts });
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const code = String(row?.iso_3166_1 || '').trim().toUpperCase();
      const count = Number(row?.stationcount) || 0;
      if (!/^[A-Z]{2}$/.test(code) || count < 20 || seen.has(code)) continue;
      seen.add(code);
      out.push({ code, name: String(row?.name || code).trim().slice(0, 80), count });
      if (out.length >= limit) break;
    }
    return out;
  }

  function formatStationMeta(station) {
    if (!station) return '';
    const parts = [];
    if (station.codec && station.bitrate) parts.push(`${station.codec} ${station.bitrate}k`);
    else if (station.codec) parts.push(station.codec);
    else if (station.bitrate) parts.push(`${station.bitrate}k`);
    if (station.country) parts.push(station.country);
    if (station.tags?.length) parts.push(station.tags.slice(0, 2).join(', '));
    return parts.join(' · ');
  }

  const api = {
    readLimitedText,
    RADIO_BROWSER_HOSTS,
    STORAGE_KEY,
    MAX_SAVED_STATIONS,
    RECENT_STORAGE_KEY,
    MAX_RECENT_STATIONS,
    isBlockedHost,
    safeRadioUrl,
    upgradeHttps,
    httpsCandidates,
    canonicalUrl,
    isPlaylistUrl,
    isHlsUrl,
    fallbackStationName,
    registrableDomain,
    trustedStationImage,
    AVATAR_GENERATOR_HOSTS,
    stationMonogram,
    parsePls,
    parseM3u,
    normalizeSavedStation,
    normalizeRadioBrowserStation,
    stationKeys,
    stationsOverlap,
    findMatchingStation,
    dedupeStations,
    upsertStation,
    removeStation,
    mergeStations,
    resolveStationInput,
    searchRadioStations,
    fetchRadioTags,
    RADIO_GENRES,
    radioGenreOf,
    fetchRadioCountries,
    cleanFilterTag,
    formatStationMeta,
    pushRecentStation,
    cleanNowPlaying,
    parseId3,
    nowPlayingFromId3,
    icecastStatusUrl,
    parseIcecastStatus,
  };

  root.SidecarRadio = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
