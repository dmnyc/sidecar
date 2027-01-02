// Sidecar — the people whose profiles were opened lately in the panel (isolated module).
//
// Someone you just looked at can be tagged, or found again, by typing their name, whoever they
// are: a search relay may not know them, and may not answer. Kept per account, on this device, in
// the browser's session storage, so it is gone when the browser closes; the background clears it
// with the account or with everything (forgetRecentPeople). Every page that draws a list of people
// loads this file, so each holds the same list and hears a change to it.

(function () {
  'use strict';

  const PREFIX = 'sidecar_recent_people:';
  const MAX = 50;
  const byAccount = new Map();
  const store = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session ? chrome.storage.session : null;
  const keep = (key, list) => byAccount.set(key.slice(PREFIX.length), Array.isArray(list) ? list : []);

  if (store) {
    store.get(null, (got) => {
      for (const key of Object.keys(got || {})) {
        if (key.startsWith(PREFIX) && !byAccount.has(key.slice(PREFIX.length))) keep(key, got[key]);
      }
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'session') return;
      for (const key of Object.keys(changes)) if (key.startsWith(PREFIX)) keep(key, changes[key].newValue);
    });
  }

  // [{ pubkey, name, picture, aka, nip05 }], the latest first: the shape a follow has in a list.
  function list(account) { return byAccount.get(account) || []; }

  // `meta` is the profile's own content. Someone with no name is not kept: there is nothing to type.
  function remember(account, pubkey, meta) {
    if (!store || !account || !pubkey || account === pubkey || !meta || typeof meta !== 'object') return;
    const name = [meta.display_name, meta.displayName, meta.name].find((v) => typeof v === 'string' && v.trim());
    if (!name) return;
    const SC = self.SidecarCore;
    const person = {
      pubkey,
      name: name.trim().slice(0, 80),
      picture: typeof meta.picture === 'string' && meta.picture.length <= 2048 ? meta.picture : null,
      aka: SC.personAka(meta),
      nip05: SC.personNip05(meta),
    };
    const next = [person, ...list(account).filter((c) => c.pubkey !== pubkey)].slice(0, MAX);
    byAccount.set(account, next);
    store.set({ [PREFIX + account]: next }, () => void chrome.runtime.lastError);
  }

  self.SidecarRecentPeople = { list, remember };
})();
