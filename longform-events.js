'use strict';

// ---- what an article or a recipe publishes as ----
//
// Pure functions, no DOM and no relays: longform.js builds the forms and calls these to turn
// a draft into an unsigned kind 30023, and the tests load this file on its own.
//
// AN ARTICLE follows NIP-23. A RECIPE is an article too, written in Zap Cooking's format
// (MIT, zapcooking/frontend: createMarkdown in src/lib/parser.ts, newRecipeIdentifier in
// src/lib/coordinate.ts, withSourceAttribution and sourceUrl in src/lib/anonImport.ts, the
// tags in src/routes/create/+page.svelte). Their reader splits the content on the headings
// and matches the detail lines by their emoji labels, so those are copied to the character.
(function (root) {
  const KIND = 30023;
  const RECIPE_TAG = 'zapcooking';

  // AN ARTICLE'S ADDRESS: the title lowercased, every run of anything that is not a letter or
  // a digit turned into one hyphen, the ends trimmed. A title with nothing usable in it gets
  // a time-based one, so two such articles never land on the same address.
  function articleIdentifier(title, nowSec) {
    const slug = String(title || '').toLowerCase().normalize('NFC')
      .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
    return slug || 'post-' + nowSec;
  }

  // A NEW RECIPE'S ADDRESS is its title by the tag rule (tagSlug, below), so the title tag is
  // exactly `zapcooking-` + the address, which is how Zap Cooking's recipe page, its editor and
  // its printout tell the title tag from the categories: no match there and they skip every
  // category. Zap Cooking's older rule (lowercase, spaces to hyphens, colons dropped) kept the
  // rest of the punctuation and made addresses its own pages could not match. A recipe already
  // published keeps its address: an edit replaces it where it is. A title with nothing usable
  // in it gets a time-based address, as an article does.
  function recipeIdentifier(title, nowSec) {
    return tagSlug(title) || 'recipe-' + (nowSec || Math.floor(Date.now() / 1000));
  }

  // ONE RULE FOR EVERY HASHTAG THIS PUBLISHES (a recipe's title and categories, an article's
  // topics), the rule editor-matrix/recipes sets for every app: lowercase, spaces to hyphens,
  // and nothing but letters, marks and digits of any script, and hyphens. Punctuation in a tag
  // broke things: a client's tag link cut at a `?` or `&`, a typed #hashtag could not reach
  // `za’atar`, `'` and `’` made two tags of one word, and Zap Cooking's fork page took a
  // title tag with a colon for a category. "Za’atar & Mac: Take 2!" is `zaatar-mac-take-2`.
  // An empty result is no tag at all. The address (recipeIdentifier) keeps its own rule: an
  // edit must land where the recipe already is.
  function tagSlug(s) {
    return String(s == null ? '' : s).normalize('NFC').trim().toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\p{L}\p{M}\p{N}-]/gu, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  // The `zapcooking-<x>` tag for a title or a category; '' when nothing of it is left.
  const recipeTag = (s) => { const slug = tagSlug(s); return slug ? RECIPE_TAG + '-' + slug : ''; };

  // A source link only when it is a plain http(s) address with no credentials in it.
  function sourceUrl(raw) {
    try {
      const url = new URL(String(raw || '').trim());
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
      url.hash = '';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  // Zap Cooking's createMarkdown, section for section and newline for newline.
  function recipeMarkdown(rec) {
    const s = (v) => String(v || '').trim();
    const notes = s(rec.notes);
    const prep = s(rec.prep);
    const cook = s(rec.cook);
    const servings = s(rec.servings);
    const ingredients = (rec.ingredients || []).map((x) => `- ${s(x)}\n`).join('');
    const directions = (rec.directions || []).map((x, i) => `${i + 1}. ${s(x)}\n`).join('');
    const src = sourceUrl(rec.source);
    const more = src ? `Original recipe: <${src.replace(/</g, '%3C').replace(/>/g, '%3E')}>` : '';
    let md = '';
    if (notes) md += `\n## Chef's notes\n\n${notes}\n`;
    if (prep || cook || servings) {
      md += '\n## Details\n\n';
      if (prep) md += `- ⏲️ Prep time: ${prep}\n`;
      if (cook) md += `- 🍳 Cook time: ${cook}\n`;
      if (servings) md += `- 🍽️ Servings: ${servings}\n`;
    }
    if (ingredients) md += '\n## Ingredients\n\n' + ingredients;
    if (directions) md += '\n\n## Directions\n\n' + directions;
    if (more) md += `\n\n## Additional Resources\n\n${more}\n\n`;
    return md;
  }

  // An article. `d` and `publishedAt` are passed in, because an edit keeps both: the address
  // it replaces and the time it first went out. `extra` is the tags the caller adds after
  // these (client, the body's p tags, imeta for a described cover).
  function articleTemplate(art, { now, d, publishedAt, extra }) {
    const cover = (art.cover || [])[0];
    const topics = [...new Set((art.topics || []).map(tagSlug).filter(Boolean))];
    const summary = String(art.summary || '').trim();
    return {
      kind: KIND,
      created_at: now,
      tags: [
        ['d', d],
        ['title', String(art.title || '').trim()],
        ['published_at', String(publishedAt || now)],
        ...(summary ? [['summary', summary]] : []),
        ...(cover ? [['image', cover.url]] : []),
        ...topics.map((x) => ['t', x]),
        ...(extra || []),
      ],
      // Exactly as written: single newlines are markdown's soft breaks, and rewriting them
      // would make the published article differ from the one previewed.
      content: String(art.body || ''),
    };
  }

  // A recipe, with Zap Cooking's tags in Zap Cooking's order. published_at is NIP-23's, which
  // their reader ignores and every other long-form reader uses for the date.
  function recipeTemplate(rec, { now, d, publishedAt, extra }) {
    const title = String(rec.title || '').trim();
    const summary = String(rec.summary || '').trim();
    const src = sourceUrl(rec.source);
    const cats = [...new Set((rec.categories || []).map((c) => recipeTag(c)).filter(Boolean))];
    // The title tag is the address's, whatever the address is (a taken one gets -2), so the
    // two always match, as Zap Cooking's pages need.
    const address = d || recipeIdentifier(title, now);
    const titleTag = RECIPE_TAG + '-' + address;
    return {
      kind: KIND,
      created_at: now,
      tags: [
        ['d', address],
        ['title', title],
        ...(src ? [['r', src]] : []),
        ['t', RECIPE_TAG],
        ['t', titleTag],
        ...(summary ? [['summary', summary]] : []),
        ...(rec.photos || []).map((p) => ['image', p.url]),
        ...cats.map((x) => ['t', x]),
        ['published_at', String(publishedAt || now)],
        ...(extra || []),
      ],
      content: recipeMarkdown(rec),
    };
  }

  // The size a relay sees, near enough: the JSON of the event, in bytes. Relays commonly
  // refuse events over about 64 KB.
  function eventBytes(template) {
    return new TextEncoder().encode(JSON.stringify(template)).length;
  }

  // THE NEXT FREE ADDRESS when the one wanted is taken by a different article: -2, -3, ...
  function nextIdentifier(d, taken) {
    const set = new Set(taken);
    for (let n = 2; ; n++) if (!set.has(`${d}-${n}`)) return `${d}-${n}`;
  }

  // A PUBLISHED ARTICLE, BACK AS THE FORM THAT WROTE IT, to edit. `editOf` and
  // `editPublishedAt` are what the edit keeps: the address it replaces and the time it first
  // went out, so readers sorted by date do not see an old piece as new. The cover keeps what
  // its imeta said of it (the description most of all). null for anything that is not an article.
  function articleFromEvent(ev) {
    if (!ev || ev.kind !== KIND || !Array.isArray(ev.tags)) return null;
    const all = (name) => ev.tags.filter((tg) => Array.isArray(tg) && tg[0] === name && typeof tg[1] === 'string');
    const one = (name) => (all(name)[0] || [])[1] || '';
    const d = one('d');
    if (!d || all('t').some((tg) => tg[1] === RECIPE_TAG)) return null;
    const cover = [];
    const image = one('image').trim();
    if (/^https?:\/\/\S+$/i.test(image)) {
      const pic = { url: image };
      const meta = ev.tags.find((tg) => Array.isArray(tg) && tg[0] === 'imeta' && tg.slice(1).includes('url ' + image));
      for (const part of meta ? meta.slice(1) : []) {
        const sp = String(part).indexOf(' ');
        const k = String(part).slice(0, sp), v = String(part).slice(sp + 1);
        if (sp > 0 && ['alt', 'x', 'dim', 'blurhash'].includes(k)) pic[k] = v;
        else if (sp > 0 && k === 'm') pic.mime = v;
      }
      cover.push(pic);
    }
    const published = parseInt(one('published_at'), 10);
    return {
      title: one('title'),
      summary: one('summary'),
      cover,
      topics: [...new Set(all('t').map((tg) => tg[1]).filter(Boolean))],
      body: typeof ev.content === 'string' ? ev.content : '',
      editOf: d,
      editPublishedAt: String(published > 0 ? published : ev.created_at || ''),
    };
  }

  // ---- drafts on relays ----
  //
  // A recipe or an article kept on relays (NIP-37) is an unsigned kind 30023, and what goes in
  // it is what Zap Cooking's own drafts hold (MIT, zapcooking/frontend:
  // src/lib/nip37DraftService.ts), so a draft begun in either app opens in the other. It is not
  // the published format: the summary opens the content, and the times and servings are tags.
  // Their reader takes one line per ingredient and per step, so a line break inside one is
  // written as a space.
  const text = (v) => String(v == null ? '' : v).trim();
  const oneLine = (v) => text(v).replace(/\s*\n\s*/g, ' ');
  const isHttp = (v) => /^https?:\/\/\S+$/i.test(v || '');

  // WHAT ANOTHER APP PUT IN ITS DRAFT THAT NO FIELD HERE HOLDS (`keep`, from longformDraft) goes
  // back as it came: which published recipe it updates, the exact copy of the text Zap Cooking
  // reads first, anything added since this was written.
  function withKept(ev, keep) {
    if (!keep) return ev;
    const urls = new Set(ev.tags.filter((tg) => tg[0] === 'imeta').flatMap((tg) => tg.slice(1)).filter((x) => /^url /.test(x)));
    const tags = (keep.tags || []).filter((tg) => tg[0] !== 'imeta' || !tg.some((x) => urls.has(x)));
    return { ...ev, ...(keep.pubkey ? { pubkey: keep.pubkey } : {}), tags: [...ev.tags, ...tags] };
  }
  // The text as the other app wrote it, while the form still says the same. Written again from
  // the form it would lose where a section stood that has no field here.
  function keptContent(rec, content) {
    if (typeof content !== 'string') return null;
    const s = recipeSections(content);
    const list = (v) => (v || []).map(oneLine).filter(Boolean).join('\n');
    const same = text(rec.summary) === s.summary && text(rec.notes) === s.notes
      && list(rec.ingredients) === list(s.ingredients) && list(rec.directions) === list(s.directions)
      && ['prep', 'cook', 'servings'].every((k) => !s[k] || text(rec[k]) === s[k])
      && (!s.source || sourceUrl(rec.source) === sourceUrl(s.source));
    return same ? content : null;
  }
  // A draft that updates a recipe Zap Cooking already published: `d` is its address. The form
  // here only publishes new ones.
  function updatesPublished(rec) {
    const has = (name) => ((rec && rec.keep && rec.keep.tags) || []).some((tg) => tg[0] === name && tg[1]);
    return has('d') && (has('published_at') || has('zapcooking-exact'));
  }

  function recipeDraftEvent(rec, now, extra) {
    const parts = [];
    if (text(rec.summary)) parts.push(text(rec.summary), '');
    if (text(rec.notes)) parts.push("## Chef's Notes", text(rec.notes), '');
    const ingredients = (rec.ingredients || []).map(oneLine).filter(Boolean);
    if (ingredients.length) parts.push('## Ingredients', ...ingredients.map((x) => '- ' + x), '');
    const directions = (rec.directions || []).map(oneLine).filter(Boolean);
    if (directions.length) parts.push('## Directions', ...directions.map((x, i) => `${i + 1}. ${x}`), '');
    const src = sourceUrl(rec.source);
    const tags = [];
    if (src) tags.push(['r', src]);
    if (text(rec.title)) tags.push(['title', text(rec.title)]);
    for (const p of rec.photos || []) if (p && p.url) tags.push(['image', p.url]);
    for (const c of rec.categories || []) if (text(c)) tags.push(['t', RECIPE_TAG + '-' + text(c).toLowerCase()]);
    if (text(rec.prep)) tags.push(['preptime', text(rec.prep)]);
    if (text(rec.cook)) tags.push(['cooktime', text(rec.cook)]);
    if (text(rec.servings)) tags.push(['servings', text(rec.servings)]);
    const kept = keptContent(rec, rec.keep && rec.keep.content);
    return withKept({ kind: KIND, created_at: now, tags: [...tags, ...(extra || [])], content: kept == null ? parts.join('\n') : kept }, rec.keep);
  }

  // An article being edited keeps the address it replaces and its first date, so continuing it
  // elsewhere in Sidecar still updates the same piece.
  function articleDraftEvent(art, now, extra) {
    const tags = [];
    if (text(art.title)) tags.push(['title', text(art.title)]);
    if (text(art.summary)) tags.push(['summary', text(art.summary)]);
    if ((art.cover || [])[0]) tags.push(['image', art.cover[0].url]);
    for (const x of art.topics || []) if (text(x)) tags.push(['t', text(x)]);
    if (art.editOf) tags.push(['d', art.editOf], ['published_at', String(art.editPublishedAt || '')]);
    return withKept({ kind: KIND, created_at: now, tags: [...tags, ...(extra || [])], content: String(art.body || '') }, art.keep);
  }

  // The pictures named by `image` tags, each with what its imeta says of it.
  function picturesOf(tags) {
    const seen = new Set();
    const out = [];
    for (const tg of tags) {
      const url = tg[0] === 'image' ? tg[1].trim() : '';
      if (!isHttp(url) || seen.has(url)) continue;
      seen.add(url);
      const pic = { url };
      const meta = tags.find((m) => m[0] === 'imeta' && m.includes('url ' + url));
      for (const part of meta ? meta.slice(1) : []) {
        const sp = part.indexOf(' ');
        const k = part.slice(0, sp), v = part.slice(sp + 1);
        if (sp > 0 && ['alt', 'x', 'dim', 'blurhash'].includes(k)) pic[k] = v;
        else if (sp > 0 && k === 'm') pic.mime = v;
      }
      out.push(pic);
    }
    return out;
  }

  // The content of a recipe back into the form's parts. A section this form has no field for is
  // kept, at the end of the notes under its own name: a draft never loses words by being opened.
  function recipeSections(content) {
    const out = { summary: [], notes: [], ingredients: [], directions: [], prep: '', cook: '', servings: '', source: '' };
    let at = 'summary';
    for (const line of String(content || '').split(/\r?\n/)) {
      const head = /^##\s+(.+?)\s*$/.exec(line);
      const s = line.trim();
      if (head) {
        const name = head[1].toLowerCase().replace(/[’']/g, '');
        at = /^chefs notes/.test(name) ? 'notes' : /^details/.test(name) ? 'details'
          : /^ingredients/.test(name) ? 'ingredients' : /^(directions|instructions|steps)/.test(name) ? 'directions' : 'more';
        if (at === 'more') out.notes.push('', '**' + head[1] + '**');
        continue;
      }
      if (at === 'summary' || at === 'notes') out[at].push(line);
      else if (at === 'more') {
        const src = /^Original recipe:\s*<?(https?:\/\/[^\s>]+)>?$/.exec(s);
        if (src && !out.source) out.source = src[1]; else out.notes.push(line);
      } else if (at === 'details') {
        const m = /(prep time|cook time|servings):\s*(.*)$/i.exec(s);
        if (m) out[{ p: 'prep', c: 'cook', s: 'servings' }[m[1][0].toLowerCase()]] = m[2].trim();
        else if (s) out.notes.push(line);
      } else if (s) {
        const item = at === 'ingredients' ? /^[-*]\s+(.*)$/.exec(s) : /^\d+[.)]\s*(.*)$/.exec(s);
        const list = out[at];
        if (item) { if (item[1].trim()) list.push(item[1].trim()); }
        else if (at === 'directions' && list.length) list[list.length - 1] += ' ' + s;
        else list.push(s);
      }
    }
    // The heading over nothing but the source link has said all it had to say.
    const notes = out.notes.join('\n').replace(/\n*\*\*Additional Resources\*\*\s*(?=\n\*\*|$)/i, '');
    return { ...out, summary: out.summary.join('\n').trim(), notes: notes.replace(/\n{3,}/g, '\n\n').trim() };
  }

  // A draft's kind 30023 as the form that writes it: { kind: 'recipe' | 'article', draft }, or
  // null for anything else. `type` is the wrap's draft-type tag; a client that sends none is
  // read by what the draft holds.
  function longformDraft(ev, type) {
    if (!ev || Number(ev.kind) !== KIND || typeof ev.content !== 'string' || !Array.isArray(ev.tags)) return null;
    const tags = ev.tags.filter((tg) => Array.isArray(tg) && tg.length > 1 && tg.every((x) => typeof x === 'string'));
    const one = (name) => (tags.find((tg) => tg[0] === name) || [])[1] || '';
    const topics = tags.filter((tg) => tg[0] === 't').map((tg) => tg[1]);
    const CAT = /^(?:zapcooking|nostrcooking)-/;
    const recipe = type === 'recipe' || (type !== 'article'
      && (topics.some((x) => CAT.test(x) || x === RECIPE_TAG || x === 'nostrcooking') || /^##\s+ingredients/im.test(ev.content)));
    const pics = picturesOf(tags);
    // The tags no field below reads (withKept). `client` is whoever saves it.
    const keepOf = (known, usedTopic) => {
      const rest = ev.tags.filter((tg) => Array.isArray(tg) && tg.length && tg.every((x) => typeof x === 'string')
        && !(tg[0] === 't' ? usedTopic(tg[1] || '')
          : tg[0] === 'imeta' ? pics.some((p) => tg.includes('url ' + p.url))
            : ['title', 'summary', 'image', 'client', ...known].includes(tg[0])));
      const pubkey = rest.some((tg) => tg[0] === 'd') && /^[0-9a-f]{64}$/.test(ev.pubkey || '') ? ev.pubkey : '';
      return { ...(rest.length ? { tags: rest } : {}), ...(pubkey ? { pubkey } : {}) };
    };
    const kept = (draft, keep) => (Object.keys(keep).length ? { ...draft, keep } : draft);
    if (recipe) {
      const s = recipeSections(ev.content);
      const title = one('title');
      const draft = {
        title, summary: s.summary || one('summary'), photos: pics, notes: s.notes,
        prep: one('preptime') || s.prep, cook: one('cooktime') || s.cook, servings: one('servings') || s.servings,
        ingredients: s.ingredients, directions: s.directions,
        // The title's own tag is not a category.
        categories: [...new Set(topics.filter((x) => CAT.test(x)).map((x) => x.replace(CAT, '').trim())
          .filter((x) => x && (tagSlug(x) !== tagSlug(title) || !topics.includes(RECIPE_TAG))))],
        source: sourceUrl(one('r')) || sourceUrl(s.source),
      };
      const keep = keepOf(['preptime', 'cooktime', 'servings', ...(sourceUrl(one('r')) ? ['r'] : [])], (x) => CAT.test(x));
      if (recipeDraftEvent(draft, 0).content !== ev.content) keep.content = ev.content;
      return { kind: 'recipe', draft: kept(draft, keep) };
    }
    const editOf = one('published_at') ? one('d') : '';
    return { kind: 'article', draft: kept({
      title: one('title'), summary: one('summary'), cover: pics.slice(0, 1),
      topics: [...new Set(topics.filter((x) => x !== 'zapreads'))], body: ev.content,
      editOf, editPublishedAt: editOf ? one('published_at') : '',
    }, keepOf(editOf ? ['d', 'published_at'] : [], (x) => x !== 'zapreads')) };
  }

  function longformHasContent(d) {
    return !!d && Object.entries(d).some(([k, v]) => !['editOf', 'editPublishedAt', 'savedAt', 'relay', 'id', 'kind'].includes(k)
      && (Array.isArray(v) ? v.length > 0 : typeof v === 'string' && !!v.trim()));
  }

  const api = {
    recipeDraftEvent, articleDraftEvent, longformDraft, longformHasContent, updatesPublished,
    KIND, RECIPE_TAG, articleIdentifier, recipeIdentifier, tagSlug, recipeTag, sourceUrl, recipeMarkdown,
    articleTemplate, recipeTemplate, eventBytes, nextIdentifier, articleFromEvent,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SidecarLongformEvents = api;
})(typeof self !== 'undefined' ? self : this);
