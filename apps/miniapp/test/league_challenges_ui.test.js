'use strict';
/**
 * PR 3C-3 "Desafios curtos na liga": three-tap creation, join / leave / cancel, the neutral bar that
 * only turns Ember when done, text-only rendering and the offline / capability / Telegram gates.
 * Synthetic data only.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, slide } = require('./app_harness');
const L = require('../src/league-challenges.js');

const EVIL = '<img src=x onerror=alert(1)>';
const CATALOG = Object.assign({}, SAMPLE, { view: '' });

async function flush(turns = 16) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const LEAGUE = { id: 'lg-1', name: 'Turma Shape', inviteCode: 'ABCD1234', role: 'owner', memberCount: 2 };
const DETAIL = {
  league: LEAGUE,
  season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
  leaderboard: [{ rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, totalPoints: 10, points: {} }],
};

function challenge(over = {}) {
  return Object.assign({
    id: 'c1', kind: 'workout_days', target: 4, durationDays: 7, startDate: '2026-04-15', endDate: '2026-04-21',
    status: 'active', createdByName: 'Breno', createdByMe: false, canCancel: true, joined: false,
    participants: [
      { displayName: EVIL, isMe: false, done: 2, completed: false },
      { displayName: 'Breno', isMe: false, done: 4, completed: true },
    ],
  }, over);
}

async function bootChallenges({ feature = true, onLine = true, inTelegram = false, list = [challenge()], replies = {} } = {}) {
  const calls = [];
  const navigator = { onLine };
  const windowListeners = {};
  let challenges = list.slice();
  const mine = (c, done) => c.participants.concat([{ displayName: 'Luan', isMe: true, done, completed: false }]);
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push({ url, method, body: init && init.body, headers: (init && init.headers) || {} });
    const custom = replies[`${method} ${url}`];
    if (custom) return custom();
    if (url === '/api/capabilities') {
      return jsonRes(200, { authMode: 'multi', features: { leagues: true, leagueChallenges: feature } });
    }
    if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog: CATALOG });
    if (url === '/api/profile') return jsonRes(200, { profile: null, onboardingDismissed: true });
    if (url === '/api/leagues') return jsonRes(200, { leagues: [Object.assign({ month: '2026-04', myRank: 1, myPoints: 10, leaderPoints: 10 }, LEAGUE)] });
    if (url === '/api/leagues/lg-1') return jsonRes(200, DETAIL);
    const base = '/api/leagues/lg-1/challenges';
    if (url === base && method === 'GET') return jsonRes(200, { challenges, maxActive: 3 });
    if (url === base && method === 'POST') {
      const body = JSON.parse(init.body);
      const made = challenge({ id: 'c2', kind: body.kind, target: body.target, durationDays: body.durationDays, joined: true, createdByMe: true, participants: [{ displayName: 'Luan', isMe: true, done: 0, completed: false }] });
      challenges = challenges.concat([made]);
      return jsonRes(201, { challenge: made });
    }
    if (url === `${base}/c1/participation`) {
      const joined = method === 'PUT';
      const c = challenge({ joined, participants: joined ? mine(challenge(), 1) : challenge().participants });
      challenges = [c];
      return jsonRes(200, { challenge: c });
    }
    if (url === `${base}/c1` && method === 'DELETE') {
      challenges = [];
      return jsonRes(200, { ok: true, cancelled: true });
    }
    return jsonRes(404, { error: 'not_found' });
  };
  const app = await boot({
    telegram: inTelegram ? undefined : null, // undefined: the harness' fake Telegram
    storage: storageWith(),
    navigator,
    fetch,
    globals: (ctx) => {
      if (!inTelegram) ctx.location.search = '?mode=standalone';
      return {
        ShapePhase5UI: require('../src/phase5-ui.js'),
        ShapePhase6UI: require('../src/phase6-ui.js'),
        ShapeLeagueChallenges: L,
        AbortController,
        sessionStorage: storageWith(),
        addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
        removeEventListener() {},
      };
    },
  });
  await flush();
  const doc = app.doc;
  const $ = (id) => doc.getElementById(id);
  const buttons = (text) => (doc.getElementById('league-challenges') || doc).querySelectorAll('button').filter((b) => b.textContent === text);
  const click = async (text) => {
    const found = buttons(text)[0];
    assert.ok(found, `button "${text}"`);
    found.click();
    await flush();
  };
  const openLeague = async () => {
    $('btn-leagues').click();
    await flush();
    const row = doc.querySelectorAll('button').find((b) => b.textContent.includes('Turma Shape'));
    assert.ok(row, 'league row');
    row.click();
    await flush();
  };
  const block = () => $('league-challenges');
  const writes = () => calls.filter((c) => c.url.includes('/challenges') && c.method !== 'GET');
  const setOnline = async (value) => {
    navigator.onLine = value;
    (windowListeners[value ? 'online' : 'offline'] || []).forEach((fn) => fn({}));
    await flush();
  };
  const announcer = () => doc.getElementById('sr-announcer');
  return { app, calls, doc, $, buttons, click, openLeague, block, writes, navigator, setOnline, announcer };
}

test('the block lists progress with a neutral bar and the accent class only on whoever finished', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  const text = t.block().textContent;
  assert.match(text, /Desafios/);
  assert.match(text, /Dias de treino/);
  assert.match(text, /Meta: 4 dias de 7 dias \(≈ 4 por semana\)/);
  assert.match(text, /15\/04 a 21\/04/);
  assert.match(text, /2\/4/);
  assert.match(text, /4\/4 · concluído/);
  const bars = t.doc.querySelectorAll('.lc-bar');
  assert.equal(bars.length, 2);
  assert.equal(bars.filter((b) => b.classList.contains('is-done')).length, 1);
  assert.equal(bars[0].getAttribute('aria-valuenow'), '2');
  const get = t.calls.find((c) => c.url === '/api/leagues/lg-1/challenges');
  assert.equal(get.headers['X-Shape-Account'], 'luan');
});

test('a name with markup stays text', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  assert.match(t.block().textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(t.block().querySelectorAll('img').length, 0);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'league-challenges.js'), 'utf8');
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
});

test('three taps create a challenge: type, duration, goal', async () => {
  const t = await bootChallenges({ list: [] });
  await t.openLeague();
  assert.match(t.block().textContent, /Nenhum desafio ativo/);
  await t.click('Novo desafio');
  assert.equal(t.doc.querySelectorAll('.lc-target').length, 0);
  await t.click('Dias de treino'); // 1
  await t.click('14 dias'); // 2
  const targets = t.doc.querySelectorAll('.lc-target');
  assert.equal(targets.length, L.targetChoices(14).length);
  assert.match(targets[1].textContent, /7 dias≈ 3,5 por semana/);
  assert.equal(t.writes().length, 0, 'nothing is sent before the goal is picked');
  targets[1].click(); // 3
  await flush();
  assert.equal(t.writes().length, 1);
  assert.deepEqual(JSON.parse(t.writes()[0].body), { kind: 'workout_days', durationDays: 14, target: 7, startOffset: 'today' });
  assert.equal(t.writes()[0].headers['X-Shape-Account'], 'luan');
  assert.match(t.block().textContent, /Desafio criado/);
  assert.equal(t.doc.querySelectorAll('.lc-target').length, 0, 'the creator closes');
});

test('the start can be moved to tomorrow', async () => {
  const t = await bootChallenges({ list: [] });
  await t.openLeague();
  await t.click('Novo desafio');
  await t.click('Dias na meta de água');
  await t.click('7 dias');
  await t.click('Começa hoje');
  t.doc.querySelectorAll('.lc-target')[0].click();
  await flush();
  assert.equal(JSON.parse(t.writes()[0].body).startOffset, 'tomorrow');
  assert.equal(JSON.parse(t.writes()[0].body).kind, 'water_days');
});

test('join, leave and cancel (with confirmation)', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  assert.equal(t.buttons('Sair').length, 0);
  await t.click('Entrar');
  assert.deepEqual([t.writes()[0].method, t.writes()[0].url], ['PUT', '/api/leagues/lg-1/challenges/c1/participation']);
  assert.match(t.block().textContent, /Luan \(você\)/);
  await t.click('Sair');
  assert.equal(t.writes()[1].method, 'DELETE');
  assert.equal(t.writes()[1].url, '/api/leagues/lg-1/challenges/c1/participation');
  assert.equal(t.buttons('Entrar').length, 1);
  await t.click('Cancelar');
  assert.equal(t.writes().length, 2, 'cancelling needs a second tap');
  assert.equal(t.doc.querySelector('.lc-cancel-yes').classList.contains('slide-confirm'), true);
  slide(t.doc.querySelector('.lc-cancel-yes'));
  await flush();
  assert.deepEqual([t.writes()[2].method, t.writes()[2].url], ['DELETE', '/api/leagues/lg-1/challenges/c1']);
  assert.match(t.block().textContent, /Desafio cancelado/);
  assert.equal(t.doc.querySelectorAll('.lc-card').length, 0);
});

test('someone who cannot cancel sees no cancel button; an ended challenge cannot be joined', async () => {
  const t = await bootChallenges({ list: [challenge({ canCancel: false, status: 'ended' })] });
  await t.openLeague();
  assert.equal(t.buttons('Cancelar').length, 0);
  assert.equal(t.buttons('Entrar').length, 0);
  assert.match(t.block().textContent, /Encerrado/);
});

test('an ended challenge you joined has no leave button (leaving would drop the result)', async () => {
  const t = await bootChallenges({ list: [challenge({ joined: true, status: 'ended' })] });
  await t.openLeague();
  assert.equal(t.buttons('Sair').length, 0);
});

test('server refusals are explained', async () => {
  const t = await bootChallenges({
    list: [challenge({ kind: 'water_days' })],
    replies: { 'PUT /api/leagues/lg-1/challenges/c1/participation': () => jsonRes(422, { status: 'rejected', code: 'water_goal_required' }) },
  });
  await t.openLeague();
  await t.click('Entrar');
  assert.match(t.block().textContent, /Defina a sua meta de água no perfil/);
});

test('at three live challenges there is no button to create a fourth', async () => {
  const t = await bootChallenges({ list: [challenge(), challenge({ id: 'c2' }), challenge({ id: 'c3' })] });
  await t.openLeague();
  assert.equal(t.buttons('Novo desafio').length, 0);
  assert.match(t.block().textContent, /Limite de 3 desafios ativos/);
});

test('hidden without the capability and offline', async () => {
  const off = await bootChallenges({ feature: false });
  await off.openLeague();
  assert.equal(off.block(), null);
  assert.ok(!off.calls.some((c) => c.url.includes('/challenges')));

  const t = await bootChallenges();
  t.navigator.onLine = false;
  await t.openLeague();
  assert.equal(t.block(), null);
});

test('nothing of it shows inside Telegram', async () => {
  const t = await bootChallenges({ inTelegram: true });
  assert.equal(t.$('btn-leagues'), null);
  assert.equal(t.block(), null);
  assert.ok(!t.calls.some((c) => c.url.includes('/challenges')));
});

test('the bar width follows done/target and is capped', async () => {
  const people = [
    { displayName: 'A', isMe: false, done: 1, completed: false },
    { displayName: 'B', isMe: false, done: 9, completed: true },
  ];
  const t = await bootChallenges({ list: [challenge({ participants: people })] });
  await t.openLeague();
  const bars = t.doc.querySelectorAll('.lc-bar');
  assert.deepEqual(bars.map((x) => x.getAttribute('aria-valuenow')), ['1', '4']);
});

test('opening the league again reloads, keeping the list on screen meanwhile', async () => {
  let gets = 0;
  let release;
  const first = challenge();
  const fresh = [challenge({ id: 'c1' }), challenge({ id: 'c9', kind: 'water_days' })];
  const t = await bootChallenges({
    replies: {
      'GET /api/leagues/lg-1/challenges': () => {
        gets += 1;
        if (gets === 1) return jsonRes(200, { challenges: [first] });
        return new Promise((resolve) => { release = () => resolve(jsonRes(200, { challenges: fresh })); });
      },
    },
  });
  await t.openLeague();
  assert.equal(t.doc.querySelectorAll('.lc-card').length, 1);
  t.doc.querySelectorAll('button').find((b) => b.textContent === 'Voltar').click();
  await flush();
  const row = t.doc.querySelectorAll('button').find((b) => b.textContent.includes('Turma Shape'));
  row.click();
  await flush();
  assert.equal(gets, 2);
  assert.equal(t.doc.querySelectorAll('.lc-card').length, 1, 'the old list stays while reloading');
  assert.doesNotMatch(t.block().textContent, /Carregando/);
  release();
  await flush();
  assert.equal(t.doc.querySelectorAll('.lc-card').length, 2);
  assert.equal(gets, 2);
});

test('a 404 reloads the list and keeps saying the challenge is gone', async () => {
  let gone = false;
  const t = await bootChallenges({
    replies: {
      'GET /api/leagues/lg-1/challenges': () => jsonRes(200, { challenges: gone ? [] : [challenge()] }),
      'PUT /api/leagues/lg-1/challenges/c1/participation': () => {
        gone = true;
        return jsonRes(404, { status: 'rejected', code: 'not_found' });
      },
    },
  });
  await t.openLeague();
  await t.click('Entrar');
  assert.equal(t.doc.querySelectorAll('.lc-card').length, 0);
  assert.match(t.block().textContent, /Este desafio não existe mais\./);
});

test('goal choices stay within 1..duration', () => {
  for (const d of [7, 14, 30]) {
    const choices = L.targetChoices(d);
    assert.ok(choices.length >= 3);
    assert.ok(choices.every((n) => n >= 1 && n <= d));
    assert.equal(choices[choices.length - 1], d);
  }
  assert.equal(L.perWeekText(3, 7), '≈ 3 por semana');
  assert.equal(L.perWeekText(15, 30), '≈ 3,5 por semana');
});

test('cancelling ends on slide-to-confirm: a tap is not enough, Voltar backs out', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  await t.click('Cancelar');
  const thumb = () => t.doc.querySelector('.lc-cancel-yes .slide-confirm-thumb');
  assert.equal(thumb().getAttribute('aria-label'), 'Cancelar desafio para todo mundo');
  thumb().click();
  await flush();
  assert.equal(t.writes().length, 0, 'a tap on the thumb confirms nothing');
  await t.click('Voltar');
  assert.equal(thumb(), null);
  assert.equal(t.writes().length, 0);
  await t.click('Cancelar');
  slide(thumb());
  await flush();
  assert.deepEqual([t.writes()[0].method, t.writes()[0].url], ['DELETE', '/api/leagues/lg-1/challenges/c1']);
});

test('cancel with the slider open after the connection drops: no request, the slider comes back', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  await t.click('Cancelar');
  const track = () => t.doc.querySelector('.lc-cancel-yes');
  t.navigator.onLine = false; // dropped without an 'offline' event reaching the page yet
  slide(track());
  await flush();
  assert.equal(t.writes().length, 0, 'act() refused: nothing sent');
  assert.ok(!track().classList.contains('is-done'));
  assert.equal(track().querySelector('.slide-confirm-thumb').getAttribute('aria-valuenow'), '0');
  assert.doesNotMatch(track().textContent, /Cancelando…/, 'not stuck');
  assert.equal(t.block().textContent.includes(L.OFFLINE_HINT), true, 'the refused slide says why');
  await t.setOnline(true);
  assert.equal(t.block().textContent.includes(L.OFFLINE_HINT), false);
  slide(track());
  await flush();
  assert.deepEqual([t.writes()[0].method, t.writes()[0].url], ['DELETE', '/api/leagues/lg-1/challenges/c1']);
});

test('join or leave tapped after the connection dropped: nothing sent, the offline hint shows', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  const join = t.buttons('Entrar')[0];
  t.navigator.onLine = false; // no 'offline' event yet: the button is still enabled on screen
  join.click();
  await flush();
  assert.equal(t.writes().length, 0);
  assert.ok(t.block(), 'the list stays on screen');
  assert.ok(t.block().textContent.includes(L.OFFLINE_HINT));
  assert.equal(t.buttons('Entrar')[0].hasAttribute('disabled'), true);
  await t.setOnline(true);
  await t.click('Entrar');
  assert.equal(t.writes().length, 1);
  const leave = t.buttons('Sair')[0];
  t.navigator.onLine = false;
  leave.click();
  await flush();
  assert.equal(t.writes().length, 1);
  assert.ok(t.block().textContent.includes(L.OFFLINE_HINT));
});

test('picking the goal after the connection dropped: nothing sent, the offline hint shows', async () => {
  const t = await bootChallenges({ list: [] });
  await t.openLeague();
  await t.click('Novo desafio');
  await t.click('Dias de treino');
  await t.click('7 dias');
  const goal = t.doc.querySelectorAll('.lc-target')[0];
  t.navigator.onLine = false;
  goal.click();
  await flush();
  assert.equal(t.writes().length, 0);
  assert.ok(t.block().textContent.includes(L.OFFLINE_HINT));
  assert.ok(t.doc.querySelectorAll('.lc-target').every((b) => b.hasAttribute('disabled')), 'the choices are disabled');
  await t.setOnline(true);
  t.doc.querySelectorAll('.lc-target')[0].click();
  await flush();
  assert.equal(t.writes().length, 1);
});

test('the league screen follows the offline / online events: buttons disable and come back', async () => {
  const t = await bootChallenges();
  await t.openLeague();
  assert.equal(t.buttons('Entrar')[0].hasAttribute('disabled'), false);
  await t.setOnline(false);
  assert.equal(t.buttons('Entrar')[0].hasAttribute('disabled'), true);
  assert.ok(t.block().textContent.includes(L.OFFLINE_HINT));
  await t.setOnline(true);
  assert.equal(t.buttons('Entrar')[0].hasAttribute('disabled'), false);
  assert.ok(!t.block().textContent.includes(L.OFFLINE_HINT));
});

test('errors have no live role: they are spoken once through the fixed live region, not on each redraw', async () => {
  const t = await bootChallenges({
    list: [challenge({ kind: 'water_days' })],
    replies: { 'PUT /api/leagues/lg-1/challenges/c1/participation': () => jsonRes(422, { status: 'rejected', code: 'water_goal_required' }) },
  });
  await t.openLeague();
  await t.click('Entrar');
  const err = t.block().querySelector('.lc-error');
  assert.equal(err.getAttribute('role'), null);
  assert.equal(t.block().querySelectorAll('[role="alert"], [role="status"]').length, 0);
  assert.match(t.announcer().textContent, /Defina a sua meta de água/);
  assert.equal(t.announcer().getAttribute('aria-live'), 'polite');
  t.announcer().textContent = ''; // what a screen reader already read
  await t.click('Cancelar'); // a redraw that leaves the message as it is
  assert.match(t.block().textContent, /Defina a sua meta de água/);
  assert.equal(t.announcer().textContent, '', 'a redraw does not speak it again');
});

test('the same failure twice is spoken twice (cleared, then written on the next tick)', async () => {
  const t = await bootChallenges({
    list: [challenge({ kind: 'water_days' })],
    replies: { 'PUT /api/leagues/lg-1/challenges/c1/participation': () => jsonRes(422, { status: 'rejected', code: 'water_goal_required' }) },
  });
  await t.openLeague();
  await t.click('Entrar');
  assert.match(t.announcer().textContent, /Defina a sua meta de água/);
  await t.click('Entrar');
  assert.equal(t.announcer().textContent, '', 'cleared first');
  t.app.timers.run(100);
  assert.match(t.announcer().textContent, /Defina a sua meta de água/);
});

test('a creator error is announced too and has no role of its own', async () => {
  const t = await bootChallenges({
    list: [],
    replies: { 'POST /api/leagues/lg-1/challenges': () => jsonRes(429, { code: 'rate_limited' }) },
  });
  await t.openLeague();
  await t.click('Novo desafio');
  await t.click('Dias de treino');
  await t.click('7 dias');
  t.doc.querySelectorAll('.lc-target')[0].click();
  await flush();
  const err = t.block().querySelector('.lc-creator .lc-error');
  assert.equal(err.getAttribute('role'), null);
  assert.match(err.textContent, /Muitas tentativas seguidas/);
  assert.match(t.announcer().textContent, /Muitas tentativas seguidas/);
});

test('session: 403 forbidden stays on the screen, any other 401/403 locks the app', async () => {
  const forbidden = await bootChallenges({
    replies: { 'DELETE /api/leagues/lg-1/challenges/c1': () => jsonRes(403, { code: 'forbidden' }) },
  });
  await forbidden.openLeague();
  await forbidden.click('Cancelar');
  slide(forbidden.doc.querySelector('.lc-cancel-yes'));
  await flush();
  assert.match(forbidden.block().textContent, /Só quem criou o desafio/);
  assert.equal(forbidden.$('standalone-code'), null, 'not locked');

  const expired = await bootChallenges({
    replies: { 'PUT /api/leagues/lg-1/challenges/c1/participation': () => jsonRes(403, { code: 'origin' }) },
  });
  await expired.openLeague();
  await expired.click('Entrar');
  assert.ok(expired.$('standalone-code'), 'locked: sign in again');
});
