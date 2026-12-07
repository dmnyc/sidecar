'use strict';

// THE BELL'S BUTTONS POP AS THEY FIRST LIGHT. Reacting, reposting or replying from the bell
// gives the button a small motion as it lights (the bolt has its zap burst already). Only an
// answer sent from the panel does it, and only from dark to lit: a button lit from the
// relays just shows its state. A reply goes out from the composer with the bell's sheet
// closed, so its pop comes when the sheet is drawn again. Reduce motion leaves it out.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startExtension, CHROME, sleep } = require('./helpers/real-extension');

const opts = { skip: CHROME ? false : 'no Chrome found', timeout: 180000 };

// Every lit class seen on a popping button, recorded as it happens: a pop is over in half a
// second, too quick to catch by looking afterwards.
const WATCH = `(() => {
  window.__pops = [];
  const seen = () => document.querySelectorAll('.notif-act.lit-pop').forEach((b) => {
    const what = ['reacted', 'replied', 'reposted'].find((c) => b.classList.contains(c));
    const svg = b.querySelector('svg');
    const anim = svg ? svg.getAnimations().map((a) => a.animationName).join() : '';
    const row = b.closest('.notif-item');
    const who = row ? (row.textContent.match(/Reply from (Bea|Cal|Dan)/) || [])[1] : '';
    const k = who + ':' + what + ':' + anim;
    if (!window.__pops.includes(k)) window.__pops.push(k);
  });
  new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  return true;
})()`;
const pops = (x) => x.evaluate(`window.__pops.slice().sort()`);
const row = (who) => `[...document.querySelectorAll('#modal .notif-item')].find((r) => r.textContent.includes('Reply from ${who}'))`;

async function openBell(x, n) {
  for (let i = 0; i < 20; i++) {
    await x.evaluate(`document.getElementById('notif-bell-btn').click()`);
    await sleep(1500);
    const rows = await x.evaluate(`[...document.querySelectorAll('#modal .notif-item')].filter((r) => /Reply from/.test(r.textContent)).length`);
    if (rows >= n) return;
    await x.evaluate(`(() => { const m = document.querySelector('#modal .modal-x'); if (m) m.click(); })()`);
    await sleep(800);
  }
  throw new Error('the bell never showed its rows');
}

function seed(x) {
  const now = Math.floor(Date.now() / 1000);
  x.put({ kind: 3, created_at: now - 9000, tags: [['p', x.bea], ['p', x.cal], ['p', x.dan]], content: '' }, 'me');
  for (const [who, name] of [['bea', 'Bea'], ['cal', 'Cal'], ['dan', 'Dan']]) {
    x.put({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name }) }, who);
  }
  const mine = x.put({ kind: 1, created_at: now - 7200, tags: [], content: 'A note of mine' }, 'me');
  const reply = (who, ago) => x.put({ kind: 1, created_at: now - ago, tags: [['e', mine.id, '', 'root'], ['p', x.me]], content: 'Reply from ' + who[0].toUpperCase() + who.slice(1) }, who);
  const fromBea = reply('bea', 600);
  reply('cal', 500);
  reply('dan', 400);
  // Bea's is reposted already, from another client: lit from the relays, so no pop.
  x.put({ kind: 6, created_at: now - 250, tags: [['e', fromBea.id, ''], ['p', x.bea]], content: JSON.stringify(fromBea) }, 'me');
}

test('react, repost and reply from the bell pop their buttons as they light; one lit from the relays does not', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    seed(x);
    await x.reload();
    await x.evaluate(WATCH);
    await openBell(x, 3);
    await x.waitFor(`!!${row('Bea')}.querySelector('.notif-act.reposted')`, 12000);
    await sleep(600);
    assert.deepEqual(await pops(x), [], 'a button lit from the relays popped');

    // Repost Cal's from the row.
    await x.evaluate(`(() => { const r = ${row('Cal')}; r.querySelector('.notif-act[data-repost-note]').click(); r.querySelector('.notif-repost-choice').click(); })()`);
    await x.waitFor(`!!${row('Cal')}.querySelector('.notif-act.reposted')`, 10000);
    // React to Dan's, from the picker's quick row.
    await x.evaluate(`${row('Dan')}.querySelector('.notif-act[data-react-note]').click()`);
    await x.waitFor(`!!document.querySelector('.emoji-quick-cell')`, 10000);
    await x.evaluate(`document.querySelector('.emoji-quick-cell').click()`);
    await x.waitFor(`!!${row('Dan')}.querySelector('.notif-act.reacted')`, 10000);
    await sleep(300);
    assert.deepEqual(await pops(x), ['Cal:reposted:lit-pop-turn', 'Dan:reacted:lit-pop-beat']);

    // A second reaction to a heart already lit does not pop it again.
    await x.waitFor(`!document.querySelector('.notif-act.lit-pop')`, 5000); // the pop is taken off again
    await x.evaluate(`window.__pops.length = 0`);
    await x.evaluate(`${row('Dan')}.querySelector('.notif-act[data-react-note]').click()`);
    await x.waitFor(`!!document.querySelector('.emoji-quick-cell')`, 10000);
    await x.evaluate(`document.querySelectorAll('.emoji-quick-cell')[1].click()`);
    await sleep(1500);
    assert.deepEqual(await pops(x), [], 'a lit heart popped again');

    // Reply to Bea's: the composer takes the sheet's place, and the pop comes when it is back.
    await x.evaluate(`${row('Bea')}.querySelector('.notif-act[data-reply-note]').click()`);
    await x.waitFor(`!!document.querySelector('#modal .compose-editor')`, 10000);
    await sleep(500);
    await x.evaluate(`(() => { const ed = document.querySelector('#modal .compose-editor'); ed.focus(); ed.textContent = 'Thanks Bea'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    await x.evaluate(`document.querySelector('#modal .actions .primary').click()`);
    await x.waitFor(`[...document.querySelectorAll('#modal button')].some((b) => b.textContent === 'Post now')`, 10000);
    await x.evaluate(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Post now').click()`);
    await x.waitFor(`(() => { const r = ${row('Bea')}; return !!(r && r.querySelector('.notif-act.replied')); })()`, 20000);
    await sleep(300);
    assert.deepEqual(await pops(x), ['Bea:replied:lit-pop-hop']);
    assert.deepEqual(x.errors, []);
  } finally { x.close(); }
});

test('with reduce motion, a button lights without the pop', opts, async (t) => {
  let x;
  try { x = await startExtension(); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    seed(x);
    await x.reload();
    await x.evaluate(`document.documentElement.classList.add('reduce-balance-motion')`);
    await x.evaluate(WATCH);
    await openBell(x, 3);
    await x.evaluate(`(() => { const r = ${row('Cal')}; r.querySelector('.notif-act[data-repost-note]').click(); r.querySelector('.notif-repost-choice').click(); })()`);
    await x.waitFor(`!!${row('Cal')}.querySelector('.notif-act.reposted')`, 10000);
    await sleep(300);
    assert.deepEqual(await pops(x), ['Cal:reposted:'], 'the repost arrows turned with reduce motion on');
  } finally { x.close(); }
});

test('while a reaction or repost is sent the button pulses and cannot be tapped, and a refused one goes back to dark', opts, async (t) => {
  // The relay answers reactions and reposts slowly, or refuses them, as the test says.
  let mode = 'slow';
  const okFor = (ev) => (ev.kind === 7 || ev.kind === 6 ? (mode === 'refuse' ? { ok: false, delayMs: 600 } : { delayMs: 1500 }) : null);
  let x;
  try { x = await startExtension({ relayOptions: { okFor } }); } catch (e) { if (e.skip) return t.skip(e.message); throw e; }
  try {
    seed(x);
    await x.reload();
    await openBell(x, 3);
    const btn = (who, attr) => `${row(who)}.querySelector('.notif-act[${attr}]')`;
    const look = (sel) => x.evaluate(`(() => { const b = ${sel}; return { sending: b.classList.contains('sending'), disabled: b.disabled, busy: b.getAttribute('aria-busy'), lit: b.classList.contains('reacted') || b.classList.contains('reposted'), anim: getComputedStyle(b).animationName }; })()`);

    // A reaction, slow to be accepted: pulsing and inert while it is out, then lit.
    await x.evaluate(`${btn('Dan', 'data-react-note')}.click()`);
    await x.waitFor(`!!document.querySelector('.emoji-quick-cell')`, 10000);
    await x.evaluate(`document.querySelector('.emoji-quick-cell').click()`);
    await sleep(300);
    assert.deepEqual(await look(btn('Dan', 'data-react-note')), { sending: true, disabled: true, busy: 'true', lit: false, anim: 'balance-pulse' }, 'the heart says nothing while the reaction is out');
    await x.waitFor(`${btn('Dan', 'data-react-note')}.classList.contains('reacted')`, 10000);
    assert.deepEqual(await look(btn('Dan', 'data-react-note')), { sending: false, disabled: false, busy: null, lit: true, anim: 'none' });

    // A repost, slow too.
    await x.evaluate(`(() => { const r = ${row('Cal')}; r.querySelector('.notif-act[data-repost-note]').click(); r.querySelector('.notif-repost-choice').click(); })()`);
    await sleep(300);
    assert.equal((await look(btn('Cal', 'data-repost-note'))).sending, true, 'the repost button says nothing while the repost is out');
    await x.waitFor(`${btn('Cal', 'data-repost-note')}.classList.contains('reposted')`, 10000);
    assert.equal((await look(btn('Cal', 'data-repost-note'))).sending, false);

    // Refused: back to dark and tappable, not lit.
    mode = 'refuse';
    await x.evaluate(`(() => { const r = ${row('Bea')}; r.querySelector('.notif-act[data-react-note]').click(); return 1; })()`);
    await x.waitFor(`!!document.querySelector('.emoji-quick-cell')`, 10000);
    await x.evaluate(`document.querySelector('.emoji-quick-cell').click()`);
    await sleep(200);
    assert.equal((await look(btn('Bea', 'data-react-note'))).sending, true);
    await x.waitFor(`!${btn('Bea', 'data-react-note')}.classList.contains('sending')`, 30000);
    assert.deepEqual(await look(btn('Bea', 'data-react-note')), { sending: false, disabled: false, busy: null, lit: false, anim: 'none' }, 'a refused reaction left the heart lit or stuck');
  } finally { x.close(); }
});
