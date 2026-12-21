const I18N = self.SidecarI18n;
const { t } = I18N;

// Built when drawn, after the language has loaded, so each description goes through t().
// The names, domains and icons are data and stay as they are.
function apps() {
  return [
  {
    name: 'Iris',
    url: 'https://iris.to',
    domain: 'iris.to',
    cat: 'social',
    // Their own favicon.svg, a colored ring on transparency, so it takes the framed
    // treatment. The apple-touch-icon this used went missing from the site.
    icon: 'icons/apps/iris.svg', // a copy of https://iris.to/favicon.svg
    desc: t('A fast, lightweight social client for Nostr: a familiar timeline with search and private messages.'),
  },
  {
    name: 'Jumble',
    url: 'https://jumble.social',
    domain: 'jumble.social',
    icon: 'icons/apps/jumble.png', // a copy of Google's favicon for jumble.social
    cat: 'social',
    desc: t('A clean relay-first feed: browse any relay like a channel, great for discovering new voices.'),
  },
  {
    name: 'Coracle',
    url: 'https://coracle.social',
    domain: 'coracle.social',
    icon: 'icons/apps/coracle.jpg', // a copy of Google's favicon for coracle.social
    cat: 'social',
    desc: t('A polished multi-protocol client: groups, DMs, and smart relay routing built in.'),
  },
  {
    name: 'Circl',
    url: 'https://mycircl.xyz',
    domain: 'mycircl.xyz',
    cat: 'social',
    // Their own circl-logo.svg — transparent, so it takes the framed treatment
    // (32px inside the 46px velvet wrap) rather than flush. Their
    // apple-touch-icon fills 98% of its frame, so flush cropped the rounded
    // corners into the logo.
    icon: 'icons/apps/circl.svg',
    desc: t('A client built to keep in touch with your circle. No algorithm. No noise.'),
  },
  {
    name: 'Flotilla',
    url: 'https://flotilla.social',
    domain: 'flotilla.social',
    cat: 'messaging',
    icon: 'icons/apps/flotilla.png', // a copy of https://flotilla.social/apple-touch-icon.png
    flush: true,
    desc: t('Community platform: chat, voice, video, and events in spaces you truly own.'),
  },
  {
    name: 'Cordn',
    url: 'https://cordn.net',
    domain: 'cordn.net',
    cat: 'messaging',
    icon: 'icons/apps/cordn.png', // a copy of https://cordn.net/pwa/icon-192.png
    flush: true,
    desc: t('Coordinator-assisted encrypted group messaging: sign in and chat with your key.'),
  },
  {
    name: 'Primal',
    url: 'https://primal.net',
    domain: 'primal.net',
    icon: 'icons/apps/primal.png', // a copy of Google's favicon for primal.net
    cat: 'social',
    desc: t('Fast, slick social feed with trending analytics, advanced search, and a built-in wallet.'),
  },
  {
    name: 'Snort',
    url: 'https://snort.social',
    domain: 'snort.social',
    cat: 'social',
    // Their apple-touch-icon (two dots in a white circle on an orange tile),
    // a full-bleed tile with its own rounded corners, so it takes the flush treatment.
    // Bundled like Circl's: snort.social sits behind a bot check that answers a browser's
    // image request with a challenge page, so the hotlinked copy never loaded.
    icon: 'icons/apps/snort.png',
    flush: true,
    desc: t('A fast, feature-packed, open-source social client built on Nostr.'),
  },
  {
    name: 'noStrudel',
    url: 'https://nostrudel.ninja',
    domain: 'nostrudel.ninja',
    icon: 'icons/apps/nostrudel.png', // a copy of Google's favicon for nostrudel.ninja
    cat: 'social',
    desc: t('Power-user toolkit: communities, streams, wikis, badges — nearly every NIP in one place.'),
  },
  {
    name: 'Geyser',
    url: 'https://geyser.fund',
    domain: 'geyser.fund',
    cat: 'commerce',
    icon: 'icons/apps/geyser.svg', // a copy of https://geyser.fund/logo-brand.svg
    flush: true,
    desc: t('Crowdfunding for Bitcoin and Nostr projects, powered by Lightning contributions.'),
  },
  {
    name: 'Conduit Market',
    url: 'https://shop.conduit.market/',
    domain: 'shop.conduit.market',
    cat: 'commerce',
    icon: 'icons/apps/conduit-market.png',
    flush: true,
    desc: t('Discover products, shop directly from merchants, and pay with Lightning on Nostr.'),
  },
  {
    name: 'Conduit Merchant Portal',
    url: 'https://sell.conduit.market/',
    domain: 'sell.conduit.market',
    cat: 'commerce',
    icon: 'icons/apps/conduit-merchant.png',
    flush: true,
    desc: t('Publish products, manage orders and invoices, and message customers on Nostr.'),
  },
  {
    name: 'YakiHonne',
    url: 'https://yakihonne.com',
    domain: 'yakihonne.com',
    icon: 'icons/apps/yakihonne.png', // a copy of Google's favicon for yakihonne.com
    cat: 'social',
    desc: t('Articles, short notes, and curated content: a versatile client popular in the Global South.'),
  },
  {
    name: 'zap.stream',
    url: 'https://zap.stream',
    domain: 'zap.stream',
    icon: 'icons/apps/zap-stream.png', // a copy of Google's favicon for zap.stream
    cat: 'media',
    desc: t('Live streaming with real-time Lightning zaps: go live or tip streamers as you watch.'),
  },
  {
    name: 'Tunestr',
    url: 'https://tunestr.io',
    domain: 'tunestr.io',
    cat: 'media',
    icon: 'icons/apps/tunestr.webp', // a copy of https://tunestr.io/logo.png
    flush: true,
    desc: t('Live music streaming: independent artists get paid directly by fans, no middlemen.'),
  },
  {
    name: 'Shosho',
    url: 'https://shosho.live',
    domain: 'shosho.live',
    icon: 'icons/apps/shosho.png', // a copy of Google's favicon for shosho.live
    cat: 'media',
    desc: t('Go live from your camera and chat with friends: watch on the web or the mobile app.'),
  },
  {
    name: 'Nostr Nests',
    url: 'https://nostrnests.com',
    domain: 'nostrnests.com',
    icon: 'icons/apps/nostr-nests.png', // a copy of Google's favicon for nostrnests.com
    cat: 'media',
    desc: t('Audio rooms for chatting, debating, jamming, and micro-conferences over Nostr.'),
  },
  {
    name: 'Zap Cooking',
    url: 'https://zap.cooking',
    domain: 'zap.cooking',
    cat: 'social',
    icon: 'icons/apps/zapcooking.jpg',
    flush: true,
    desc: t('A food culture community and recipe app: share, discover, and zap great #nostrichefs.'),
  },
  {
    name: 'ContextVM',
    url: 'https://contextvm.org',
    domain: 'contextvm.org',
    icon: 'icons/apps/contextvm.jpg', // a copy of Google's favicon for contextvm.org
    cat: 'other',
    desc: t('Bridges Nostr and the Model Context Protocol (MCP): AI tooling over open relays.'),
  },
  {
    name: 'Wavlake',
    url: 'https://wavlake.com',
    domain: 'wavlake.com',
    cat: 'media',
    icon: 'icons/apps/wavlake.png', // a copy of https://wavlake.com/apple-touch-icon.png
    flush: true,
    desc: t('Music streaming where artists get paid directly: play, boost, and zap tracks over Lightning.'),
  },
  {
    name: 'WaveFunc Radio',
    url: 'https://wavefunc.live',
    domain: 'wavefunc.live',
    cat: 'media',
    icon: 'icons/apps/wavefunc-radio.png', // a copy of https://wavefunc.live/apple-touch-icon.png
    flush: true,
    desc: t('A decentralized internet radio directory and player: browse stations and tune in.'),
  },
  {
    name: 'Fountain',
    url: 'https://fountain.fm',
    domain: 'fountain.fm',
    icon: 'icons/apps/fountain.png', // a copy of Google's favicon for fountain.fm
    cat: 'media',
    desc: t('Podcast player with streaming payments: earn sats while you listen and tip your hosts.'),
  },
  {
    name: 'Boost Me Bitch',
    url: 'https://www.boostmebitch.com',
    domain: 'boostmebitch.com',
    cat: 'media',
    icon: 'icons/apps/boost-me-bitch.png', // a copy of https://www.boostmebitch.com/icons/icon-192.png
    flush: true,
    desc: t('A podcast boost station: search, listen, and boost Podcasting 2.0 shows over Lightning.'),
  },
  {
    name: 'Gamestr',
    url: 'https://gamestr.io',
    domain: 'gamestr.io',
    icon: 'icons/apps/gamestr.png', // a copy of Google's favicon for gamestr.io
    cat: 'gaming',
    desc: t('Decentralized gaming: play, earn sats, and own your scores on a censorship-resistant network.'),
  },
  {
    name: 'Words with Zaps',
    url: 'https://www.wordswithzaps.top',
    domain: 'wordswithzaps.top',
    icon: 'icons/apps/words-with-zaps.png', // a copy of Google's favicon for wordswithzaps.top
    cat: 'gaming',
    desc: t('A two-player word game with Lightning stakes: challenge friends and zap to win.'),
  },
  {
    name: 'Onosendai',
    url: 'https://www.onosendai.tech',
    domain: 'onosendai.tech',
    cat: 'gaming',
    // Their touch icon is an opaque square tile that fills its frame, so flush.
    icon: 'icons/apps/onosendai.png', // a copy of https://www.onosendai.tech/apple-touch-icon.png
    flush: true,
    desc: t('A 3D cyberspace mapped onto Earth: explore with your avatar, build, and hunt for treasure.'),
  },
  {
    name: 'NostrHub',
    url: 'https://nostrhub.io',
    domain: 'nostrhub.io',
    cat: 'tools',
    // Their apple-touch-icon is a transparent logo, not a full-bleed tile — its
    // corners sample at alpha 0 — so it takes the framed treatment rather than
    // flush, the same call as Circl.
    icon: 'icons/apps/nostrhub.png', // a copy of https://nostrhub.io/apple-touch-icon.png
    desc: t('Where developers draft and discuss NIPs, the open specs Nostr itself is built from.'),
  },
  {
    name: 'Mutable',
    url: 'https://mutable.top',
    domain: 'mutable.top',
    cat: 'tools',
    icon: 'icons/apps/mutable.svg',
    flush: true,
    desc: t('Manage your mute lists and check your privacy: see who mutes you and what your DMs expose.'),
  },
  {
    name: 'Plebs vs Zombies',
    url: 'https://plebsvszombies.cc',
    domain: 'plebsvszombies.cc',
    cat: 'tools',
    // The site's favicon is an SVG only, which the favicon service does not return, so it is bundled.
    icon: 'icons/apps/plebs-vs-zombies.svg',
    desc: t('A gamified Nostr follow manager: cull your zombie followers and keep your network alive.'),
  },
  {
    name: 'Divine',
    url: 'https://divine.video',
    domain: 'divine.video',
    cat: 'media',
    desc: t('Short-form looping videos on Nostr: discover and share clips with Lightning tipping built in.'),
    icon: 'icons/apps/divine.png', // a copy of https://divine.video/favicon.png
  },
  {
    name: 'nostube',
    url: 'https://nostu.be',
    domain: 'nostu.be',
    cat: 'media',
    // Their own nostube.svg, a play button on a transparent circle, so it takes the
    // framed treatment. Their apple-touch-icon puts the same circle on black.
    icon: 'icons/apps/nostube.svg', // a copy of https://nostu.be/nostube.svg
    desc: t('A YouTube-style video site on Nostr: watch and upload videos and shorts, with playlists and subscriptions.'),
  },
  {
    name: 'Zapstore',
    url: 'https://zapstore.dev',
    domain: 'zapstore.dev',
    cat: 'tools',
    logo: '<svg viewBox="0 0 19 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M18.8379 13.9711L8.84956 0.356086C8.30464 -0.386684 7.10438 0.128479 7.30103 1.02073L9.04686 8.94232C9.16268 9.46783 8.74887 9.96266 8.19641 9.9593L0.871032 9.91477C0.194934 9.91066 -0.223975 10.6293 0.126748 11.1916L7.69743 23.3297C7.99957 23.8141 7.73264 24.4447 7.16744 24.5816L5.40958 25.0076C4.70199 25.179 4.51727 26.0734 5.10186 26.4974L12.4572 31.8326C12.9554 32.194 13.6711 31.9411 13.8147 31.3529L15.8505 23.0152C16.0137 22.3465 15.3281 21.7801 14.6762 22.0452L13.0661 22.7001C12.5619 22.9052 11.991 22.6092 11.8849 22.0877L10.7521 16.5224C10.6486 16.014 11.038 15.5365 11.5704 15.5188L18.1639 15.2998C18.8529 15.2769 19.2383 14.517 18.8379 13.9711Z" fill="white"></path></svg>',
    desc: t('An open app store where apps are published by developers and curated by communities.'),
  },
  {
    name: 'Plebeian Market',
    url: 'https://plebeian.market',
    domain: 'plebeian.market',
    icon: 'icons/apps/plebeian-market.png', // a copy of Google's favicon for plebeian.market
    cat: 'commerce',
    desc: t('A peer-to-peer Nostr marketplace: buy and sell for Bitcoin, no middleman.'),
  },
  {
    name: 'SatsList',
    url: 'https://www.satslist.shop',
    domain: 'satslist.shop',
    cat: 'commerce',
    // Official mark, supplied by SatsList. Full-bleed dark tile, so it takes
    // flush rather than the velvet frame.
    icon: 'icons/apps/satslist.jpg',
    flush: true,
    desc: t('Bitcoin-only classifieds: post a listing and buy or sell over Lightning.'),
  },
  {
    name: 'Formstr',
    url: 'https://formstr.app',
    domain: 'formstr.app',
    icon: 'icons/apps/formstr.png', // a copy of Google's favicon for formstr.app
    cat: 'tools',
    desc: t('Create forms and surveys on Nostr: collect responses privately, with no central server.'),
  },
  {
    name: 'HiveTalk',
    url: 'https://hivetalk.org',
    domain: 'hivetalk.org',
    icon: 'icons/apps/hivetalk.png', // a copy of Google's favicon for hivetalk.org
    cat: 'media',
    desc: t('Free browser-based video meetings and rooms with Nostr sign-in and Lightning tipping.'),
  },
  {
    name: 'Ditto',
    url: 'https://ditto.pub',
    domain: 'ditto.pub',
    cat: 'social',
    // Their own logo.svg — a transparent purple mark, so it takes the framed
    // treatment rather than flush, same as Circl.
    icon: 'icons/apps/ditto.svg',
    desc: t('A playful, customizable social client with profile themes, games and an account switcher.'),
  },
  {
    name: 'Nostter',
    url: 'https://nostter.app',
    domain: 'nostter.app',
    cat: 'social',
    // Bundled rather than hotlinked: nostter.app is behind a bot check, and an icon
    // request that gets challenged renders as a broken card. Its own favicon.svg, whose
    // fill is pinned to the light one the mark itself specifies for dark backgrounds.
    // The file ships a prefers-color-scheme block, and inside an <img> that follows the
    // reader's OS rather than this tile, which is always dark velvet.
    icon: 'icons/apps/nostter.svg',
    desc: t('A fast, keyboard-friendly client with columns, search and a tidy reading view.'),
  },
  {
    name: 'Razr',
    url: 'https://razr.social',
    domain: 'razr.social',
    cat: 'social',
    // The apple-touch-icon, which fills its frame. /razr.svg is the other one it
    // declares, but razr.social answers 200 text/html on any unknown path, so an icon
    // URL here has to be one the site really serves. Both of these were checked by
    // content-type, not status.
    icon: 'icons/apps/razr.png', // a copy of https://razr.social/razr-icon-180.png
    flush: true,
    desc: t('Notes, groups, live streams and messages, with a clean reading view.'),
  },
  {
    name: 'Grimoire',
    url: 'https://grimoire.rocks',
    domain: 'grimoire.rocks',
    cat: 'tools',
    icon: 'icons/apps/grimoire.png', // a copy of https://grimoire.rocks/apple-touch-icon.png
    flush: true,
    desc: t('A command line for Nostr: open any event, query relays by filter, and read the NIPs.'),
  },
  {
    name: 'Jank',
    url: 'https://jank.army',
    domain: 'jank.army',
    cat: 'social',
    desc: t('A TweetDeck-style multi-column dashboard: follows, search, and notifications in one view.'),
    logo: `<svg viewBox="230 166 332 281" aria-hidden="true" style="color:var(--gold)"><path fill="currentColor" d="M554.5,269.9c-10.61-24.36-56.44-8.2-72.12-0.24c-15.68,7.96-45.35,29.91-54.27,20.02c-8.92-9.89,3.81-21.09,9.65-36.18c5.55-14.35,5.79-36.06,5.79-36.06c0-52.58-47.52-50.55-47.52-50.55s-47.52-2.04-47.52,50.55c0,0,0.24,21.71,5.79,36.06c5.83,15.09,18.57,26.29,9.65,36.18c-8.92,9.89-38.59-12.06-54.27-20.02s-61.51-24.12-72.12,0.24c-10.61,24.36-8.92,62.71,4.82,116.74c0,0,5.07,16.4,7.24,19.3c2.17,2.89,11.1,9.65,8.2-1.93c-2.89-11.58-16.76-101.55,10.01-107.34c0,0,2.53-0.42,4.7,1.09c0,0,7.6,2.41,7.24,15.92c-0.38,14.12-1.63,83.04,15.38,108.9c0,0,5.25,9.05,7.42-1.09c1.66-7.73-9.75-63.72,0.2-89.96c5.31-10.82,16.69-6.17,21-3.89l1.63,0.94c0.05,0.03,0.08,0.05,0.08,0.05l-0.01-0.01l0.02,0.01l-0.01,0c0,0,0.03,0.02,0.05,0.02l2.27,1.3c2.84,1.89,7.26,5.84,7.21,12.12c-1.51,33.64-2.45,95.9,10.98,99.32c0,0,4.7,4.34,3.98-13.39c-0.55-13.43-0.68-59.84,8.56-79.85l0,0.01c0,0,2.86-5.44,9.98-4.98l4.05,0.87l0.02,0.01c0,0,0.02,0,0.05,0.01l0.73,0.16c2.66,0.74,11.18,4.72,11.33,25.16c0.1,13.04,1.81,76.52,11.34,77.04c9.53-0.52,11.24-64,11.34-77.04c0.15-20.45,8.67-24.42,11.33-25.16l0.73-0.16c0.03,0,0.06-0.01,0.06-0.01l0.02-0.01l4.05-0.87c7.12-0.46,9.98,4.98,9.98,4.98l0-0.01c9.24,20.01,9.11,66.42,8.56,79.85c-0.72,17.73,3.98,13.39,3.98,13.39c13.43-3.42,12.49-65.68,10.98-99.32c-0.05-6.29,4.37-10.24,7.21-12.12l2.27-1.3c0.01-0.01,0.05-0.02,0.05-0.02l-0.01,0l0.02-0.01l-0.01,0.01c0,0,0.03-0.02,0.08-0.05l1.63-0.94c4.32-2.28,15.69-6.93,21,3.89c9.94,26.25-1.46,82.23,0.2,89.96c2.17,10.13,7.42,1.09,7.42,1.09c17.01-25.87,15.76-94.78,15.38-108.9c-0.36-13.51,7.24-15.92,7.24-15.92c2.17-1.51,4.7-1.09,4.7-1.09c26.77,5.79,12.9,95.76,10.01,107.34s6.03,4.82,8.2,1.93c2.17-2.89,7.24-19.3,7.24-19.3C563.43,332.61,565.12,294.26,554.5,269.9z"/></svg>`,
  },
  {
    name: 'NoorNote',
    url: 'https://noornote.app',
    domain: 'noornote.app',
    cat: 'social',
    icon: 'icons/apps/noornote.png', // a copy of https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://noornote.app/&size=256
    desc: t('A feature-rich client with guided onboarding and dozens of built-in addons to explore.'),
  },
  {
    name: 'MyNostrSpace',
    url: 'https://mynostrspace.com',
    domain: 'mynostrspace.com',
    icon: 'icons/apps/mynostrspace.jpg', // a copy of Google's favicon for mynostrspace.com
    cat: 'social',
    desc: t('A nostalgic, MySpace-style take on Nostr: a customizable profile page with your own theme.'),
  },
  {
    name: 'nostr.build',
    url: 'https://nostr.build',
    domain: 'nostr.build',
    icon: 'icons/apps/nostr-build.png', // a copy of Google's favicon for nostr.build
    cat: 'media',
    desc: t('Privacy-focused media hosting: upload images and video, with metadata stripped automatically.'),
    // A second link on the card, to the plans through a referral link that credits Sidecar's creator, and labeled so.
    // The same address as NB_PLANS_URL in composer-core.js and the link in help.html.
    extra: { url: 'https://getnb.me/4851-DF1E-A47B', label: t('Plans (referral link)') },
  },
  {
    name: 'Ghostr',
    url: 'https://ghostr.org',
    domain: 'ghostr.org',
    cat: 'tools',
    icon: 'icons/apps/ghostr.png', // a copy of https://ghostr.org/favicon/apple-touch-icon.png
    desc: t('Dead-simple post delegation: writers draft, publishers sign, with no scary key sharing.'),
  },
  {
    name: 'Listr',
    url: 'https://listr.lol',
    domain: 'listr.lol',
    icon: 'icons/apps/listr.png', // a copy of Google's favicon for listr.lol
    cat: 'tools',
    desc: t('Create, manage, and discover Nostr lists: follow packs, mute lists, and more.'),
  },
  {
    name: 'Stacker News',
    url: 'https://stacker.news',
    domain: 'stacker.news',
    icon: 'icons/apps/stacker-news.png', // a copy of Google's favicon for stacker.news
    cat: 'social',
    desc: t('A Hacker News-style forum where good posts earn Bitcoin — share links, discuss, get zapped.'),
  },
  {
    name: 'Shopstr',
    url: 'https://shopstr.market',
    domain: 'shopstr.market',
    icon: 'icons/apps/shopstr.png', // a copy of Google's favicon for shopstr.market
    cat: 'commerce',
    desc: t('A permissionless marketplace: buy and sell for Bitcoin over Lightning or Cashu, peer to peer.'),
  },
  {
    name: 'GratefulDay',
    url: 'https://gratefulday.space',
    domain: 'gratefulday.space',
    icon: 'icons/apps/gratefulday.png', // a copy of Google's favicon for gratefulday.space
    cat: 'other',
    desc: t('A daily gratitude journal: note what you’re thankful for and build a calendar of good days.'),
  },
  {
    name: 'Local Bitcoiners',
    url: 'https://localbitcoiners.com',
    domain: 'localbitcoiners.com',
    icon: 'icons/apps/local-bitcoiners.png', // a copy of Google's favicon for localbitcoiners.com
    cat: 'media',
    desc: t('A podcast about Bitcoin meetup culture: sign in with Nostr and boost episodes with sats.'),
  },
  {
    name: 'Club Orange',
    url: 'https://signup.cluborange.org/co/thedaniel',
    domain: 'cluborange.org',
    icon: 'icons/apps/club-orange.png', // a copy of Google's favicon for cluborange.org
    cat: 'other',
    desc: t('A location-based social network for Bitcoiners: a member club with Nostr sign-in.'),
  },
  // ---- additions ahead of 1.14 (#339) ----
  {
    name: 'Brainstorm',
    url: 'https://brainstorm.world',
    domain: 'brainstorm.world',
    cat: 'tools',
    // Their own favicon.svg — a filled rounded square, so it sits flush in the frame
    // rather than taking the velvet wrap.
    icon: 'icons/apps/brainstorm.svg', // a copy of https://brainstorm.world/favicon.svg
    flush: true,
    desc: t('Web of Trust for Nostr: trust scores built from your own connections, not an algorithm.'),
  },
  {
    name: 'nspam',
    url: 'https://nspam.utxo.one',
    domain: 'nspam.utxo.one',
    cat: 'tools',
    // The site has no favicon or touch icon, so this is its mascot, the purple ostrich, cut
    // square from its poster (https://nspam.utxo.one/nspam-ostriches-poster.jpg). Opaque, so flush.
    icon: 'icons/apps/nspam.png',
    flush: true,
    desc: t('Report reply-spam bots on Nostr and add their replies to a human-reviewed spam corpus.'),
  },
  {
    name: 'NymChat',
    url: 'https://nymchat.app',
    domain: 'nymchat.app',
    cat: 'messaging',
    // Nothing hotlinkable on the site (data-URI favicon, no apple-touch-icon, the
    // manifest 403s), so the launcher art is bundled like Circl's mark. The squared
    // icon is opaque and fills its frame — flush.
    icon: 'icons/apps/nym.png',
    flush: true,
    desc: t('Ephemeral chat over Nostr: geohash channels for people near you, and Bluetooth mesh offline.'),
  },
  {
    name: 'Staircase',
    url: 'https://staircase.chat',
    domain: 'staircase.chat',
    cat: 'messaging',
    // Their mark is a dark drawing on a transparent ground, lost on a dark tile, so it is
    // set on their page's paper color (#f8f6f0) as a square of its own, and flush.
    icon: 'icons/apps/staircase.png', // https://staircase.chat/assets/mark.webp on their paper color
    flush: true,
    desc: t('Private one-on-one and group chats only their members can read, with no phone number.'),
  },
  {
    name: 'Shakespeare',
    url: 'https://shakespeare.diy',
    domain: 'shakespeare.diy',
    cat: 'tools',
    // Serves a clean 192x192 PNG at a stable path; filled square, flush.
    icon: 'icons/apps/shakespeare.png', // a copy of https://shakespeare.diy/shakespeare-192x192.png
    flush: true,
    desc: t('Describe an app and it builds and publishes it to Nostr, in your browser. By Soapbox.'),
  },
  {
    name: 'Nostr Protocol Forum',
    url: 'https://nostr-proto.org',
    domain: 'nostr-proto.org',
    cat: 'social',
    // Transparent 256px mark, so it takes the framed treatment rather than flush.
    icon: 'icons/apps/nostr-protocol-forum.png', // a copy of https://nostr-proto.org/nostr-proto-logo.png
    desc: t('A forum about Nostr itself, with rooms for the protocol, relays, apps, and help.'),
  },
  {
    name: 'The Curious Pair',
    url: 'https://curiouspair.net',
    domain: 'curiouspair.net',
    cat: 'media',
    // A squared, opaque mark that fills its frame, so flush.
    icon: 'icons/apps/curious-pair.svg',
    flush: true,
    desc: t('A podcast library made by its listeners: request an episode and the hosts talk it through.'),
  },
  {
    name: 'Anagram',
    url: 'https://anagram.chat',
    domain: 'anagram.chat',
    cat: 'messaging',
    // Transparent mark, so it takes the framed treatment rather than flush.
    icon: 'icons/apps/anagram.png',
    desc: t('Private messaging and calls over Nostr.'),
  },
  {
    name: 'Nostr Vault',
    url: 'https://nostrvault.app',
    domain: 'nostrvault.app',
    cat: 'social',
    // An opaque dark square that fills its frame, so flush.
    icon: 'icons/apps/nostr-vault.png',
    flush: true,
    desc: t('A Nostr client built on your web of trust: each feed shows accounts your circle vouches for.'),
  },
  {
    name: 'Armada',
    url: 'https://armada.buzz/',
    domain: 'armada.buzz',
    cat: 'messaging',
    // A dark chip inset with margin, not a full-bleed square, so it takes the framed treatment.
    icon: 'icons/apps/armada.svg',
    desc: t('Open-source, encrypted Discord alternative: channels, voice and DMs, no host required.'),
  },
  {
    name: 'zapMeaCoffee',
    url: 'https://zapmeacoffee.com',
    domain: 'zapmeacoffee.com',
    cat: 'commerce',
    // Their mark on their own site: a dark outline bolt (Lucide's `zap`) on a yellow rounded
    // tile. Their favicon is the bolt alone in black, which disappears on a dark card, so the
    // tile is drawn too. It fills its frame, so flush.
    logo: `<svg viewBox="0 0 46 46" aria-hidden="true"><rect width="46" height="46" rx="10" fill="#e8bc5d"/><g transform="translate(12 12) scale(.92)" fill="none" stroke="#2a2620" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></g></svg>`,
    flush: true,
    desc: t('Accept Lightning tips from your supporters, with your Nostr profile and a Lightning address.'),
  },
  {
    name: 'Magic Internet Math',
    url: 'https://magicinternetmath.com',
    domain: 'magicinternetmath.com',
    cat: 'other',
    // Their logo with the wordmark cropped off, so the shape reads at icon size. An opaque dark
    // square that fills its frame, so flush.
    icon: 'icons/apps/magic-internet-math.png',
    flush: true,
    desc: t('Interactive math courses, from basic algebra to the cryptography behind the internet.'),
  },
  {
    name: 'Fanfares',
    url: 'https://fanfares.io',
    domain: 'fanfares.io',
    cat: 'commerce',
    // Their 180px touch icon: a rounded square with its own margin, so framed rather than flush.
    icon: 'icons/apps/fanfares.png', // a copy of https://fanfares.io/apple-touch-icon.png
    desc: t('Sell your content for bitcoin: publishing for the internet money era.'),
  },
  {
    name: 'Aqstr',
    url: 'https://aqstr.com',
    domain: 'aqstr.com',
    cat: 'commerce',
    // Their touch icon is a full-bleed rounded tile with no margin of its own, so flush.
    icon: 'icons/apps/aqstr.png', // a copy of https://aqstr.com/apple-touch-icon.png
    flush: true,
    desc: t('Complete social tasks and earn sats, or boost your own Nostr events.'),
  },
  {
    name: 'Scruplex',
    url: 'https://scruple.xyz',
    domain: 'scruple.xyz',
    cat: 'commerce',
    // Their own scruple.svg, a green circle on transparency, so it takes the framed treatment.
    icon: 'icons/apps/scruplex.svg', // a copy of https://scruple.xyz/assets/scruple.svg
    desc: t('Trade Scruple (XSL) for Bitcoin sats with limit orders, Lightning transfers, and Nostr sign-in.'),
  },
  {
    name: 'Inkan',
    url: 'https://www.inkan.cc',
    domain: 'inkan.cc',
    cat: 'social',
    // Their 192x192 PWA icon is an opaque dark square tile, so flush.
    icon: 'icons/apps/inkan.png', // a copy of https://www.inkan.cc/pwa-192x192.png
    flush: true,
    desc: t('A Nostr web client built around permanent identities, key rotation, and clean relay feeds.'),
  },
  {
    name: 'NostrFace',
    url: 'https://nostrface.co',
    domain: 'nostrface.co',
    cat: 'tools',
    // Their touch icon is an opaque dark square tile that fills its frame, so flush.
    icon: 'icons/apps/nostrface.png', // a copy of https://nostrface.co/apple-touch-icon.png
    flush: true,
    desc: t('An archive of open AI models and datasets indexed on Nostr relays, with no central server.'),
  },
  ];
}

// The key order is the category order, for the filter pills and the grid alike.
const CAT_ORDER = ['social', 'messaging', 'media', 'gaming', 'commerce', 'tools', 'other'];
function catLabels() {
  return {
    social: t('Social'),
    messaging: t('Messaging'),
    media: t('Media'),
    gaming: t('Gaming'),
    commerce: t('Commerce'),
    tools: t('Tools'),
    other: t('Other Stuff'),
  };
}

function faviconUrl(domain) {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
}

function renderCard(app, labels) {
  // A card is one link, unless it carries a second one: a link cannot hold another link, so
  // that card is a box whose Open link is stretched over the whole of it (welcome.css), with
  // the second link raised above that.
  const a = document.createElement(app.extra ? 'div' : 'a');
  a.className = app.extra ? 'card has-extra' : 'card';
  if (!app.extra) {
    a.href = app.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  a.dataset.cat = app.cat;
  // What a typed word is looked for in: the name, the address, the description and the category.
  a.dataset.search = [app.name, app.domain, app.desc, labels[app.cat]].join(' ').toLowerCase();

  const faviconWrap = document.createElement('div');
  faviconWrap.className = 'favicon-wrap' + (app.flush ? ' flush' : '');

  if (app.logo) {
    faviconWrap.innerHTML = app.logo;
  } else {
    const img = document.createElement('img');
    img.src = app.icon || faviconUrl(app.domain);
    img.alt = app.name;
    img.width = 32;
    img.height = 32;

    const fallback = document.createElement('span');
    fallback.className = 'favicon-fallback';
    fallback.textContent = app.name[0];
    fallback.style.display = 'none';

    img.onerror = () => {
      img.style.display = 'none';
      fallback.style.display = '';
    };

    faviconWrap.appendChild(img);
    faviconWrap.appendChild(fallback);
  }

  const nameEl = document.createElement('div');
  nameEl.className = 'card-name';
  nameEl.textContent = app.name;

  const urlEl = document.createElement('div');
  urlEl.className = 'card-url';
  urlEl.textContent = app.domain;

  const nameGroup = document.createElement('div');
  nameGroup.appendChild(nameEl);
  nameGroup.appendChild(urlEl);

  const top = document.createElement('div');
  top.className = 'card-top';
  top.appendChild(faviconWrap);
  top.appendChild(nameGroup);

  const badge = document.createElement('span');
  badge.className = `cat-badge cat-${app.cat}`;
  badge.textContent = labels[app.cat];

  const desc = document.createElement('p');
  desc.className = 'card-desc';
  desc.textContent = app.desc;

  const cta = document.createElement('div');
  cta.className = 'card-cta';
  if (app.extra) {
    const open = document.createElement('a');
    open.className = 'card-open';
    open.href = app.url;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = t('Open →');
    const extra = document.createElement('a');
    extra.className = 'card-extra';
    extra.href = app.extra.url;
    extra.target = '_blank';
    extra.rel = 'noopener noreferrer';
    extra.textContent = app.extra.label;
    cta.append(open, extra);
  } else {
    cta.textContent = t('Open →');
  }

  a.appendChild(top);
  a.appendChild(badge);
  a.appendChild(desc);
  a.appendChild(cta);

  return a;
}

// The footer tips carry links, so each is one translated sentence with the link placed
// by fill() wherever the language puts it.
function footerLink(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = text;
  return a;
}
function renderFooterTips() {
  const start = document.getElementById('tip-start');
  if (start) {
    start.replaceChildren(...I18N.fill(t('New to Nostr? {{link}} is a good place to start.'),
      { link: footerLink('https://nostr.how', 'nostr.how') }));
  }
  const more = document.getElementById('tip-more');
  if (more) {
    more.replaceChildren(...I18N.fill(t('Find more apps at {{first}} and {{second}}.'), {
      first: footerLink('https://nostrapps.com', 'nostrapps.com'),
      second: footerLink('https://nostr.net/', 'nostr.net'),
    }));
  }
}

const grid = document.getElementById('grid');

function renderGrid() {
  const labels = catLabels();
  // Group cards by category in the same order as the filter pills, then alphabetically
  // by name within each category.
  const sorted = apps().sort((a, b) =>
    (CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat)) || a.name.localeCompare(b.name)
  );
  sorted.forEach(app => grid.appendChild(renderCard(app, labels)));

  // THE OPEN SLOT, always last and always shown. It is an invitation rather than an
  // entry, so it carries no category and the filter below skips it: under Gaming, where
  // there are two apps and a lot of empty grid, it is more apt than it is under All, not
  // less. Same idea as the "Your project here" row CLINK keeps at the foot of its
  // ecosystem table, and it points at the same place the footer tip does.
  const slot = document.createElement('a');
  slot.className = 'card app-slot';
  // Straight to the app form rather than the issue tracker, so a suggestion arrives
  // with the questions already asked: NIP-07 sign-in, NWC, category, icon. Those are
  // the ones that otherwise get answered by reading somebody else's bundled JS.
  slot.href = 'https://github.com/dmnyc/sidecar/issues/new?template=app-suggestion.yml';
  slot.target = '_blank';
  slot.rel = 'noopener';
  const slotName = document.createElement('div');
  slotName.className = 'app-slot-name';
  slotName.textContent = t('Your app could be here');
  const slotCta = document.createElement('div');
  slotCta.className = 'card-cta';
  slotCta.textContent = t('Suggest an app →');
  slot.appendChild(slotName);
  slot.appendChild(slotCta);
  grid.appendChild(slot);
  // Re-measured whenever the grid's width changes (columns, a long translation).
  // Width only: the slot's own height changes the grid's, and reacting to that would loop.
  let gridWidth = 0;
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver((entries) => {
      const w = Math.round(entries[0].contentRect.width);
      if (w !== gridWidth) { gridWidth = w; sizeSlot(); }
    }).observe(grid);
  }
  sizeSlot();
}


(async () => {
  await I18N.ready;
  I18N.applyDom();
  renderGrid();
  renderFooterTips();
})();

// Category filter and word search, applied together. Every typed word has to appear somewhere in
// a card (name, address, description, category), in any order and any case.
let activeCat = 'all';
let searchWords = [];
function cardMatches(card, cat, words) {
  if (cat !== 'all' && card.dataset.cat !== cat) return false;
  const text = card.dataset.search || '';
  return words.every(word => text.includes(word));
}
// THE OPEN SLOT IS AS TALL AS AN APP CARD WHEREVER IT LANDS. On a row with app cards the
// grid stretches it to match them; on a row of its own it shrank to its two lines and read
// as a leftover rather than a place. So, alone on its row, it takes the height of the row
// above. Measured rather than set in CSS: `grid-auto-rows: 1fr` would also even out every
// row of app cards, and a fixed height would drift from the card's as the card changes.
function sizeSlot() {
  const slot = document.querySelector('.grid .app-slot');
  if (!slot) return;
  slot.style.minHeight = '';
  const cards = [...document.querySelectorAll('.grid .card:not(.app-slot)')].filter(c => c.getClientRects().length);
  if (!cards.length) return;
  const top = slot.getBoundingClientRect().top;
  if (cards.some(c => Math.abs(c.getBoundingClientRect().top - top) < 1)) return; // shares its row
  const above = cards.filter(c => c.getBoundingClientRect().top < top);
  const last = above.length ? above[above.length - 1] : null;
  if (last) slot.style.minHeight = last.getBoundingClientRect().height + 'px';
}

function applyFilters() {
  let shown = 0;
  // :not(.app-slot) so the open slot survives every filter. It has no data-cat, so
  // without this it would vanish the moment anything but All was picked.
  document.querySelectorAll('.card:not(.app-slot)').forEach(card => {
    const match = cardMatches(card, activeCat, searchWords);
    card.classList.toggle('hidden-cat', !match);
    if (match) shown++;
  });
  const none = document.getElementById('no-match');
  if (none) {
    none.hidden = shown > 0;
    none.textContent = shown > 0 ? '' : t('No apps match “{{query}}”. Try fewer words, or a different category.', { query: searchWords.join(' ') });
  }
  sizeSlot();
}
document.getElementById('filters').addEventListener('click', e => {
  const btn = e.target.closest('.filter-btn');
  if (!btn) return;
  activeCat = btn.dataset.cat;
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  applyFilters();
});
const searchBox = document.getElementById('search');
if (searchBox) {
  searchBox.addEventListener('input', () => {
    searchWords = searchBox.value.toLowerCase().split(/\s+/).filter(Boolean);
    applyFilters();
  });
  searchBox.addEventListener('keydown', e => {
    if (e.key === 'Escape' && searchBox.value) { searchBox.value = ''; searchWords = []; applyFilters(); }
  });
}

// First-run nudge: if the panel isn't open yet, show a strip at the top of the
// page telling the user to pin Sidecar. It shows at most once — closing it or
// reloading keeps it gone (a "seen" flag is persisted to chrome.storage.local).
// Also hides itself if the panel connects.
//
// This used to float at the top-right with an arrow pointing at Chrome's
// Extensions menu. Every other browser puts that control somewhere else, so the
// arrow pointed at empty chrome — and the copy said "side panel", which is the
// Chrome name for it. Now it sits in the page (no geometry to get wrong) and
// names the surface the current browser actually has.
(function toolbarNudge() {
  if (!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage && chrome.storage && chrome.storage.local)) return;
  const SEEN_KEY = 'welcomeNudgeSeen';
  let dismissed = false;
  let poll = null;

  const gate = document.getElementById('open-pin-gate');
  if (!gate) return;

  // Firefox exposes sidebarAction and calls it a sidebar; Chrome has side_panel.
  // Same test background.js uses to decide how to open the thing.
  const isSidebar = typeof browser !== 'undefined' && !!browser.sidebarAction;
  const surface = document.getElementById('open-pin-body');
  // A whole sentence per browser rather than one word swapped in: the word for the
  // surface can change the sentence around it in another language. Set after the
  // language loads, since this runs before it does.
  if (surface) {
    I18N.ready.then(() => {
      surface.textContent = isSidebar
        ? t('Open the Extensions menu (the puzzle-piece icon) in your browser toolbar, pin Sidecar, then click it to open the sidebar.')
        : t('Open the Extensions menu (the puzzle-piece icon) in your browser toolbar, pin Sidecar, then click it to open the side panel.');
    });
  }

  function stop() { if (poll) { clearInterval(poll); poll = null; } }
  function hide() { gate.hidden = true; }

  function show() {
    if (dismissed || !gate.hidden) return;
    gate.hidden = false;
    // Shown once — don't bring it back on reload.
    try { chrome.storage.local.set({ [SEEN_KEY]: true }); } catch (_) {}
  }

  const x = document.getElementById('open-pin-x');
  if (x) x.addEventListener('click', () => { dismissed = true; stop(); hide(); });

  function check() {
    if (dismissed) return;
    try {
      chrome.runtime.sendMessage({ type: 'SIDECAR_PANEL_OPEN' }, (resp) => {
        if (chrome.runtime.lastError) return; // SW not ready — retry on next poll
        if (resp && resp.open) { hide(); stop(); }
        else show();
      });
    } catch (_) {}
  }

  chrome.storage.local.get(SEEN_KEY, (r) => {
    if (!chrome.runtime.lastError && r && r[SEEN_KEY]) return; // already shown before — stay gone
    check();
    poll = setInterval(check, 2500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  });
})();

// ---- host-permission gate (Firefox can decline site access at install) ----
// Firefox MV3 shows https://*/* as an install-prompt checkbox; a user who
// unchecks it lands here with a signer no site can see. Surface that and offer
// the one-click grant. On Chrome host_permissions are granted at install, so
// contains() is true and the gate never appears.
(function () {
  'use strict';
  const gate = document.getElementById('perm-gate');
  const btn = document.getElementById('perm-grant-btn');
  if (!gate || !btn) return;
  // browser.* is promise-based on Firefox; chrome.* is promise-capable on Chrome MV3.
  const API = (typeof browser !== 'undefined' && browser.permissions)
    ? browser.permissions
    : (typeof chrome !== 'undefined' ? chrome.permissions : null);
  if (!API || !API.contains) return; // fail open: gate stays hidden
  const ORIGINS = { origins: ['https://*/*'] };
  const sync = () => {
    API.contains(ORIGINS).then((ok) => { gate.hidden = !!ok; }).catch(() => {});
  };
  btn.addEventListener('click', () => {
    // request() must run inside the click gesture — no awaits before it.
    API.request(ORIGINS).then(sync).catch(() => {});
  });
  if (API.onAdded) API.onAdded.addListener(sync);
  if (API.onRemoved) API.onRemoved.addListener(sync);
  sync();
})();
