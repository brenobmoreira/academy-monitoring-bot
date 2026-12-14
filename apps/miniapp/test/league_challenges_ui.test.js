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

async function bootChallenges({ feature = true, onLine = true, inTelegram = false, list = [challenge()], replies = {}, navigatorExtras = {} } = {}) {
  const calls = [];
  const navigator = Object.assign({ onLine }, navigatorExtras);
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

test('personal summary shows progress, remaining days, states and group count without nominal ranking or compensatory advice', async () => {
  const list = [
    challenge({
      id: 'c-up',
      status: 'upcoming',
      joined: true,
      target: 4,
      participants: [
        { displayName: 'Luan', isMe: true, done: 0, completed: false },
        { displayName: 'Breno', isMe: false, done: 0, completed: false },
      ],
    }),
    challenge({
      id: 'c-act',
      status: 'active',
      joined: true,
      target: 5,
      participants: [
        { displayName: 'Luan', isMe: true, done: 2, completed: false },
        { displayName: 'Breno', isMe: false, done: 5, completed: true },
        { displayName: 'Ana', isMe: false, done: 1, completed: false },
      ],
    }),
    challenge({
      id: 'c-done',
      status: 'active',
      joined: true,
      target: 4,
      participants: [
        { displayName: 'Luan', isMe: true, done: 4, completed: true },
        { displayName: 'Breno', isMe: false, done: 4, completed: true },
      ],
    }),
    challenge({
      id: 'c-end',
      status: 'ended',
      joined: true,
      target: 4,
      participants: [
        { displayName: 'Luan', isMe: true, done: 3, completed: false },
        { displayName: 'Breno', isMe: false, done: 4, completed: true },
      ],
    }),
  ];
  const t = await bootChallenges({ list });
  await t.openLeague();
  const summaries = t.block().querySelectorAll('.lc-summary');
  assert.equal(summaries.length, 4);

  assert.equal(summaries[0].getAttribute('data-state'), 'upcoming');
  assert.match(summaries[0].textContent, /começa amanhã/);
  assert.match(summaries[0].textContent, /faltam 4 dias para a meta/);
  assert.match(summaries[0].textContent, /0 de 2 participantes atingiram a meta/);

  assert.equal(summaries[1].getAttribute('data-state'), 'active');
  assert.match(summaries[1].textContent, /Seu progresso: 2\/5/);
  assert.match(summaries[1].textContent, /faltam 3 dias para a meta/);
  assert.match(summaries[1].textContent, /1 de 3 participantes atingiu a meta/);

  assert.equal(summaries[2].getAttribute('data-state'), 'completed');
  assert.match(summaries[2].textContent, /Meta concluída: 4 dias de 4 dias/);
  assert.match(summaries[2].textContent, /2 de 2 participantes atingiram a meta/);

  assert.equal(summaries[3].getAttribute('data-state'), 'ended');
  assert.match(summaries[3].textContent, /Desafio finalizado/);
  assert.match(summaries[3].textContent, /faltou 1 dia/);
  assert.match(summaries[3].textContent, /1 de 2 participantes atingiu a meta/);

  const summaryAll = summaries.map((el) => el.textContent).join(' ');
  assert.doesNotMatch(summaryAll, /Breno|Ana|Luan|1º|2º|ranking|dobrad|compens|recupere/i);
  assert.equal(t.calls.filter((c) => c.url.includes('/challenges')).length, 1, 'calculated only from loaded data');
});

test('missing or malformed challenge fields do not crash or leak NaN/undefined', async () => {
  const broken = challenge({
    id: 'c-odd',
    status: 'weird',
    startDate: '',
    endDate: null,
    joined: true,
    participants: [
      null,
      { displayName: '', isMe: true, done: -2, completed: false },
      { displayName: 'Breno', isMe: false, done: NaN, completed: false },
    ],
  });
  const t = await bootChallenges({ list: [broken] });
  await t.openLeague();
  const text = t.block().textContent;
  assert.doesNotMatch(text, /NaN|undefined| ·  a /);
  assert.match(text, /Seu progresso: 0\/4/);
  assert.match(text, /0 de 2 participantes atingiram a meta/);
});

test('share preview is strictly generic pt-BR, gesture-only, uses no network and discards on close', async () => {
  const shareCalls = [];
  const copyCalls = [];
  const joinedEnded = challenge({
    id: 'c-priv',
    kind: 'water_days',
    target: 5,
    durationDays: 7,
    status: 'ended',
    joined: true,
    participants: [
      { displayName: 'Luan', isMe: true, done: 5, completed: true },
      { displayName: EVIL, isMe: false, done: 2, completed: false },
      { displayName: 'Breno', isMe: false, done: 5, completed: true },
    ],
  });
  const notJoined = challenge({ id: 'c-out', joined: false });
  const t = await bootChallenges({
    list: [joinedEnded, notJoined],
    navigatorExtras: {
      share: async (payload) => { shareCalls.push(payload); },
      clipboard: { writeText: async (text) => { copyCalls.push(text); } },
    },
  });
  await t.openLeague();
  const callsBefore = t.calls.length;

  assert.equal(t.block().querySelectorAll('.lc-share-open').length, 1, 'only joined challenge offers share');
  assert.equal(t.block().querySelector('.lc-share-preview'), null);
  assert.equal(shareCalls.length, 0);
  assert.equal(copyCalls.length, 0);

  await t.click('Compartilhar conquista');
  assert.equal(shareCalls.length, 0, 'opening preview never calls Web Share');
  assert.equal(copyCalls.length, 0, 'opening preview never copies automatically');
  assert.equal(t.calls.length, callsBefore, 'no extra network request');

  const preview = t.block().querySelector('.lc-share-preview');
  assert.ok(preview);
  const field = preview.querySelector('.lc-share-text');
  assert.ok(field);
  assert.equal(field.hasAttribute('readonly'), true);
  const text = field.value;
  assert.equal(text, 'Concluí minha meta no desafio de Dias na meta de água: 5 dias de 5 dias.');
  assert.doesNotMatch(text, /Turma Shape|ABCD1234|Luan|Breno|onerror|15\/04|21\/04|2026|http|#|kcal|peso|kg|participante/i);

  await t.click('Compartilhar agora');
  assert.equal(shareCalls.length, 1);
  assert.deepEqual(shareCalls[0], { text });
  assert.match(t.block().textContent, /Texto enviado para compartilhamento\./);

  await t.click('Copiar texto');
  assert.equal(copyCalls.length, 1);
  assert.equal(copyCalls[0], text);
  assert.match(t.block().textContent, /Texto copiado\./);
  assert.equal(t.block().querySelectorAll('[role="alert"], [role="status"]').length, 0);

  await t.click('Fechar prévia');
  assert.equal(t.block().querySelector('.lc-share-preview'), null, 'closing preview discards content');
  assert.equal(t.block().querySelector('.lc-share-text'), null);
  assert.equal(t.calls.length, callsBefore, 'sharing never hits the network');
});

test('share falls back cleanly to accessible manual copy when Web Share and clipboard are unavailable', async () => {
  const activeJoined = challenge({
    id: 'c-manual',
    kind: 'workout_days',
    target: 4,
    joined: true,
    participants: [{ displayName: 'Luan', isMe: true, done: 1, completed: false }],
  });
  const t = await bootChallenges({ list: [activeJoined] });
  await t.openLeague();
  await t.click('Compartilhar progresso');
  assert.equal(t.block().querySelector('.lc-share-web'), null, 'no Web Share button when navigator.share is absent');
  const field = t.block().querySelector('.lc-share-text');
  assert.equal(field.value, 'Meu progresso no desafio de Dias de treino: 1 dia de 4 dias.');

  await t.click('Copiar texto');
  assert.match(t.block().textContent, /Selecione e copie o texto da prévia manualmente\./);
  assert.match(t.announcer().textContent, /Selecione e copie o texto da prévia manualmente\./);
  assert.equal(t.block().querySelector('.lc-share-text').value, field.value);
});

test('leaving a challenge discards any open share preview', async () => {
  const joined = challenge({
    id: 'c1',
    joined: true,
    participants: [{ displayName: 'Luan', isMe: true, done: 1, completed: false }],
  });
  const t = await bootChallenges({ list: [joined] });
  await t.openLeague();
  await t.click('Compartilhar progresso');
  assert.ok(t.block().querySelector('.lc-share-preview'));
  await t.click('Sair');
  assert.equal(t.block().querySelector('.lc-share-preview'), null);
  assert.equal(t.block().querySelector('.lc-share-open'), null);
});

test('account switch, league switch or closing preview invalidates pending share/copy actions', async () => {
  let currentAccount = 'luan';
  let currentGen = 1;
  let rerenders = 0;
  const announcements = [];
  let resolveShare;
  let resolveCopy;
  let shareTriggered = 0;
  let copyTriggered = 0;

  const makeEl = (tag, attrs, ...children) => {
    const el = {
      tagName: tag.toUpperCase(),
      attrs: {},
      children: [],
      listeners: {},
      style: {},
      value: '',
      textContent: '',
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
      click() { (this.listeners.click || []).forEach((fn) => fn({})); },
      querySelectorAll(cls) {
        const out = [];
        const walk = (n) => n.children.forEach((c) => {
          const list = String(c.attrs.class || '').split(/\s+/);
          if (cls.startsWith('.') && list.includes(cls.slice(1))) out.push(c);
          walk(c);
        });
        walk(this);
        return out;
      },
      querySelector(cls) { return this.querySelectorAll(cls)[0] || null; },
    };
    Object.keys(attrs || {}).forEach((k) => {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = String(v);
      else if (k.startsWith('on')) (el.listeners[k.slice(2)] = el.listeners[k.slice(2)] || []).push(v);
      else el.attrs[k] = v === true ? '' : String(v);
    });
    const add = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      el.children.push(c);
    };
    children.forEach(add);
    return el;
  };

  const cJoined = challenge({
    id: 'c1',
    joined: true,
    participants: [{ displayName: 'Luan', isMe: true, done: 2, completed: false }],
  });

  const ui = L.create({
    h: makeEl,
    env: {
      navigator: {
        onLine: true,
        share: () => {
          shareTriggered++;
          return new Promise((r) => { resolveShare = r; });
        },
        clipboard: {
          writeText: () => {
            copyTriggered++;
            return new Promise((r) => { resolveCopy = r; });
          },
        },
      },
    },
    hasFeature: () => true,
    getAccount: () => currentAccount,
    getSessionGen: () => currentGen,
    standaloneRequest: async () => ({ challenges: [cJoined] }),
    announce: (text, key) => { if (text) announcements.push({ key, text }); },
    forgetAnnouncement: () => {},
    rerender: () => { rerenders++; },
  });

  ui.renderBlock('lg-1');
  await flush();
  let tree = ui.renderBlock('lg-1');
  tree.querySelector('.lc-share-open').click();
  tree = ui.renderBlock('lg-1');
  assert.ok(tree.querySelector('.lc-share-preview'));

  // Start Web Share, then switch account before it resolves.
  tree.querySelector('.lc-share-web').click();
  await flush(2);
  assert.equal(shareTriggered, 1);
  currentAccount = 'breno';
  currentGen = 2;
  tree = ui.renderBlock('lg-1');
  await flush();
  tree = ui.renderBlock('lg-1');
  assert.equal(tree.querySelector('.lc-share-preview'), null, 'preview discarded after account switch');

  const rerendersBeforeStale = rerenders;
  const announcementsBeforeStale = announcements.length;
  resolveShare();
  await flush();
  assert.equal(rerenders, rerendersBeforeStale, 'stale Web Share resolution ignored after account switch');
  assert.equal(announcements.length, announcementsBeforeStale);

  // Open preview on lg-1, start copy, then switch league before clipboard resolves.
  tree.querySelector('.lc-share-open').click();
  tree = ui.renderBlock('lg-1');
  tree.querySelector('.lc-share-copy').click();
  await flush(2);
  assert.equal(copyTriggered, 1);
  ui.renderBlock('lg-2');
  await flush();
  tree = ui.renderBlock('lg-2');
  assert.equal(tree.querySelector('.lc-share-preview'), null, 'preview discarded after league switch');

  const rerendersBeforeCopy = rerenders;
  const announcementsBeforeCopy = announcements.length;
  resolveCopy();
  await flush();
  assert.equal(rerenders, rerendersBeforeCopy, 'stale copy resolution ignored after league switch');
  assert.equal(announcements.length, announcementsBeforeCopy);
});
