'use strict';

// REPLY AND REPOST LIGHT UP IN THE BELL, as the heart and the bolt do. Once you have replied
// to a note its reply button is lit, and once you have reposted or quoted it its repost
// button is, including replies and reposts sent from another client or before this session,
// which the bell asks the relays about, from your write relays as well as Sidecar's. Against
// the real extension: Bea, Cal and Dan each reply to a note of yours; you replied to Bea's
// from elsewhere, reposted Cal's and quoted Dan's. A note that only mentions Cal's reply is
// not a reply to it. A lit button has a ground of its own, not only a color, since the
// theme's gold can sit close to the resting icon's. Then Repost from the row lights at once.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep, _internals } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

const lit = (x) => x.evaluate(`[...document.querySelectorAll('#modal .notif-item')].filter((r) => /Reply from (Bea|Cal|Dan|Eve)/.test(r.textContent)).map((r) => ({
  who: r.textContent.match(/Reply from (Bea|Cal|Dan|Eve)/)[1],
  reply: !!r.querySelector('.notif-act.replied'),
  repost: !!r.querySelector('.notif-act.reposted'),
})).sort((p, q) => p.who.localeCompare(q.who))`);

test('your replies, reposts and quotes light their buttons in the bell, wherever they were sent from', opts, async (t) => {
  _internals.SK.eve = _internals.SK.eve || '7e'.repeat(32);
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  const b = await _internals.startRelay();
  try {
    const nt = _internals.nostrTools();
    const now = Math.floor(Date.now() / 1000);
    const eve = nt.pubkey('eve');
    x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea], ['p', x.cal], ['p', x.dan], ['p', eve]], content: '' }, 'me');
    for (const [who, name] of [['bea', 'Bea'], ['cal', 'Cal'], ['dan', 'Dan'], ['eve', 'Eve']]) {
      x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name }) }, who);
    }
    x.put({ kind: 10002, created_at: now - 9000, tags: [['r', x.relay.url, 'read'], ['r', b.url, 'write']], content: '' }, 'me');
    const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
    const reply = (who, ago) => x.put({ kind: 1, created_at: now - ago, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'Reply from ' + who[0].toUpperCase() + who.slice(1) }, who);
    const fromBea = reply('bea', 600), fromCal = reply('cal', 500), fromDan = reply('dan', 400);
    reply('eve', 350);
    // Your reply to Bea's, sent from another client to your write relay only.
    b.events.push(nt.sign({ kind: 1, created_at: now - 300, tags: [['e', mine.id, '', 'root'], ['e', fromBea.id, '', 'reply'], ['p', x.bea]], content: 'Thanks Bea' }, 'me'));
    // Your repost of Cal's, and a note of yours that only mentions it, which is not a reply.
    x.put({ kind: 6, created_at: now - 250, tags: [['e', fromCal.id, ''], ['p', x.cal]], content: JSON.stringify(fromCal) }, 'me');
    x.put({ kind: 1, created_at: now - 240, tags: [['e', fromCal.id, '', 'mention']], content: 'see this' }, 'me');
    // Your quote of Dan's.
    b.events.push(nt.sign({ kind: 1, created_at: now - 200, tags: [['q', fromDan.id], ['p', x.dan]], content: 'Look at Dan’s' }, 'me'));
    await x.reload();

    let seen = null;
    for (let i = 0; i < 20; i++) {
      await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
      await sleep(1500);
      const rows = await lit(x);
      if (rows.length === 4) {
        await x.waitFor(`document.querySelectorAll('#modal .notif-act.replied, #modal .notif-act.reposted').length >= 3`, 12000).catch(() => {});
        seen = await lit(x);
        break;
      }
      await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`);
      await sleep(800);
    }
    assert.deepEqual(seen, [
      { who: 'Bea', reply: true, repost: false },
      { who: 'Cal', reply: false, repost: true },
      { who: 'Dan', reply: false, repost: true },
      { who: 'Eve', reply: false, repost: false },
    ], 'a reply, repost or quote of yours is not shown on its note, or a mention is taken for a reply');

    // Lit is more than a color: a lit button has a ground of its own, which one at rest does not.
    await sleep(300);
    const grounds = await x.evaluate(`(() => {
      const bg = (sel) => getComputedStyle(document.querySelector('#modal ' + sel)).backgroundColor;
      const eve = [...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes('Reply from Eve'));
      return { replied: bg('.notif-act.replied'), reposted: bg('.notif-act.reposted'), rest: getComputedStyle(eve.querySelector('.notif-act[data-reply-note]')).backgroundColor };
    })()`);
    assert.equal(grounds.rest, 'rgba(0, 0, 0, 0)', 'a button at rest has a ground');
    assert.notEqual(grounds.replied, grounds.rest, 'a lit reply looks like one at rest but for its color');
    assert.notEqual(grounds.reposted, grounds.rest, 'a lit repost looks like one at rest but for its color');

    // Reposting from the row lights its button straight away.
    await x.evaluate(`(() => {
      const row = [...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes('Reply from Eve'));
      row.querySelector('.notif-act[data-repost-note]').click();
      row.querySelector('.notif-repost-choice').click();
    })()`);
    await x.waitFor(`(() => { const row = [...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes('Reply from Eve')); return !!row.querySelector('.notif-act.reposted'); })()`, 10000);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); b.close(); }
});
