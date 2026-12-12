'use strict';
/**
 * PR 3C-2 "Feed de marcos na liga": Placar | Marcos tabs, opt-in, the fire reaction, owner-only
 * member removal, offline / capability / Telegram gates and DOM safety. Synthetic data only.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, slide } = require('./app_harness');

const LID = 'a'.repeat(32);
const EVIL = '<img src=x onerror=alert(1)>';
const EMPTY = 'Os marcos aparecem aqui quando alguém compartilhar.';
const dayInSaoPaulo = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(ms));
const TODAY = dayInSaoPaulo(Date.now());
const YESTERDAY = dayInSaoPaulo(Date.now() - 86400000);

async function flush(turns = 16) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const CATALOG = Object.assign({}, SAMPLE, { view: '', sessions: [], plan: [], next: '', today: TODAY });

const member = (slug, name, extra = {}) => Object.assign({
  rank: 1, displayName: name, slug, isMe: false, role: 'member', totalPoints: 30,
  breakdown: {}, workoutsCount: 1, activeDays: 1, prCount: 0,
}, extra);

const detail = (role) => ({
  league: { id: LID, name: 'Liga dos Amigos', inviteCode: 'ABCD2345', role, memberCount: 2, createdAt: 1 },
  season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
  leaderboard: [
    member('luan', 'Luan', { isMe: true, role }),
    member('breno', 'Breno', { rank: 2 }),
  ],
});

const event = (slug, name, extra = {}) => Object.assign({
  key: `workout:${TODAY}`, slug, displayName: name, kind: 'workout', date: TODAY,
  label: 'treinou', fires: 0, mine: false,
}, extra);

const find = (root, text) => root.querySelectorAll('button').find((b) => b.textContent.trim() === text);

async function bootLeague({
  leagueFeed = true, role = 'owner', sharing = false, events = [], onLine = true, replies = {},
} = {}) {
  const calls = [];
  const navigator = { onLine, clipboard: { writeText: async () => {} } };
  const state = { sharing, events: events.map((e) => ({ ...e })), role, members: detail(role) };
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    const body = init && init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body, headers: (init && init.headers) || {} });
    const custom = replies[`${method} ${url}`];
    if (custom) return custom();
    if (url === '/api/capabilities') {
      return jsonRes(200, { authMode: 'multi', features: { plan: true, leagues: true, leagueFeed } });
    }
    if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog: CATALOG });
    if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
    if (url === '/api/leagues') return jsonRes(200, { leagues: [{ ...state.members.league, rank: 1, totalPoints: 30 }] });
    if (url === `/api/leagues/${LID}`) return jsonRes(200, state.members);
    if (url === `/api/leagues/${LID}/feed`) return jsonRes(200, { sharing: state.sharing, events: state.events });
    if (url === `/api/leagues/${LID}/feed/sharing`) {
      state.sharing = body.enabled;
      return jsonRes(200, { sharing: body.enabled });
    }
    if (url === `/api/leagues/${LID}/feed/reactions`) return jsonRes(200, { ok: true });
    if (url === `/api/leagues/${LID}/members/breno` && method === 'DELETE') {
      state.members = { ...state.members, leaderboard: state.members.leaderboard.slice(0, 1) };
      return jsonRes(200, { ok: true, removed: 'breno' });
    }
    return jsonRes(404, { error: 'not_found' });
  };
  const app = await boot({
    telegram: null,
    standalone: true,
    hash: '',
    storage: storageWith(),
    navigator,
    fetch,
    globals: (ctx) => {
      ctx.location.search = '?mode=standalone';
      return {
        ShapePhase5UI: require('../src/phase5-ui.js'),
        AbortController,
      };
    },
    scripts: ['league-social.js', 'phase6-ui.js'],
  });
  await flush();
  const doc = app.doc;
  const view = () => doc.getElementById('view');
  doc.getElementById('btn-leagues').click();
  await flush();
  view().querySelector('.p6-league-row-btn').click();
  await flush();
  const $ = (id) => doc.getElementById(id);
  const sent = (method, suffix) => calls.filter((c) => c.method === method && c.url === `/api/leagues/${LID}${suffix}`);
  const openFeed = async () => { $('lsoc-tab-feed').click(); await flush(); };
  return { app, doc, calls, view, $, sent, openFeed, state, navigator, text: () => view().textContent };
}

test('tabs Placar | Marcos: scoreboard by default, feed fetched only when opened', async () => {
  const p = await bootLeague();
  assert.equal(p.$('lsoc-tab-board').textContent, 'Placar');
  assert.equal(p.$('lsoc-tab-feed').textContent, 'Marcos');
  assert.equal(p.$('lsoc-tab-board').getAttribute('aria-selected'), 'true');
  assert.equal(p.sent('GET', '/feed').length, 0);
  assert.ok(p.view().querySelector('.p6-lb-list'));
  await p.openFeed();
  assert.equal(p.$('lsoc-tab-feed').getAttribute('aria-selected'), 'true');
  assert.equal(p.sent('GET', '/feed').length, 1);
  assert.equal(p.sent('GET', '/feed')[0].headers['X-Shape-Account'], 'luan');
  assert.equal(p.view().querySelector('.p6-lb-list'), null);
  p.$('lsoc-tab-board').click();
  assert.ok(p.view().querySelector('.p6-lb-list'));
});

test('opt-in is off by default: clear invite, then sharing on and off', async () => {
  const p = await bootLeague();
  await p.openFeed();
  assert.match(p.text(), /Seus marcos não aparecem para a liga\./);
  assert.match(p.text(), /Peso, calorias, cargas e notas ficam privados\./);
  assert.ok(p.text().includes(EMPTY));
  p.$('lsoc-share').click();
  await flush();
  assert.deepEqual(p.sent('PUT', '/feed/sharing')[0].body, { enabled: true });
  assert.doesNotMatch(p.text(), /Seus marcos não aparecem/);
  assert.equal(p.$('lsoc-share').textContent, 'Parar de compartilhar meus marcos');
  p.$('lsoc-share').click();
  await flush();
  assert.deepEqual(p.sent('PUT', '/feed/sharing')[1].body, { enabled: false });
  assert.match(p.text(), /Seus marcos não aparecem para a liga\./);
});

test('fire: aria-pressed and label, toggles with PUT/DELETE, none on my own event, names stay text', async () => {
  const p = await bootLeague({
    sharing: true,
    events: [event('breno', EVIL, { fires: 1 }), event('luan', 'Luan', { fires: 2, date: YESTERDAY, key: `workout:${YESTERDAY}` })],
  });
  await p.openFeed();
  assert.ok(p.text().includes(EVIL + ' treinou'), 'the name is plain text');
  assert.equal(p.view().querySelectorAll('img').length, 0);
  assert.match(p.text(), /Hoje/);
  assert.match(p.text(), /Ontem/);
  const buttons = p.view().querySelectorAll('button.lsoc-fire');
  assert.equal(buttons.length, 1, 'no button on my own event');
  assert.equal(p.view().querySelector('.lsoc-fire.is-own').getAttribute('aria-label'), '2 com fogo');
  const fire = () => p.view().querySelector('button.lsoc-fire');
  assert.equal(fire().getAttribute('aria-pressed'), 'false');
  assert.equal(fire().getAttribute('aria-label'), 'Reagir com fogo');
  fire().click();
  await flush();
  assert.deepEqual(p.sent('PUT', '/feed/reactions')[0].body, { slug: 'breno', key: `workout:${TODAY}` });
  assert.equal(fire().getAttribute('aria-pressed'), 'true');
  assert.equal(fire().querySelector('.lsoc-fire-count').textContent, '2');
  fire().click();
  await flush();
  assert.deepEqual(p.sent('DELETE', '/feed/reactions')[0].body, { slug: 'breno', key: `workout:${TODAY}` });
  assert.equal(fire().getAttribute('aria-pressed'), 'false');
  assert.equal(fire().querySelector('.lsoc-fire-count').textContent, '1');
});

test('fire that fails is rolled back with a message', async () => {
  const p = await bootLeague({
    sharing: true,
    events: [event('breno', 'Breno')],
    replies: { [`PUT /api/leagues/${LID}/feed/reactions`]: () => jsonRes(429, { code: 'rate_limited' }) },
  });
  await p.openFeed();
  p.view().querySelector('button.lsoc-fire').click();
  await flush();
  const fire = p.view().querySelector('button.lsoc-fire');
  assert.equal(fire.getAttribute('aria-pressed'), 'false');
  assert.equal(fire.querySelector('.lsoc-fire-count'), null);
  assert.match(p.text(), /Aguarde um minuto/);
  const notice = p.view().querySelector('#lsoc-panel .p6-error');
  assert.equal(notice.getAttribute('role'), null, 'no live role on a node every redraw recreates');
  assert.equal(p.view().querySelectorAll('#lsoc-panel [role="alert"]').length, 0);
  const announcer = p.doc.getElementById('sr-announcer');
  assert.match(announcer.textContent, /Aguarde um minuto/);
  announcer.textContent = '';
  p.$('lsoc-tab-feed').click(); // a redraw that leaves the message as it is
  await flush();
  assert.match(p.text(), /Aguarde um minuto/);
  assert.equal(announcer.textContent, '', 'not spoken again');
});

test('a feed that fails to load is announced, with a retry and no alert', async () => {
  const p = await bootLeague({
    sharing: true,
    replies: { [`GET /api/leagues/${LID}/feed`]: () => jsonRes(500, { code: 'internal' }) },
  });
  await p.openFeed();
  const panel = p.view().querySelector('#lsoc-panel');
  assert.equal(panel.querySelectorAll('[role="alert"]').length, 0);
  assert.equal(panel.querySelector('.p6-error').getAttribute('role'), null);
  assert.ok(p.doc.getElementById('sr-announcer').textContent.length > 0, 'the failure is spoken');
  assert.ok(find(p.view(), 'Tentar novamente'));
});

test('owner removes a member after confirming, then is offered a new code', async () => {
  const p = await bootLeague({ role: 'owner' });
  const rows = () => p.view().querySelectorAll('.p6-lb-row');
  rows()[0].click();
  assert.equal(find(p.view(), 'Remover da liga'), undefined, 'never on myself');
  rows()[1].click();
  find(p.view(), 'Remover da liga').click();
  assert.match(p.text(), /Remover Breno da liga\?/);
  assert.equal(p.sent('DELETE', '/members/breno').length, 0, 'nothing before the confirmation');
  assert.equal(p.$('lsoc-confirm-remove').getAttribute('role'), 'slider', 'removal ends on slide-to-confirm');
  p.$('lsoc-confirm-remove').click();
  assert.equal(p.sent('DELETE', '/members/breno').length, 0, 'a tap on the thumb is not a confirmation');
  slide(p.$('lsoc-confirm-remove'));
  await flush();
  assert.equal(p.sent('DELETE', '/members/breno').length, 1);
  assert.equal(rows().length, 1);
  assert.match(p.text(), /Breno não faz mais parte da liga\. Troque o código/);
  p.$('lsoc-rotate').click();
  assert.ok(p.$('p6-confirm-rotate'), 'opens the existing new-code confirmation');
});

test('a regular member has no removal control', async () => {
  const p = await bootLeague({ role: 'member' });
  p.view().querySelectorAll('.p6-lb-row')[1].click();
  assert.ok(p.view().querySelector('.p6-lb-breakdown'));
  assert.equal(find(p.view(), 'Remover da liga'), undefined);
});

test('hidden without the capability', async () => {
  const p = await bootLeague({ leagueFeed: false });
  assert.equal(p.$('lsoc-tab-feed'), null);
  p.view().querySelectorAll('.p6-lb-row')[1].click();
  assert.equal(find(p.view(), 'Remover da liga'), undefined);
  assert.equal(p.sent('GET', '/feed').length, 0);
});

test('hidden once the app goes offline, even on the feed tab', async () => {
  const p = await bootLeague({ sharing: true, events: [event('breno', 'Breno')] });
  await p.openFeed();
  p.navigator.onLine = false;
  p.$('lsoc-tab-board').click();
  p.view().querySelectorAll('.p6-lb-row')[1].click();
  assert.equal(p.$('lsoc-tab-feed'), null);
  assert.equal(find(p.view(), 'Remover da liga'), undefined);
});

test('Telegram Mini App shows no league entry, so no feed either', async () => {
  const tg = await boot({ scripts: ['league-social.js', 'phase6-ui.js'] });
  assert.equal(tg.doc.getElementById('btn-leagues'), null);
  assert.equal(tg.doc.getElementById('lsoc-tab-feed'), null);
});

test('the module never writes HTML', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'league-social.js'), 'utf8');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

/* interaction polish: sliding indicator on the tabs, slide-to-confirm on removal -------------- */

test('Placar | Marcos: one sliding indicator, ARIA and keyboard preserved', async () => {
  const p = await bootLeague();
  const tabs = () => p.view().querySelector('.lsoc-tabs');
  assert.ok(tabs().classList.contains('has-seg-pill'));
  assert.equal(tabs().getAttribute('role'), 'tablist');
  assert.equal(tabs().querySelectorAll('.seg-pill').length, 1);
  assert.equal(tabs().querySelector('.seg-pill').getAttribute('aria-hidden'), 'true');
  assert.equal(tabs().querySelectorAll('[role="tab"]').length, 2);
  assert.ok(!tabs().classList.contains('seg-ready'), 'no indicator before the first measure');
  p.app.timers.run(0);
  assert.ok(tabs().classList.contains('seg-ready'));
  assert.ok(!tabs().classList.contains('seg-anim'), 'no animation on first paint');

  p.$('lsoc-tab-board').dispatchEvent({ type: 'keydown', key: 'ArrowRight', target: p.$('lsoc-tab-board'), preventDefault() {} });
  await flush();
  assert.equal(p.$('lsoc-tab-feed').getAttribute('aria-selected'), 'true');
  assert.equal(p.$('lsoc-tab-feed').getAttribute('tabindex'), '0');
  assert.equal(p.$('lsoc-tab-board').getAttribute('aria-selected'), 'false');
  assert.equal(p.$('lsoc-tab-feed').getAttribute('aria-controls'), 'lsoc-panel');
  assert.equal(p.doc.activeElement, p.$('lsoc-tab-feed'));
  assert.equal(tabs().getAttribute('data-seg'), 'lsoc-tabs', 'the rebuilt tablist keeps the travel key');
  p.app.timers.run(0);
  assert.ok(tabs().classList.contains('seg-ready'));
});

test('removal: a 403 keeps the slider, shows the error and returns focus to it', async () => {
  const p = await bootLeague({
    replies: { [`DELETE /api/leagues/${LID}/members/breno`]: () => jsonRes(403, { error: 'forbidden' }) },
  });
  p.view().querySelectorAll('.p6-lb-row')[1].click();
  find(p.view(), 'Remover da liga').click();
  assert.equal(p.doc.activeElement, p.$('lsoc-confirm-remove'), 'focus moves to the slider');
  slide(p.$('lsoc-confirm-remove'));
  await flush();
  assert.equal(p.sent('DELETE', '/members/breno').length, 1);
  assert.match(p.text(), /Só quem é dono da liga pode remover alguém\./);
  assert.equal(p.$('lsoc-confirm-remove').getAttribute('aria-valuenow'), '0', 'a fresh slider to retry');
  assert.equal(p.doc.activeElement, p.$('lsoc-confirm-remove'));
  find(p.view(), 'Cancelar').click();
  assert.equal(p.$('lsoc-confirm-remove'), null);
});

test('the date bar gets the sliding indicator without shifting its options', async () => {
  const p = await bootLeague();
  const dates = p.doc.getElementById('dates');
  assert.ok(dates.classList.contains('has-seg-pill'));
  assert.equal(dates.getAttribute('data-seg'), 'dates');
  assert.equal(dates.children.at(-1).getAttribute('class'), 'seg-pill');
  assert.equal(dates.children[0].getAttribute('role'), 'radio');
});
