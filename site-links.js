'use strict';

// What the extension opens on sidecar.top. The Nostr apps and wallets lists live there, one copy for Sidecar and Coaster. The
// address carries the language chosen here, so a list opens in the language of the panel that
// sent you, and nothing else.
(function (root) {
  const listUrl = (list) => {
    const { lang } = root.SidecarI18n;
    // en-XA and en-XB are the developer's test languages: the site has neither.
    return `https://sidecar.top/${list}?lang=${/^en-X/.test(lang) ? 'en' : lang}`;
  };
  // What changed in one version. The site shows the latest and folds the rest under their numbers.
  const releaseUrl = (version) => 'https://sidecar.top/releases#v' + version;
  root.SidecarSite = { listUrl, releaseUrl };

  // A page's own links, marked data-site-list, work before the language is known and without
  // this file; then they carry the language.
  const mark = () => {
    for (const a of root.document.querySelectorAll('a[data-site-list]')) a.href = listUrl(a.dataset.siteList);
  };
  if (root.document) root.SidecarI18n.ready.then(mark, mark);
})(self);
