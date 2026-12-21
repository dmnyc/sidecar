/* Podcast core: a tolerant XML reader, RSS and Podcasting 2.0 feed parsing, OPML import and
 * export, URL safety, the subscription list, the small episode cache and saved places. No DOM
 * or account state, so the tests run it directly (docs/podcasts/README.md).
 *
 * WHY NOT DOMParser. The plan named it, but it is a strict XML parser: one stray `&nbsp;`, a bare
 * `&` in a title or an undeclared `podcast:` prefix makes Chromium reject the whole document,
 * and a feed with any of them would show no episodes at all (checked in Chromium 158). Real feeds
 * carry all three. The reader below keeps going instead, and it never expands an entity beyond
 * the five XML ones, numeric references and a short list of HTML names, so a DOCTYPE cannot
 * inflate a feed. It also runs in Node, which is how the tests reach it. */
(function (root) {
  'use strict';

  const SHOWS_KEY = 'sidecar_podcast_shows';
  const EPISODE_CACHE_KEY = 'sidecar_podcast_episodes';
  const POSITIONS_KEY = 'sidecar_podcast_positions';
  const RATE_KEY = 'sidecar_podcast_rate';
  const MAX_SHOWS = 200;
  const MAX_FEED_BYTES = 16 * 1024 * 1024;
  const MAX_OPML_BYTES = 2 * 1024 * 1024;
  // Items read from one feed, and the newest kept. Feeds list newest first almost always, and a
  // show with more episodes than this is one whose oldest nobody is scrolling to here.
  const MAX_ITEMS_SCANNED = 5000;
  const MAX_EPISODES = 1000;
  // The episode cache keeps each show's newest few, trimmed, so the tab opens on something and a
  // full list waits for the feed. At the cap, 200 shows x 12 episodes is about 2 MB of the 10 MB
  // storage.local shares with everything else Sidecar keeps.
  const CACHE_PER_SHOW = 12;
  const CACHE_DESCRIPTION = 400;
  const MAX_DESCRIPTION = 8000;
  const MAX_POSITIONS = 1000;
  const FETCH_TIMEOUT_MS = 20000;
  const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
  const MAX_DURATION = 7 * 86400;

  // ---------------------------------------------------------------------------------------
  // Text

  const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  // HTML names that turn up in feeds that were never meant to be XML. Exact case only, as in HTML.
  const HTML_ENTITIES = {
    nbsp: '\u00a0', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019',
    sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e', laquo: '\u00ab', raquo: '\u00bb',
    lsaquo: '\u2039', rsaquo: '\u203a', bull: '\u2022', middot: '\u00b7', copy: '\u00a9', reg: '\u00ae',
    trade: '\u2122', deg: '\u00b0', times: '\u00d7', divide: '\u00f7', euro: '\u20ac', pound: '\u00a3',
    yen: '\u00a5', cent: '\u00a2', sect: '\u00a7', para: '\u00b6', iexcl: '\u00a1', iquest: '\u00bf',
    shy: '\u00ad', zwj: '\u200d', zwnj: '\u200c', thinsp: '\u2009', ensp: '\u2002', emsp: '\u2003',
    aacute: '\u00e1', agrave: '\u00e0', acirc: '\u00e2', atilde: '\u00e3', auml: '\u00e4', aring: '\u00e5',
    aelig: '\u00e6', ccedil: '\u00e7', eacute: '\u00e9', egrave: '\u00e8', ecirc: '\u00ea', euml: '\u00eb',
    iacute: '\u00ed', igrave: '\u00ec', icirc: '\u00ee', iuml: '\u00ef', ntilde: '\u00f1', oacute: '\u00f3',
    ograve: '\u00f2', ocirc: '\u00f4', otilde: '\u00f5', ouml: '\u00f6', oslash: '\u00f8', uacute: '\u00fa',
    ugrave: '\u00f9', ucirc: '\u00fb', uuml: '\u00fc', yacute: '\u00fd', yuml: '\u00ff', szlig: '\u00df',
    Aacute: '\u00c1', Agrave: '\u00c0', Acirc: '\u00c2', Auml: '\u00c4', Aring: '\u00c5', Ccedil: '\u00c7',
    Eacute: '\u00c9', Egrave: '\u00c8', Ecirc: '\u00ca', Iacute: '\u00cd', Ntilde: '\u00d1', Oacute: '\u00d3',
    Ouml: '\u00d6', Oslash: '\u00d8', Uacute: '\u00da', Uuml: '\u00dc',
  };

  function decodeEntities(value, { html = true } = {}) {
    const s = String(value == null ? '' : value);
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, code) => {
      if (code[0] === '#') {
        const point = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
      }
      if (Object.prototype.hasOwnProperty.call(XML_ENTITIES, code)) return XML_ENTITIES[code];
      if (html && Object.prototype.hasOwnProperty.call(HTML_ENTITIES, code)) return HTML_ENTITIES[code];
      return whole;
    });
  }

  // Controls and the explicit direction overrides go: a feed's title is shown with dir="auto",
  // and an override inside it could reorder what surrounds it.
  const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

  function cut(text, max) {
    if (!(max > 0) || text.length <= max) return text;
    let end = max - 1;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1; // never split a surrogate pair
    return text.slice(0, end).trimEnd() + '\u2026';
  }

  // One line of text: a title, a name.
  function cleanLine(value, max = 300) {
    return cut(String(value == null ? '' : value).replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim(), max);
  }

  function cleanMultiline(value, max = MAX_DESCRIPTION) {
    const s = String(value == null ? '' : value)
      .replace(/\r\n?/g, '\n')
      .replace(CONTROL_RE, '')
      .split('\n')
      .map(line => line.replace(/[ \t\u00a0]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return cut(s, max);
  }

  // A description is HTML more often than not. It is shown as text, never as markup, so this is
  // about reading well, not safety: paragraphs and line breaks keep their shape, tags go.
  function htmlToText(html, max = MAX_DESCRIPTION) {
    let s = String(html == null ? '' : html);
    if (s.length > max * 8) s = s.slice(0, max * 8);
    s = s.replace(/<(script|style|iframe|object|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n\u2022 ')
      .replace(/<\/(p|div|h[1-6]|ul|ol|blockquote|tr|section|article|header|footer|pre)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, '');
    return cleanMultiline(decodeEntities(s), max);
  }

  // ---------------------------------------------------------------------------------------
  // XML

  // Prefixes a feed may use without declaring them. Declared ones win.
  const KNOWN_PREFIXES = {
    podcast: 'https://podcastindex.org/namespace/1.0',
    itunes: 'http://www.itunes.com/dtds/podcast-1.0.dtd',
    content: 'http://purl.org/rss/1.0/modules/content/',
    atom: 'http://www.w3.org/2005/Atom',
    media: 'http://search.yahoo.com/mrss/',
    googleplay: 'http://www.google.com/schemas/play-podcasts/1.0',
    dc: 'http://purl.org/dc/elements/1.1/',
  };

  function nsKind(uri) {
    const u = String(uri || '').toLowerCase();
    if (!u) return '';
    if (u.includes('podcastindex.org/namespace') || u.includes('podcast-namespace')) return 'podcast';
    if (u.includes('itunes.com/dtds/podcast')) return 'itunes';
    if (u.startsWith('http://purl.org/rss/1.0/modules/content')) return 'content';
    if (u.includes('w3.org/2005/atom')) return 'atom';
    if (u.includes('search.yahoo.com/mrss')) return 'media';
    if (u.includes('google.com/schemas/play-podcasts')) return 'googleplay';
    if (u.startsWith('http://purl.org/dc/elements/1.1')) return 'dc';
    return 'other';
  }

  // Tags that are always empty, closed even when the feed forgot the slash: an <enclosure ...>
  // left open would otherwise swallow the rest of its episode.
  const EMPTY_TAGS = new Set(['|enclosure', 'itunes|image', 'atom|link', 'media|thumbnail',
    'podcast|valueRecipient', 'podcast|source', 'podcast|remoteItem', 'podcast|chapters', 'podcast|transcript',
    'podcast|image', 'podcast|soundbite', 'podcast|integrity', 'podcast|podping']);
  // Tags that hold text only. One left open is closed by the next tag that starts inside it.
  const TEXT_TAGS = new Set(['|title', '|guid', '|pubDate', '|link', '|author', '|comments', '|language', '|url',
    'itunes|duration', 'itunes|episodeType', 'itunes|title', 'itunes|episode', 'itunes|season', 'itunes|author',
    'itunes|explicit', 'itunes|new-feed-url', 'podcast|guid', 'podcast|season', 'podcast|episode', 'podcast|medium']);
  const NAME_RE = /[A-Za-z_][\w.\-:]*/y;
  const ATTR_NAME_RE = /[^\s=\/>"']+/y;
  const UNQUOTED_RE = /[^\s>]+/y;
  const MAX_DEPTH = 128;

  // A forgiving reader into a small tree: { name, prefix, local, kind, attrs, children, text }.
  // Unclosed elements close with their parent; a stray close tag is ignored; a lone '<' is text.
  function parseXml(src, { maxNodes = 400000 } = {}) {
    const text = String(src == null ? '' : src).replace(/^\ufeff/, '');
    const n = text.length;
    const doc = { name: '#document', prefix: '', local: '#document', kind: '', attrs: {}, children: [], text: '', parent: null, ns: Object.create(null), parts: [], start: 0, end: n, source: text };
    let cur = doc, depth = 0, count = 0, i = 0, truncated = false;
    const addText = s => { if (s) cur.parts.push(s); };
    const finish = (el, end) => { el.text = el.parts.join(''); el.parts = null; el.end = end; };
    const close = (el, end) => {
      while (cur !== doc) {
        const done = cur;
        finish(done, end);
        cur = done.parent; depth--;
        if (done === el) return;
      }
    };
    while (i < n) {
      const lt = text.indexOf('<', i);
      if (lt < 0) { addText(decodeEntities(text.slice(i))); break; }
      if (lt > i) addText(decodeEntities(text.slice(i, lt)));
      if (text.startsWith('<!--', lt)) { const e = text.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
      if (text.startsWith('<![CDATA[', lt)) {
        const e = text.indexOf(']]>', lt + 9);
        addText(text.slice(lt + 9, e < 0 ? n : e));
        i = e < 0 ? n : e + 3;
        continue;
      }
      if (text.startsWith('<?', lt)) { const e = text.indexOf('?>', lt + 2); i = e < 0 ? n : e + 2; continue; }
      if (text.startsWith('<!', lt)) {
        // A DOCTYPE, internal subset and all, is skipped: none of its entities is ever used.
        let j = lt + 2, bracket = 0;
        for (; j < n; j++) {
          const c = text[j];
          if (c === '[') bracket++;
          else if (c === ']') bracket--;
          else if (c === '>' && bracket <= 0) break;
        }
        i = j + 1;
        continue;
      }
      if (text[lt + 1] === '/') {
        const e = text.indexOf('>', lt + 2);
        const name = text.slice(lt + 2, e < 0 ? n : e).trim();
        i = e < 0 ? n : e + 1;
        let match = null;
        for (let el = cur; el !== doc; el = el.parent) if (el.name === name) { match = el; break; }
        if (!match) {
          const lower = name.toLowerCase();
          for (let el = cur; el !== doc; el = el.parent) if (el.name.toLowerCase() === lower) { match = el; break; }
        }
        if (match) close(match, lt);
        continue;
      }
      NAME_RE.lastIndex = lt + 1;
      const nm = NAME_RE.exec(text);
      if (!nm) { addText('<'); i = lt + 1; continue; }
      const name = nm[0];
      let j = lt + 1 + name.length;
      const attrs = {};
      let selfClose = false, ended = false;
      while (j < n) {
        while (j < n && /\s/.test(text[j])) j++;
        const c = text[j];
        if (c === '>') { j++; ended = true; break; }
        if (c === '/' && text[j + 1] === '>') { j += 2; selfClose = true; ended = true; break; }
        if (c === '/' || c === '"' || c === "'") { j++; continue; }
        ATTR_NAME_RE.lastIndex = j;
        const an = ATTR_NAME_RE.exec(text);
        if (!an) { j++; continue; }
        j += an[0].length;
        while (j < n && /\s/.test(text[j])) j++;
        let value = '';
        if (text[j] === '=') {
          j++;
          while (j < n && /\s/.test(text[j])) j++;
          const q = text[j];
          if (q === '"' || q === "'") {
            const e = text.indexOf(q, j + 1);
            value = text.slice(j + 1, e < 0 ? n : e);
            j = e < 0 ? n : e + 1;
          } else {
            UNQUOTED_RE.lastIndex = j;
            const uv = UNQUOTED_RE.exec(text);
            value = uv ? uv[0] : '';
            j += value.length;
          }
        }
        if (!Object.prototype.hasOwnProperty.call(attrs, an[0])) attrs[an[0]] = decodeEntities(value).replace(/[\t\n\r]/g, ' ');
      }
      i = ended ? j : n;
      if (count >= maxNodes) { truncated = true; break; }
      if (cur !== doc && TEXT_TAGS.has((cur.prefix ? cur.kind : '') + '|' + cur.local)) close(cur, lt);
      if (depth >= MAX_DEPTH) continue; // its text joins the parent; its close tag finds nothing
      count++;
      let ns = cur.ns;
      for (const key of Object.keys(attrs)) {
        if (key === 'xmlns' || key.startsWith('xmlns:')) {
          if (ns === cur.ns) ns = Object.create(cur.ns);
          ns[key === 'xmlns' ? '' : key.slice(6)] = attrs[key];
        }
      }
      const colon = name.indexOf(':');
      const prefix = colon > 0 ? name.slice(0, colon) : '';
      const local = colon > 0 ? name.slice(colon + 1) : name;
      let kind;
      if (prefix) kind = nsKind(ns[prefix] || KNOWN_PREFIXES[prefix] || '') || 'other';
      else {
        // Unprefixed is RSS itself, unless a default namespace says Atom or another known one.
        const k = nsKind(ns['']);
        kind = k === 'other' ? '' : k;
      }
      const tag = (prefix ? kind : '') + '|' + local;
      const el = { name, prefix, local, kind, attrs, children: [], text: '', parent: cur, ns, parts: [], start: i, end: i, source: text };
      cur.children.push(el);
      if (selfClose || EMPTY_TAGS.has(tag)) { finish(el, i); continue; }
      cur = el; depth++;
    }
    while (cur !== doc) { finish(cur, n); cur = cur.parent; }
    finish(doc, n);
    doc.truncated = truncated;
    return doc;
  }

  function kids(el, kind, local) {
    if (!el) return [];
    return el.children.filter(c => c.kind === kind && c.local === local);
  }
  function kid(el, kind, local) {
    if (!el) return null;
    for (const c of el.children) if (c.kind === kind && c.local === local) return c;
    return null;
  }
  function attr(el, name) {
    if (!el) return '';
    if (Object.prototype.hasOwnProperty.call(el.attrs, name)) return el.attrs[name];
    const lower = name.toLowerCase();
    for (const key of Object.keys(el.attrs)) if (key.toLowerCase() === lower) return el.attrs[key];
    return '';
  }
  const txt = el => (el ? el.text : '');
  // Notes written as HTML that was never escaped arrive as child elements. Read those from the
  // source between the tags, CDATA markers dropped, and let htmlToText make text of it.
  function richText(el) {
    if (!el) return '';
    if (!el.children.length) return el.text;
    return el.source.slice(el.start, el.end).replace(/<!\[CDATA\[|\]\]>/g, '');
  }

  // ---------------------------------------------------------------------------------------
  // URLs

  function fallbackPrivateHost(h) {
    if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (/^[\d.]+$/.test(h) || h.includes(':')) return true; // an IP literal: refuse what cannot be checked
    return false;
  }
  function privateHostCheck() {
    if (root.SidecarPrivateHost && typeof root.SidecarPrivateHost.isPrivateHostname === 'function') return root.SidecarPrivateHost.isPrivateHostname;
    if (typeof require === 'function') {
      try { return require('./private-host.js').SidecarPrivateHost.isPrivateHostname; } catch (_) {}
    }
    return fallbackPrivateHost;
  }
  function isBlockedHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!h || h.endsWith('.onion')) return true;
    return privateHostCheck()(h);
  }

  // An http or https address on the public internet, with no user name or password in it.
  function publicUrl(raw, { maxLength = 2048 } = {}) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text || text.length > maxLength) return null;
    try {
      const u = new URL(text);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (u.username || u.password) return null;
      if (isBlockedHost(u.hostname)) return null;
      u.hash = '';
      return u;
    } catch (_) {
      return null;
    }
  }
  function toHttps(u) {
    const copy = new URL(u.href);
    if (copy.protocol === 'http:') {
      copy.protocol = 'https:';
      if (copy.port === '80') copy.port = '';
    }
    return copy;
  }

  // A feed is fetched over https only: the extension's host permission is https, and an http
  // feed is asked for at its https address. feed:, pcast:, itpc: and podcast: links, and an
  // address pasted without a scheme, are read as the https address they stand for.
  function safeFeedUrl(raw) {
    let text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    text = text.replace(/^(?:feed|pcast|itpc|podcast):(?=https?:\/\/)/i, '');
    text = text.replace(/^(?:feed|pcast|itpc|podcast):(?:\/\/)?/i, 'https://');
    if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
      if (!/^[^\s/]+\.[^\s/]+/.test(text)) return null;
      text = 'https://' + text.replace(/^\/+/, '');
    }
    const u = publicUrl(text);
    return u ? toHttps(u).href : null;
  }

  // Audio may still be served over http; the player tries the https address first.
  function safeMediaUrl(raw) {
    const u = publicUrl(raw, { maxLength: 4096 });
    return u ? u.href : null;
  }
  function mediaCandidates(raw) {
    const u = publicUrl(raw, { maxLength: 4096 });
    if (!u) return [];
    const https = toHttps(u).href;
    return https === u.href ? [u.href] : [https, u.href];
  }
  function safeImageUrl(raw) {
    const u = publicUrl(raw, { maxLength: 4096 });
    return u ? toHttps(u).href : null;
  }
  // A link opened in a new tab: a show's or an episode's web page.
  function safeLinkUrl(raw) {
    const u = publicUrl(raw, { maxLength: 4096 });
    return u ? u.href : null;
  }

  // A feed's identity regardless of scheme, a trailing slash or the host's case. The query stays:
  // a private feed's token lives there.
  function feedKey(raw) {
    const href = safeFeedUrl(raw);
    if (!href) return '';
    const u = new URL(href);
    let path = u.pathname.replace(/\/{2,}/g, '/');
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    return u.host.toLowerCase() + (path === '/' ? '' : path) + u.search;
  }

  const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function cleanGuid(value) {
    const g = String(value == null ? '' : value).trim().toLowerCase();
    return GUID_RE.test(g) ? g : '';
  }
  // A show is known by its podcast:guid, which survives a move to a new feed address, or else by
  // its feed address.
  function showKeyOf(show) {
    const guid = cleanGuid(show && show.guid);
    if (guid) return 'guid:' + guid;
    const fk = feedKey(show && show.feedUrl);
    return fk ? 'feed:' + fk : '';
  }
  function episodeKey(showKey, guid, url) {
    const id = cleanLine(guid, 900) || cleanLine(url, 900);
    return showKey && id ? showKey + '#' + id : '';
  }

  // ---------------------------------------------------------------------------------------
  // Numbers and dates

  function parseDuration(value) {
    const s = String(value == null ? '' : value).trim();
    let sec = 0;
    if (/^\d+(\.\d+)?$/.test(s)) sec = parseFloat(s);
    else {
      // H:MM:SS or M:SS. Seconds stay under 60, and minutes too when hours lead them.
      const m = /^(?:(\d+):)?(\d+):(\d{1,2})(?:\.\d+)?$/.exec(s);
      if (!m) return 0;
      const h = m[1] ? parseInt(m[1], 10) : 0, min = parseInt(m[2], 10), secs = parseInt(m[3], 10);
      if (secs >= 60 || (m[1] && min >= 60)) return 0;
      sec = h * 3600 + min * 60 + secs;
    }
    return Number.isFinite(sec) && sec > 0 && sec <= MAX_DURATION ? Math.round(sec) : 0;
  }

  // RFC 822 dates, as RSS writes them, and ISO dates, as some feeds do. 0 when unreadable.
  function parseDate(value) {
    const s = cleanLine(value, 100);
    if (!s) return 0;
    let ms = Date.parse(s);
    if (!Number.isFinite(ms)) ms = Date.parse(s.replace(/^[^,]*,\s*/, ''));
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }

  function positiveInt(value, max = 100000) {
    const n = parseInt(String(value == null ? '' : value).trim(), 10);
    return Number.isFinite(n) && n > 0 && n <= max ? n : 0;
  }

  // ---------------------------------------------------------------------------------------
  // Podcasting 2.0 value

  const NODE_RE = /^0[23][0-9a-f]{64}$/i;
  const LNADDRESS_RE = /^([a-z0-9._+-]{1,64})@([a-z0-9.-]{1,253}\.[a-z]{2,63})$/i;

  function parseRecipient(el) {
    const type = cleanLine(attr(el, 'type'), 20).toLowerCase();
    let address = String(attr(el, 'address')).trim();
    if (type === 'node') {
      if (!NODE_RE.test(address)) return null;
      address = address.toLowerCase();
    } else if (type === 'lnaddress') {
      const m = LNADDRESS_RE.exec(address);
      if (!m || isBlockedHost(m[2])) return null;
      address = address.toLowerCase();
    } else {
      return null;
    }
    const split = parseFloat(attr(el, 'split'));
    if (!Number.isFinite(split) || split <= 0) return null;
    const out = { name: cleanLine(attr(el, 'name'), 100), type, address, split, fee: /^(true|yes|1)$/i.test(String(attr(el, 'fee')).trim()) };
    const customKey = String(attr(el, 'customKey')).trim();
    const customValue = cleanLine(attr(el, 'customValue'), 256);
    if (/^\d{1,20}$/.test(customKey) && customValue) { out.customKey = customKey; out.customValue = customValue; }
    return out;
  }

  // suggested is bitcoin per minute, as a decimal string: 0.00000005 is five sats.
  function suggestedMsats(value) {
    const s = String(value == null ? '' : value).trim();
    if (!/^\d{0,8}(\.\d{1,11})?$/.test(s) || !s) return 0;
    const msats = Math.round(parseFloat(s) * 1e11);
    return Number.isFinite(msats) && msats > 0 ? msats : 0;
  }

  function parseTimeSplit(el) {
    const startTime = parseFloat(attr(el, 'startTime'));
    const duration = parseFloat(attr(el, 'duration'));
    if (!Number.isFinite(startTime) || startTime < 0 || !Number.isFinite(duration) || duration <= 0) return null;
    let remoteStartTime = parseFloat(attr(el, 'remoteStartTime'));
    if (!Number.isFinite(remoteStartTime) || remoteStartTime < 0) remoteStartTime = 0;
    let remotePercentage = parseFloat(attr(el, 'remotePercentage'));
    if (!Number.isFinite(remotePercentage)) remotePercentage = 100;
    remotePercentage = Math.min(100, Math.max(0, remotePercentage));
    const remote = kid(el, 'podcast', 'remoteItem');
    const out = { startTime, duration, remoteStartTime, remotePercentage, remoteItem: null, recipients: [] };
    if (remote) {
      const item = {
        feedGuid: cleanGuid(attr(remote, 'feedGuid')),
        itemGuid: cleanLine(attr(remote, 'itemGuid'), 500),
        feedUrl: safeFeedUrl(attr(remote, 'feedUrl')) || '',
        medium: cleanLine(attr(remote, 'medium'), 30).toLowerCase(),
      };
      if (!item.feedGuid && !item.feedUrl) return null;
      out.remoteItem = item;
    } else {
      out.recipients = kids(el, 'podcast', 'valueRecipient').map(parseRecipient).filter(Boolean).slice(0, 50);
      if (!out.recipients.length) return null;
    }
    return out;
  }

  function parseValueBlock(el) {
    const recipients = kids(el, 'podcast', 'valueRecipient').map(parseRecipient).filter(Boolean).slice(0, 50);
    const timeSplits = kids(el, 'podcast', 'valueTimeSplit').map(parseTimeSplit).filter(Boolean).slice(0, 200)
      .sort((a, b) => a.startTime - b.startTime);
    if (!recipients.length) return null;
    return {
      type: cleanLine(attr(el, 'type'), 30).toLowerCase(),
      method: cleanLine(attr(el, 'method'), 30).toLowerCase(),
      suggestedMsats: suggestedMsats(attr(el, 'suggested')),
      recipients,
      timeSplits,
    };
  }

  // A feed may carry several value blocks; the Lightning keysend one is the one Sidecar can pay.
  function parseValue(parent) {
    const blocks = kids(parent, 'podcast', 'value').map(parseValueBlock).filter(Boolean);
    return blocks.find(b => b.type === 'lightning' && b.method === 'keysend') || blocks.find(b => b.type === 'lightning') || null;
  }

  // ---------------------------------------------------------------------------------------
  // Feeds

  function artworkOf(el) {
    const itunes = kid(el, 'itunes', 'image');
    const fromItunes = safeImageUrl(attr(itunes, 'href'));
    if (fromItunes) return fromItunes;
    for (const img of kids(el, 'podcast', 'image')) {
      const purpose = String(attr(img, 'purpose')).toLowerCase();
      if (purpose && !/\bartwork\b/.test(purpose)) continue;
      const url = safeImageUrl(attr(img, 'href'));
      if (url) return url;
    }
    const rssImage = kid(el, '', 'image');
    const fromRss = safeImageUrl(txt(kid(rssImage, '', 'url')));
    if (fromRss) return fromRss;
    return safeImageUrl(attr(kid(el, 'media', 'thumbnail'), 'url')) || '';
  }

  function parseAlternates(item) {
    const out = [];
    for (const alt of kids(item, 'podcast', 'alternateEnclosure').slice(0, 10)) {
      const sources = kids(alt, 'podcast', 'source').map(s => safeMediaUrl(attr(s, 'uri'))).filter(Boolean).slice(0, 5);
      if (!sources.length) continue;
      out.push({
        type: cleanLine(attr(alt, 'type'), 100).toLowerCase(),
        title: cleanLine(attr(alt, 'title'), 60),
        bitrate: Number(attr(alt, 'bitrate')) > 0 ? Number(attr(alt, 'bitrate')) : 0,
        height: positiveInt(attr(alt, 'height'), 10000),
        isDefault: /^true$/i.test(String(attr(alt, 'default')).trim()),
        sources,
      });
    }
    return out;
  }

  function parseItem(item, show) {
    const enc = kid(item, '', 'enclosure');
    const alternates = parseAlternates(item);
    let url = safeMediaUrl(attr(enc, 'url'));
    let type = cleanLine(attr(enc, 'type'), 100).toLowerCase();
    if (!url) {
      // No usable enclosure: a default audio alternate, then any audio one, stands in.
      const alt = alternates.find(a => a.isDefault && a.type.startsWith('audio/')) || alternates.find(a => a.type.startsWith('audio/'));
      if (alt) { url = alt.sources[0]; type = alt.type; }
    }
    if (!url) return null;
    const guid = cleanLine(txt(kid(item, '', 'guid')), 500);
    const title = cleanLine(txt(kid(item, '', 'title')) || txt(kid(item, 'itunes', 'title')), 300);
    const description = htmlToText(richText(kid(item, 'content', 'encoded')) || richText(kid(item, '', 'description')) || richText(kid(item, 'itunes', 'summary')), MAX_DESCRIPTION);
    const chaptersEl = kid(item, 'podcast', 'chapters');
    const chaptersUrl = safeFeedUrl(attr(chaptersEl, 'url'));
    const episodeType = cleanLine(txt(kid(item, 'itunes', 'episodeType')), 20).toLowerCase();
    const ep = {
      key: episodeKey(show.key, guid, url),
      guid,
      title,
      description,
      link: safeLinkUrl(txt(kid(item, '', 'link'))) || '',
      published: parseDate(txt(kid(item, '', 'pubDate')) || txt(kid(item, 'dc', 'date'))),
      duration: parseDuration(txt(kid(item, 'itunes', 'duration'))),
      image: artworkOf(item),
      url,
      type,
      length: positiveInt(attr(enc, 'length'), Number.MAX_SAFE_INTEGER),
      alternates,
      chapters: chaptersUrl ? { url: chaptersUrl, type: cleanLine(attr(chaptersEl, 'type'), 60).toLowerCase() } : null,
      transcripts: kids(item, 'podcast', 'transcript').slice(0, 8).map(tr => ({
        url: safeFeedUrl(attr(tr, 'url')),
        type: cleanLine(attr(tr, 'type'), 60).toLowerCase(),
        language: cleanLine(attr(tr, 'language'), 20),
        rel: cleanLine(attr(tr, 'rel'), 20).toLowerCase(),
      })).filter(tr => tr.url),
      persons: kids(item, 'podcast', 'person').slice(0, 20).map(p => ({
        name: cleanLine(txt(p), 100),
        role: cleanLine(attr(p, 'role'), 40).toLowerCase() || 'host',
        group: cleanLine(attr(p, 'group'), 40).toLowerCase() || 'cast',
        href: safeLinkUrl(attr(p, 'href')) || '',
        img: safeImageUrl(attr(p, 'img')) || '',
      })).filter(p => p.name),
      season: positiveInt(txt(kid(item, 'podcast', 'season')) || txt(kid(item, 'itunes', 'season'))),
      episode: positiveInt(txt(kid(item, 'podcast', 'episode')) || txt(kid(item, 'itunes', 'episode'))),
      episodeType: ['full', 'trailer', 'bonus'].includes(episodeType) ? episodeType : 'full',
      explicit: /^(yes|true|explicit)$/i.test(txt(kid(item, 'itunes', 'explicit')).trim()),
      value: parseValue(item),
    };
    if (!ep.key) return null;
    return ep;
  }

  // An RSS 2.0 podcast feed into { show, episodes }, newest first; or { error }.
  function parseFeed(xmlText, { feedUrl = '', maxItems = MAX_EPISODES } = {}) {
    const text = String(xmlText == null ? '' : xmlText);
    if (!text.trim()) return { error: 'empty-feed' };
    const doc = parseXml(text);
    const rss = doc.children.find(el => el.local === 'rss' && el.kind === '');
    const channel = kid(rss, '', 'channel');
    if (!channel) return { error: 'not-a-feed' };
    const feed = safeFeedUrl(feedUrl) || '';
    const guid = cleanGuid(txt(kid(channel, 'podcast', 'guid')));
    const show = {
      feedUrl: feed,
      guid,
      key: '',
      title: cleanLine(txt(kid(channel, '', 'title')) || txt(kid(channel, 'itunes', 'title')), 200),
      author: cleanLine(txt(kid(channel, 'itunes', 'author')) || txt(kid(channel, '', 'managingEditor')), 120),
      description: htmlToText(richText(kid(channel, 'itunes', 'summary')) || richText(kid(channel, '', 'description')), 2000),
      link: safeLinkUrl(txt(kid(channel, '', 'link'))) || '',
      image: artworkOf(channel),
      language: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(txt(kid(channel, '', 'language')).trim()) ? txt(kid(channel, '', 'language')).trim() : '',
      medium: cleanLine(txt(kid(channel, 'podcast', 'medium')), 30).toLowerCase(),
      newFeedUrl: safeFeedUrl(txt(kid(channel, 'itunes', 'new-feed-url'))) || '',
      value: parseValue(channel),
    };
    show.key = showKeyOf(show);
    if (!show.key) show.key = 'title:' + cleanLine(show.title, 200).toLowerCase();
    const items = kids(channel, '', 'item').slice(0, MAX_ITEMS_SCANNED);
    const seen = new Set();
    const episodes = [];
    for (const item of items) {
      const ep = parseItem(item, show);
      if (!ep || seen.has(ep.key)) continue;
      seen.add(ep.key);
      episodes.push(ep);
    }
    // Newest first; an undated episode keeps its place in the feed, after the dated ones.
    const order = new Map(episodes.map((ep, idx) => [ep, idx]));
    episodes.sort((a, b) => (b.published - a.published) || (order.get(a) - order.get(b)));
    return { show, episodes: episodes.slice(0, Math.max(1, maxItems)), truncated: !!doc.truncated };
  }

  // ---------------------------------------------------------------------------------------
  // Fetching

  // A body read up to a limit and no further: a missing or false content-length cannot make
  // Sidecar read an endless response into memory. null when it is larger than max.
  async function readLimitedBytes(res, max) {
    const declared = Number(res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') || 0 : 0);
    if (declared > max) return null;
    const reader = res && res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
    if (!reader) {
      const buf = res && typeof res.arrayBuffer === 'function' ? new Uint8Array(await res.arrayBuffer()) : new TextEncoder().encode(res && typeof res.text === 'function' ? await res.text() : '');
      return buf.byteLength > max ? null : buf;
    }
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { try { await reader.cancel(); } catch (_) {} return null; }
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
    return all;
  }

  // The byte-order mark, then the server's charset, then the XML declaration, then UTF-8.
  function decodeFeedBytes(bytes, contentType = '') {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
    let label = '';
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) label = 'utf-8';
    else if (b[0] === 0xff && b[1] === 0xfe) label = 'utf-16le';
    else if (b[0] === 0xfe && b[1] === 0xff) label = 'utf-16be';
    if (!label) {
      const m = /charset\s*=\s*"?([\w.:-]+)/i.exec(String(contentType || ''));
      if (m) label = m[1];
    }
    if (!label) {
      let head = '';
      for (let k = 0; k < Math.min(b.length, 256); k++) head += String.fromCharCode(b[k]);
      const m = /^<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head);
      if (m) label = m[1];
    }
    let decoder;
    try { decoder = new TextDecoder(label || 'utf-8'); } catch (_) { decoder = new TextDecoder('utf-8'); }
    return decoder.decode(b);
  }

  async function fetchText(rawUrl, { fetchImpl, signal, timeoutMs, maxBytes }) {
    const url = safeFeedUrl(rawUrl);
    if (!url) return { error: 'invalid-url' };
    if (typeof fetchImpl !== 'function') return { error: 'fetch-failed' };
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (signal) { if (signal.aborted) return { error: 'aborted' }; signal.addEventListener('abort', onAbort, { once: true }); }
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        signal: ctl.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        // Revalidate rather than refetch: a feed that has not changed comes back as a 304 from
        // its host and costs neither side the whole file again.
        cache: 'no-cache',
        headers: { Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5' },
      });
      if (!res || !res.ok) return { error: 'fetch-failed', status: res ? res.status : 0 };
      if (res.redirected && res.url && !safeFeedUrl(res.url)) return { error: 'fetch-failed' };
      const bytes = await readLimitedBytes(res, maxBytes);
      if (!bytes) return { error: 'too-large' };
      const contentType = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') || '' : '';
      return { text: decodeFeedBytes(bytes, contentType), url, finalUrl: res.url || url };
    } catch (_) {
      return { error: signal && signal.aborted ? 'aborted' : ctl.signal.aborted ? 'timeout' : 'fetch-failed' };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  // A feed straight from its own host. The show keeps the address it was added by, so its
  // identity does not wander with a redirect; a move announced by itunes:new-feed-url comes back
  // as show.newFeedUrl; fetchShowFeed follows it.
  async function fetchFeed(rawUrl, { fetchImpl = root.fetch && root.fetch.bind(root), signal, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_FEED_BYTES, maxItems = MAX_EPISODES } = {}) {
    const got = await fetchText(rawUrl, { fetchImpl, signal, timeoutMs, maxBytes });
    if (got.error) return got;
    const parsed = parseFeed(got.text, { feedUrl: got.url, maxItems });
    if (parsed.error) return parsed;
    return { ...parsed, finalUrl: got.finalUrl };
  }

  // A show's feed, following a move announced by itunes:new-feed-url, but only once the new
  // address answers with a feed: a mistyped or dead address would otherwise lose the show. One
  // hop only, so two feeds naming each other cannot loop. show.feedUrl is the address to keep.
  async function fetchShowFeed(rawUrl, opts = {}) {
    const res = await fetchFeed(rawUrl, opts);
    if (res.error) return res;
    const moved = res.show.newFeedUrl;
    if (!moved || feedKey(moved) === feedKey(res.show.feedUrl)) return { ...res, show: { ...res.show, newFeedUrl: '' } };
    const next = await fetchFeed(moved, opts);
    if (next.error === 'aborted') return next;
    if (next.error) return { ...res, show: { ...res.show, newFeedUrl: '' } };
    return { ...next, show: { ...next.show, newFeedUrl: '' }, movedFrom: res.show.feedUrl };
  }

  // ---------------------------------------------------------------------------------------
  // OPML

  function parseOpml(text) {
    const src = String(text == null ? '' : text);
    if (src.length > MAX_OPML_BYTES) return { error: 'too-large' };
    const doc = parseXml(src);
    const opml = doc.children.find(el => el.local.toLowerCase() === 'opml');
    if (!opml) return { error: 'not-opml' };
    const feeds = [];
    const seen = new Set();
    const walk = (el) => {
      for (const c of el.children) {
        if (feeds.length >= MAX_SHOWS) return;
        if (c.local.toLowerCase() === 'outline') {
          const feedUrl = safeFeedUrl(attr(c, 'xmlUrl'));
          const key = feedKey(feedUrl);
          if (feedUrl && !seen.has(key)) {
            seen.add(key);
            feeds.push({ feedUrl, title: cleanLine(attr(c, 'title') || attr(c, 'text'), 200) });
          }
        }
        walk(c);
      }
    };
    walk(opml);
    return { feeds };
  }

  function escapeXmlAttr(value) {
    return String(value == null ? '' : value).replace(CONTROL_RE, '').replace(/[\n\t]/g, ' ')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function buildOpml(shows, { now = Date.now() } = {}) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<opml version="2.0">',
      '  <head>',
      '    <title>Sidecar podcasts</title>',
      '    <dateCreated>' + new Date(now).toUTCString() + '</dateCreated>',
      '  </head>',
      '  <body>',
    ];
    for (const show of Array.isArray(shows) ? shows : []) {
      const feedUrl = safeFeedUrl(show && show.feedUrl);
      if (!feedUrl) continue;
      const title = escapeXmlAttr(cleanLine(show.title, 200) || feedUrl);
      const html = safeLinkUrl(show.link);
      lines.push('    <outline type="rss" text="' + title + '" title="' + title + '" xmlUrl="' + escapeXmlAttr(feedUrl) + '"' + (html ? ' htmlUrl="' + escapeXmlAttr(html) + '"' : '') + '/>');
    }
    lines.push('  </body>', '</opml>', '');
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------------------
  // Subscriptions

  function normalizeShow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const feedUrl = safeFeedUrl(raw.feedUrl);
    if (!feedUrl) return null;
    const show = {
      feedUrl,
      guid: cleanGuid(raw.guid),
      title: cleanLine(raw.title, 200),
      author: cleanLine(raw.author, 120),
      image: safeImageUrl(raw.image) || '',
      link: safeLinkUrl(raw.link) || '',
      addedAt: Number.isFinite(raw.addedAt) && raw.addedAt > 0 ? raw.addedAt : 0,
    };
    show.key = showKeyOf(show);
    return show.key ? show : null;
  }

  function sameShow(a, b) {
    if (!a || !b) return false;
    if (a.key && a.key === b.key) return true;
    const ga = cleanGuid(a.guid), gb = cleanGuid(b.guid);
    if (ga && gb) return ga === gb;
    const fa = feedKey(a.feedUrl), fb = feedKey(b.feedUrl);
    return !!fa && fa === fb;
  }

  function normalizeShows(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const show = normalizeShow(raw);
      if (show && !out.some(s => sameShow(s, show))) out.push(show);
      if (out.length >= MAX_SHOWS) break;
    }
    return out;
  }

  function findShow(list, show) {
    return (Array.isArray(list) ? list : []).find(s => sameShow(s, show)) || null;
  }

  // Adds a show, or refreshes the one already there with what the feed now says. A new show goes
  // first. The feed address follows a move the feed announced. A full list takes no new show:
  // the caller says so, rather than one the listener chose quietly falling off the end.
  function upsertShow(list, raw, { now = Date.now() } = {}) {
    const current = normalizeShows(list);
    const incoming = normalizeShow({ addedAt: now, ...raw });
    if (!incoming) return current;
    const idx = current.findIndex(s => sameShow(s, incoming));
    if (idx < 0) return current.length >= MAX_SHOWS ? current : [incoming, ...current];
    const prev = current[idx];
    const merged = normalizeShow({
      ...prev,
      feedUrl: incoming.feedUrl || prev.feedUrl,
      guid: incoming.guid || prev.guid,
      title: incoming.title || prev.title,
      author: incoming.author || prev.author,
      image: incoming.image || prev.image,
      link: incoming.link || prev.link,
      addedAt: prev.addedAt || incoming.addedAt,
    }) || prev;
    const next = current.slice();
    next[idx] = merged;
    return next;
  }

  function removeShow(list, show) {
    return normalizeShows(list).filter(s => !sameShow(s, show));
  }

  // ---------------------------------------------------------------------------------------
  // The episode cache

  function slimEpisode(ep) {
    if (!ep || !ep.key) return null;
    const url = safeMediaUrl(ep.url);
    if (!url) return null;
    return {
      key: cleanLine(ep.key, 1200),
      guid: cleanLine(ep.guid, 500),
      title: cleanLine(ep.title, 300),
      description: cleanMultiline(ep.description, CACHE_DESCRIPTION),
      link: safeLinkUrl(ep.link) || '',
      published: Number.isFinite(ep.published) && ep.published > 0 ? ep.published : 0,
      duration: Number.isFinite(ep.duration) && ep.duration > 0 && ep.duration <= MAX_DURATION ? Math.round(ep.duration) : 0,
      image: safeImageUrl(ep.image) || '',
      url,
      type: cleanLine(ep.type, 100).toLowerCase(),
      season: positiveInt(ep.season),
      episode: positiveInt(ep.episode),
      episodeType: ['full', 'trailer', 'bonus'].includes(ep.episodeType) ? ep.episodeType : 'full',
    };
  }

  function cacheEntry(episodes, { now = Date.now() } = {}) {
    return {
      fetchedAt: now,
      episodes: (Array.isArray(episodes) ? episodes : []).map(slimEpisode).filter(Boolean).slice(0, CACHE_PER_SHOW),
    };
  }

  // What storage hands back is checked as if it came from anywhere: only the shows still
  // subscribed, and only well-formed episodes.
  function normalizeCache(raw, shows) {
    const out = {};
    const keys = new Set(normalizeShows(shows).map(s => s.key));
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(raw)) {
      if (!keys.has(key)) continue;
      const entry = raw[key];
      if (!entry || typeof entry !== 'object') continue;
      out[key] = {
        fetchedAt: Number.isFinite(entry.fetchedAt) && entry.fetchedAt > 0 ? entry.fetchedAt : 0,
        episodes: (Array.isArray(entry.episodes) ? entry.episodes : []).map(slimEpisode).filter(Boolean).slice(0, CACHE_PER_SHOW),
      };
    }
    return out;
  }

  // The newest episodes across every show, each told which show it belongs to.
  function latestEpisodes(cache, shows, { limit = 100 } = {}) {
    const out = [];
    for (const show of normalizeShows(shows)) {
      const entry = cache && cache[show.key];
      for (const ep of (entry && Array.isArray(entry.episodes) ? entry.episodes : [])) {
        out.push({ ...ep, showKey: show.key, showTitle: show.title, showImage: show.image });
      }
    }
    out.sort((a, b) => b.published - a.published);
    return out.slice(0, limit);
  }

  // ---------------------------------------------------------------------------------------
  // Saved places

  function normalizePositions(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    const entries = [];
    for (const key of Object.keys(raw)) {
      const e = raw[key];
      if (typeof key !== 'string' || !key || key.length > 1200 || !e || typeof e !== 'object') continue;
      const t = Number(e.t), d = Number(e.d), at = Number(e.at);
      if (!Number.isFinite(t) || t < 0 || t > MAX_DURATION) continue;
      entries.push([key, { t: Math.round(t), d: Number.isFinite(d) && d > 0 && d <= MAX_DURATION ? Math.round(d) : 0, at: Number.isFinite(at) && at > 0 ? at : 0, done: e.done === true }]);
    }
    entries.sort((a, b) => b[1].at - a[1].at);
    for (const [key, value] of entries.slice(0, MAX_POSITIONS)) out[key] = value;
    return out;
  }

  // Where an episode was left. Near enough the end, or ended, counts as played.
  function recordPosition(positions, key, { position, duration, ended = false, now = Date.now() } = {}) {
    const current = positions && typeof positions === 'object' ? positions : {};
    if (!key) return current;
    const prev = current[key];
    const d = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : (prev && prev.d) || 0;
    const t = Number.isFinite(position) && position >= 0 ? Math.min(Math.round(position), d || MAX_DURATION) : 0;
    const done = !!ended || (d > 0 && d - t <= Math.min(30, d * 0.1));
    const next = { ...current, [key]: { t: done ? 0 : t, d, at: now, done } };
    const keys = Object.keys(next);
    if (keys.length <= MAX_POSITIONS) return next;
    return normalizePositions(next);
  }

  // Two open panels each write the whole map. Reading another panel's write, the newer entry
  // for each episode wins, so neither erases what the other just saved.
  function mergePositions(mine, theirs) {
    const a = normalizePositions(mine), b = normalizePositions(theirs);
    const out = { ...b };
    for (const key of Object.keys(a)) if (!out[key] || a[key].at > out[key].at) out[key] = a[key];
    return normalizePositions(out);
  }

  function clearPosition(positions, key) {
    if (!positions || !key || !Object.prototype.hasOwnProperty.call(positions, key)) return positions || {};
    const next = { ...positions };
    delete next[key];
    return next;
  }

  // A show's key changes when its feed first names a podcast:guid. Its episodes' saved places
  // are keyed under the show, so they move with it; an entry already under the new key wins.
  function moveShowPositions(positions, fromKey, toKey) {
    const map = positions || {};
    if (!fromKey || !toKey || fromKey === toKey) return map;
    const prefix = fromKey + '#';
    let moved = false;
    const next = {};
    for (const key of Object.keys(map)) {
      if (!key.startsWith(prefix)) continue;
      moved = true;
      const to = toKey + '#' + key.slice(prefix.length);
      if (!Object.prototype.hasOwnProperty.call(map, to)) next[to] = map[key];
    }
    if (!moved) return map;
    for (const key of Object.keys(map)) if (!key.startsWith(prefix) && !(key in next)) next[key] = map[key];
    return next;
  }

  // Where to start: a few seconds before where it was left, so the sentence picks up whole.
  function resumePoint(entry) {
    if (!entry || entry.done) return 0;
    const t = Number(entry.t);
    if (!Number.isFinite(t) || t < 15) return 0;
    return Math.max(0, t - 5);
  }

  function progressOf(entry) {
    if (!entry) return 0;
    if (entry.done) return 1;
    return entry.d > 0 ? Math.min(1, Math.max(0, entry.t / entry.d)) : 0;
  }

  // ---------------------------------------------------------------------------------------
  // Playback speed

  function normalizeRate(value) {
    const n = Number(value);
    return PLAYBACK_RATES.includes(n) ? n : 1;
  }
  function nextRate(current) {
    const idx = PLAYBACK_RATES.indexOf(normalizeRate(current));
    return PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
  }

  const api = {
    SHOWS_KEY,
    EPISODE_CACHE_KEY,
    POSITIONS_KEY,
    RATE_KEY,
    MAX_SHOWS,
    MAX_FEED_BYTES,
    MAX_OPML_BYTES,
    MAX_EPISODES,
    CACHE_PER_SHOW,
    MAX_POSITIONS,
    PLAYBACK_RATES,
    decodeEntities,
    cleanLine,
    cleanMultiline,
    htmlToText,
    parseXml,
    safeFeedUrl,
    safeMediaUrl,
    mediaCandidates,
    safeImageUrl,
    safeLinkUrl,
    feedKey,
    showKeyOf,
    episodeKey,
    parseDuration,
    parseDate,
    suggestedMsats,
    parseFeed,
    readLimitedBytes,
    decodeFeedBytes,
    fetchFeed,
    fetchShowFeed,
    parseOpml,
    buildOpml,
    normalizeShow,
    normalizeShows,
    findShow,
    sameShow,
    upsertShow,
    removeShow,
    slimEpisode,
    cacheEntry,
    normalizeCache,
    latestEpisodes,
    normalizePositions,
    recordPosition,
    mergePositions,
    clearPosition,
    moveShowPositions,
    resumePoint,
    progressOf,
    normalizeRate,
    nextRate,
  };

  root.SidecarPodcast = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
