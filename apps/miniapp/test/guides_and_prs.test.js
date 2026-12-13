'use strict';
/** Progress personal records (filters, evolution sheet) and the just-in-time quick guides. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, today } = require('./app_harness');
const Guides = require('../src/guides.js');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
// The real body map needs a fuller DOM; the same stand-in idea as app.test.js.
const bodyStub = (ctx) => ({
  levels: () => ({}),
  create: () => ctx.document.createElement('div'),
  update() {},
  describe: () => '',
});
const flush = async () => { for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r)); };
const daysAgo = (n) => new Date(Date.parse(today()) - n * 86400000).toISOString().slice(0, 10);

const pr = (exercise, muscleGroup, age, bestE1rm) => ({ exercise, muscleGroup, bestKg: 80, bestReps: 8, bestE1rm, date: daysAgo(age) });
const PRS = [
  pr('Agachamento livre', 'Quadríceps', 90, 180),
  pr('Supino reto', 'Peito', 2, 101.3),
  pr('Supino inclinado', 'Peito', 2, 110),
  pr('Remada curvada', 'Costas', 5, 90),
  pr('Puxada frontal', 'Costas', 40, 70),
  pr('Elevação lateral', 'Ombro', 10, 20),
  pr('Crucifixo', 'Peito', 60, 30),
];

const HISTORY = {
  name: 'Supino inclinado',
  sessions: [
    { date: daysAgo(2), work: [{ kg: 80, reps: 8, rir: 1 }, { kg: 80, reps: 7, rir: 0 }] },
    { date: daysAgo(9), work: [{ kg: 75, reps: 8, rir: 2 }] },
  ],
};

async function pilot(opts = {}) {
  const calls = [];
  const plan = SAMPLE.plan.map((row, i) => (i === 0
    ? { ...row, lastWork: { date: daysAgo(3), next: { kg: 62.5, reps: 8, kind: 'load', why: 'faixa batida' } } }
    : row));
  const catalog = { ...SAMPLE, view: 'workout', plan, today: today() };
  const app = await boot({
    telegram: null,
    standalone: true,
    scripts: ['guides.js', 'phase5-ui.js'],
    navigator: { onLine: true },
    globals: (ctx) => ({ URLSearchParams, AbortController, sessionStorage: storageWith(), ShapeBody: bodyStub(ctx) }),
    fetch: async (url) => {
      calls.push(url);
      if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { progress: true } });
      if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog });
      if (url.startsWith('/api/progress')) return jsonRes(200, { today: today(), prs: opts.prs || PRS, ...opts.progress });
      if (url.startsWith('/api/exercises/history')) {
        return opts.history ? opts.history(url) : jsonRes(200, HISTORY);
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });
  await flush();
  const $ = (id) => app.doc.getElementById(id);
  const view = $('view');
  const sheet = $('sheet');
  return {
    ...app,
    calls,
    $,
    view,
    sheet,
    names: () => view.querySelectorAll('.p5-pr-name').map((n) => n.textContent),
    button: (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text),
    key: (key) => app.doc.dispatchEvent({ type: 'keydown', key, preventDefault() {} }),
    async openProgress() {
      $('btn-progress').click();
      await flush();
    },
  };
}

test('PRs: newest first, 5 by default, recent badge, expand and collapse', async () => {
  const p = await pilot();
  await p.openProgress();
  // Newest first; same day → higher e1RM first.
  assert.deepEqual(p.names(), ['Supino inclinado', 'Supino reto', 'Remada curvada', 'Elevação lateral', 'Puxada frontal']);
  assert.equal(p.view.querySelectorAll('.p5-pr-recent').length, 4, 'only the last 30 days are recent');

  p.button(p.view, 'Ver todos (7)').click();
  assert.equal(p.names().length, 7);
  p.button(p.view, 'Mostrar menos').click();
  assert.equal(p.names().length, 5);
});

test('PRs: muscle chips and accent-insensitive search', async () => {
  const p = await pilot();
  await p.openProgress();
  const chips = () => p.view.querySelectorAll('.p5-pr-chip');
  assert.deepEqual(chips().map((c) => c.textContent), ['Todos', 'Costas', 'Ombro', 'Peito', 'Quadríceps']);

  chips()[3].click();
  assert.deepEqual(p.names(), ['Supino inclinado', 'Supino reto', 'Crucifixo']);
  assert.equal(chips()[3].getAttribute('aria-pressed'), 'true');
  assert.equal(chips()[0].getAttribute('aria-pressed'), 'false');
  chips()[0].click();

  const search = p.$('p5-pr-search');
  p.input(search, 'elevacao');
  assert.deepEqual(p.names(), ['Elevação lateral']);
  p.input(search, 'quadriceps');
  assert.deepEqual(p.names(), ['Agachamento livre']);
  p.input(search, 'zzz');
  assert.match(p.view.textContent, /Nenhum recorde encontrado/);
  assert.equal(p.button(p.view, 'Ver todos (7)'), undefined);
});

test('PRs: one muscle group and few records show neither chips nor search', async () => {
  const p = await pilot({ prs: PRS.filter((x) => x.muscleGroup === 'Peito') });
  await p.openProgress();
  assert.equal(p.view.querySelectorAll('.p5-pr-chip').length, 0);
  assert.equal(p.$('p5-pr-search'), null);
  assert.equal(p.names().length, 3);
});

test('PRs: tapping a record charts its history; Escape and backdrop close and return focus', async () => {
  const p = await pilot();
  await p.openProgress();
  const row = p.view.querySelector('.p5-pr-btn');
  row.click();
  assert.match(p.sheet.textContent, /Carregando evolução/);
  await flush();
  p.timers.run(100);

  assert.ok(p.calls.includes('/api/exercises/history?name=Supino%20inclinado&limit=10'), p.calls.join(' '));
  assert.equal(p.sheet.hidden, false);
  assert.ok(p.sheet.querySelector('.p5-chart-svg'), 'evolution chart');
  assert.equal(p.sheet.querySelector('.p5-chart-current').textContent, '101,3 kg', 'newest session is the last point');
  assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 2);
  assert.match(p.sheet.querySelector('.p5-evo-best').textContent, /80 kg × 8/);

  p.key('Escape');
  assert.equal(p.sheet.hidden, true);
  assert.equal(p.doc.activeElement, row);

  row.click();
  await flush();
  p.$('sheet-backdrop').click();
  assert.equal(p.sheet.hidden, true);
  assert.equal(p.doc.activeElement, row);
});

test('PRs: recent trend describes the same reference across three sessions, without another request', async () => {
  for (const [sets, direction, comparison] of [
    [[[62.5, 8], [62.5, 8], [62.5, 8]], 'Mesma marca', /62,5 kg × 8/],
    [[[65, 8], [62.5, 8], [60, 8]], 'Mais carga', /60 kg para 65 kg.*8 repetições/],
    [[[0, 6], [0, 7], [0, 8]], 'Menos repetições', /8 para 6 repetições/],
    [[[50, 10], [50, 9], [50, 8]], 'Mais repetições', /8 para 10 repetições.*50 kg/],
  ]) {
    const sessions = sets.map(([kg, reps], i) => ({
      date: daysAgo(2 + 7 * i), work: [{ kg, reps, rir: 2 }],
    }));
    const p = await pilot({ history: () => jsonRes(200, { sessions }) });
    await p.openProgress();
    p.view.querySelector('.p5-pr-btn').click();
    await flush();
    const insight = p.sheet.querySelector('.p5-evo-insight');
    assert.ok(insight, direction);
    assert.ok(insight.querySelector('strong').textContent.startsWith(direction));
    assert.match(insight.textContent, /3 sessões/);
    assert.match(insight.textContent, comparison);
    if (!sets[0][0]) assert.doesNotMatch(insight.textContent, /kg|e1RM/);
    assert.equal(p.calls.filter(url => url.startsWith('/api/exercises/history')).length, 1);
    assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3);
  }
});

test('PRs: incomparable sessions still show the chart and list without a trend', async () => {
  const sessions = [[70, 4], [65, 6], [60, 8]].map(([kg, reps], i) => ({
    date: daysAgo(2 + 7 * i), work: [{ kg, reps, rir: 2 }],
  }));
  const p = await pilot({ history: () => jsonRes(200, { sessions }) });
  await p.openProgress();
  p.view.querySelector('.p5-pr-btn').click();
  await flush();
  assert.equal(p.sheet.querySelectorAll('.p5-evo-insight').length, 0);
  assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3);
  assert.ok(p.sheet.querySelector('.p5-chart-svg'));
});

test('PRs: a counterweight in the exercise name or history is never presented as a strength trend', async () => {
  const sessions = [0, 7, 14].map((age, i) => ({ date: daysAgo(age), work: [{ kg: 35 - i * 5, reps: 8 + i }] }));
  for (const [exercise, name] of [['Graviton', 'Barra'], ['Barra', 'Barra Fixa Assistida'],
    ['Mergulho assistido', 'Mergulho'], ['Assisted dip', 'Dip'], ['Gravitron', 'Barra'],
    ['Barra fixa com assistência', 'Barra'], ['Paralela', 'Paralela com contra-peso'],
    ['Paralela com contra peso', 'Paralela'], ['Barra com assistência elástica', 'Barra']]) {
    const p = await pilot({ prs: [pr(exercise, 'Costas', 0, 45)], history: () => jsonRes(200, { name, sessions }) });
    await p.openProgress();
    p.view.querySelector('.p5-pr-btn').click();
    await flush();
    assert.equal(p.sheet.querySelectorAll('.p5-evo-insight').length, 0, exercise);
    assert.doesNotMatch(p.sheet.textContent, /e1RM|Maior carga|Melhor:/i, exercise);
    assert.equal(p.sheet.querySelector('.p5-section-title').textContent, 'Repetições por sessão', exercise);
    assert.equal(p.sheet.querySelector('.p5-chart-current').textContent, '8 reps', exercise);
    assert.equal(p.sheet.querySelectorAll('.p5-chart-dot').length, 3, exercise);
    assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3);
  }
});

test('PRs: assistance keeps the reps record, not a strength or load record, even before history loads', async () => {
  const set = { date: daysAgo(40), kg: 30, reps: 12 };
  const records = { e1rm: { ...set, e1rm: 42 }, load: set, reps: set };
  const p = await pilot({ prs: [{ ...pr('Barra assistida', 'Costas', 0, 45), records }],
    history: () => jsonRes(200, { sessions: [{ date: set.date, work: [set] }] }) });
  await p.openProgress();
  const row = p.view.querySelector('.p5-pr-btn');
  assert.match(row.textContent, /12 reps/);
  assert.doesNotMatch(row.textContent, /kg|e1RM|Recente/);
  row.click();
  const summary = p.sheet.querySelector('.p5-evo-records').textContent;
  assert.match(summary, /Mais repetições.*12 reps com 30 kg de assistência/);
  assert.doesNotMatch(summary, /e1RM|Maior carga/);
  await flush();
  assert.match(p.sheet.querySelector('.p5-evo-list').textContent, /30 kg × 12/);
});

test('PRs: assisted sessions and sets chart reps instead of e1RM from counterweight', async () => {
  for (const [label, payload] of [
    ['history.assisted', {
      assisted: true,
      sessions: [
        { date: daysAgo(1), work: [{ kg: 20, reps: 10 }] },
        { date: daysAgo(8), work: [{ kg: 25, reps: 9 }] },
        { date: daysAgo(15), work: [{ kg: 30, reps: 8 }] },
      ],
    }],
    ['session.assisted', {
      sessions: [
        { date: daysAgo(1), assisted: true, work: [{ kg: 20, reps: 10 }] },
        { date: daysAgo(8), assisted: true, work: [{ kg: 25, reps: 9 }] },
        { date: daysAgo(15), assisted: true, work: [{ kg: 30, reps: 8 }] },
      ],
    }],
    ['set.assisted', {
      sessions: [
        { date: daysAgo(1), work: [{ kg: 20, reps: 10, assisted: true }] },
        { date: daysAgo(8), work: [{ kg: 25, reps: 9, assisted: true }] },
        { date: daysAgo(15), work: [{ kg: 30, reps: 8, assisted: true }] },
      ],
    }],
    ['set.type assisted', {
      sessions: [
        { date: daysAgo(1), work: [{ kg: 20, reps: 10, type: 'assisted' }] },
        { date: daysAgo(8), work: [{ kg: 25, reps: 9, type: 'assisted' }] },
        { date: daysAgo(15), work: [{ kg: 30, reps: 8, type: 'assisted' }] },
      ],
    }],
  ]) {
    const p = await pilot({
      prs: [pr('Barra fixa', 'Costas', 1, 35)],
      history: () => jsonRes(200, { name: 'Barra fixa', ...payload }),
    });
    await p.openProgress();
    p.view.querySelector('.p5-pr-btn').click();
    await flush();
    assert.equal(p.sheet.querySelectorAll('.p5-evo-insight').length, 0, label);
    assert.equal(p.sheet.querySelector('.p5-section-title').textContent, 'Repetições por sessão', label);
    assert.equal(p.sheet.querySelector('.p5-chart-current').textContent, '10 reps', label);
    assert.equal(p.sheet.querySelectorAll('.p5-chart-dot').length, 3, label);
    assert.equal(p.sheet.querySelector('.p5-evo-caption').textContent, 'Últimas 3 sessões', label);
    assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3, label);
  }
});

test('PRs: assisted sessions and sets in a mixed history stay off the e1RM curve', async () => {
  const p = await pilot({
    prs: [pr('Barra fixa', 'Costas', 1, 12)],
    history: () => jsonRes(200, {
      name: 'Barra fixa',
      sessions: [
        { date: daysAgo(1), assisted: true, work: [{ kg: 25, reps: 10 }] },
        { date: daysAgo(5), work: [{ kg: 10, reps: 6 }, { kg: 30, reps: 8, assisted: true }] },
        { date: daysAgo(9), work: [{ kg: 5, reps: 6 }] },
      ],
    }),
  });
  await p.openProgress();
  p.view.querySelector('.p5-pr-btn').click();
  await flush();
  assert.equal(p.sheet.querySelector('.p5-section-title').textContent, 'Evolução do e1RM');
  assert.equal(p.sheet.querySelectorAll('.p5-chart-dot').length, 2);
  assert.equal(p.sheet.querySelector('.p5-chart-current').textContent, '12,0 kg');
  assert.equal(p.sheet.querySelector('.p5-evo-caption').textContent, 'Últimas 3 sessões · com assistência fora da curva: 1');
  assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3);

  const mixed = await pilot({
    prs: [pr('Barra fixa', 'Costas', 1, 12)],
    history: () => jsonRes(200, {
      name: 'Barra fixa',
      sessions: [
        { date: daysAgo(1), work: [{ kg: 20, reps: 10, type: 'assisted' }] },
        { date: daysAgo(3), work: [{ kg: 0, reps: 12 }] },
        { date: daysAgo(5), work: [{ kg: 10, reps: 6 }] },
        { date: daysAgo(9), work: [{ kg: 5, reps: 6 }] },
      ],
    }),
  });
  await mixed.openProgress();
  mixed.view.querySelector('.p5-pr-btn').click();
  await flush();
  assert.equal(mixed.sheet.querySelectorAll('.p5-chart-dot').length, 2);
  assert.equal(mixed.sheet.querySelector('.p5-chart-current').textContent, '12,0 kg');
  assert.equal(
    mixed.sheet.querySelector('.p5-evo-caption').textContent,
    'Últimas 4 sessões · sem carga fora da curva: 1 · com assistência fora da curva: 1',
  );
  assert.equal(mixed.sheet.querySelectorAll('.p5-evo-list li').length, 4);
});

test('PRs: the catalog date cannot substitute for an absent or invalid progress date in trends', async () => {
  const sessions = [0, 7, 14].map(age => ({ date: daysAgo(age), work: [{ kg: 60, reps: 8 }] }));
  for (const reference of [undefined, '', null, '2026-02-31']) {
    const p = await pilot({ progress: { today: reference }, history: () => jsonRes(200, { sessions }) });
    await p.openProgress();
    p.view.querySelector('.p5-pr-btn').click();
    await flush();
    assert.equal(p.sheet.querySelectorAll('.p5-evo-insight').length, 0, String(reference));
    assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3);
  }
});

test('PRs: a failed history request offers a retry', async () => {
  let fail = true;
  const p = await pilot({ history: () => (fail ? jsonRes(500, { error: 'server' }) : jsonRes(200, HISTORY)) });
  await p.openProgress();
  p.view.querySelector('.p5-pr-btn').click();
  await flush();
  assert.match(p.sheet.textContent, /Não foi possível carregar a evolução/);
  fail = false;
  p.button(p.sheet, 'Tentar novamente').click();
  await flush();
  assert.ok(p.sheet.querySelector('.p5-chart-svg'));
});

test('guides: eight topics and no innerHTML', () => {
  assert.deepEqual(Guides.TOPICS.map((t) => t.id),
    ['rir', 'progression', 'volume', 'warmup_feeder', 'rest', 'nutrition', 'e1rm', 'leagues']);
  assert.doesNotMatch(read('src/guides.js'), /innerHTML|insertAdjacentHTML|fetch\(/);
});

test('guides: account menu opens the index; topic and index navigate; Escape closes', async () => {
  const p = await pilot();
  p.$('btn-account-menu').click();
  p.$('btn-guides').click();
  assert.equal(p.$('account-menu').hidden, true);
  assert.equal(p.$('sheet-title').textContent, 'Guias rápidos');
  assert.equal(p.sheet.querySelectorAll('.guide-item').length, 8);

  for (const topic of Guides.TOPICS) {
    p.sheet.querySelectorAll('.guide-item').find((b) => b.getAttribute('data-guide') === topic.id).click();
    assert.equal(p.$('sheet-title').textContent, topic.title);
    p.button(p.sheet, 'Voltar aos guias').click();
    p.timers.run(100);
    assert.equal(p.doc.activeElement.getAttribute('data-guide'), topic.id, 'focus returns to the item');
  }

  p.key('Escape');
  assert.equal(p.sheet.hidden, true);
  assert.equal(p.doc.activeElement, p.$('btn-account-menu'));
});

test('guides: each "?" opens its topic without triggering what surrounds it', async () => {
  const p = await pilot();
  const help = (root, id) => root.querySelectorAll('.guide-help-btn').find((b) => b.getAttribute('data-guide') === id);
  const check = (id) => {
    const btn = help(p.view, id);
    assert.ok(btn, `trigger for ${id}`);
    let bubbled = 0;
    const count = () => { bubbled++; };
    btn.parentNode.addEventListener('click', count);
    btn.click();
    btn.parentNode.removeEventListener('click', count);
    assert.equal(bubbled, 0, `${id} stops propagation`);
    assert.equal(p.$('sheet-title').textContent, Guides.TOPICS.find((t) => t.id === id).title);
    assert.ok(p.button(p.sheet, 'Ver todos os guias'));
    p.key('Escape');
    assert.equal(p.doc.activeElement, btn);
  };
  check('volume');
  assert.equal(help(p.view, 'volume').parentNode.getAttribute('class'), 'body-panel-wrap');
  check('rir');
  assert.equal(p.view.querySelectorAll('.guide-help-btn').filter((b) => b.getAttribute('data-guide') === 'rir').length,
    p.view.querySelectorAll('.card.is-open').length, 'one RIR "?" per open card, not per series');
  check('progression');
  p.$('tab-food').click();
  await flush();
  check('nutrition');

  // Interactive content cannot nest: it breaks the accessibility tree (VoiceOver on iOS).
  const noInteractiveAncestor = () => {
    const all = p.view.querySelectorAll('.guide-help-btn');
    assert.ok(all.length);
    for (const btn of all) {
      for (let el = btn.parentNode; el && el.tagName; el = el.parentNode) {
        assert.ok(!['BUTTON', 'SUMMARY'].includes(el.tagName), `${btn.getAttribute('data-guide')} inside ${el.tagName}`);
      }
    }
  };
  noInteractiveAncestor();
  p.$('tab-workout').click();
  await flush();
  noInteractiveAncestor();
  p.$('tab-food').click();
  await flush();

  help(p.view, 'nutrition').click();
  p.button(p.sheet, 'Ver todos os guias').click();
  assert.equal(p.$('sheet-title').textContent, 'Guias rápidos');
});

test('guides: half sets for secondary muscles are only promised where the backend counts them', async () => {
  const volumeText = (doc) => {
    doc.querySelectorAll('.guide-help-btn').find((b) => b.getAttribute('data-guide') === 'volume').click();
    return doc.getElementById('sheet').textContent;
  };
  const web = await pilot();
  assert.match(volumeText(web.doc), /0,5/);
  const tg = await boot({ scripts: ['guides.js'], globals: (ctx) => ({ ShapeBody: bodyStub(ctx) }) });
  const text = volumeText(tg.doc);
  assert.match(text, /conta 1 série/);
  assert.doesNotMatch(text, /0,5/);
});

test('PRs: a bodyweight record shows reps, without 0 kg or e1RM', async () => {
  const p = await pilot({
    prs: [{ ...pr('Barra fixa', 'Costas', 2, 0), bestKg: 0, bestReps: 12 }],
    history: () => jsonRes(200, { sessions: [
      { date: daysAgo(2), work: [{ kg: 0, reps: 12 }] },
      { date: daysAgo(9), work: [{ kg: 0, reps: 10 }] },
    ] }),
  });
  await p.openProgress();
  const row = p.view.querySelector('.p5-pr-btn');
  assert.match(row.textContent, /12 reps/);
  assert.doesNotMatch(row.textContent, /kg|e1RM/);
  row.click();
  await flush();
  const best = p.sheet.querySelector('.p5-evo-best').textContent;
  assert.match(best, /Melhor: 12 reps · /);
  assert.doesNotMatch(best, /kg|e1RM/);
  assert.equal(p.sheet.querySelector('.p5-chart-current').textContent, '12 reps');
  assert.equal(p.sheet.querySelector('.p5-evo-caption').textContent, 'Últimas 2 sessões');
});

test('PRs: unloaded sessions of a mixed exercise stay off the e1RM curve', async () => {
  const p = await pilot({
    history: () => jsonRes(200, { sessions: [
      { date: daysAgo(1), work: [{ kg: 0, reps: 12 }] },
      { date: daysAgo(5), work: [{ kg: 10, reps: 6 }] },
      { date: daysAgo(9), work: [{ kg: 5, reps: 6 }] },
    ] }),
  });
  await p.openProgress();
  p.view.querySelector('.p5-pr-btn').click();
  await flush();
  assert.equal(p.sheet.querySelectorAll('.p5-chart-dot').length, 2);
  assert.equal(p.sheet.querySelector('.p5-chart-current').textContent, '12,0 kg');
  assert.equal(p.sheet.querySelector('.p5-evo-caption').textContent, 'Últimas 3 sessões · sem carga fora da curva: 1');
  assert.equal(p.sheet.querySelectorAll('.p5-evo-list li').length, 3, 'the list keeps every session');
});

// dd/mm, plus the year when it is not this year's: records span the whole history.
const recordDay = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + (iso.slice(0, 4) === today().slice(0, 4) ? '' : '/' + iso.slice(0, 4));
const recordRows = (sheet) => sheet.querySelectorAll('.p5-evo-record')
  .map((row) => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]);

test('PRs: the evolution sheet names the e1RM, load and reps records, each from its own set', async () => {
  const records = {
    e1rm: { kg: 80, reps: 8, e1rm: 101.33, date: daysAgo(2), source: 'constructor' },
    load: { kg: 90, reps: 1, date: daysAgo(400) },
    reps: { kg: 50, reps: 15, date: daysAgo(20), source: 'import_hevy' },
  };
  const p = await pilot({ prs: [{ ...pr('Supino inclinado', 'Peito', 2, 101.33), records }] });
  await p.openProgress();
  const row = p.view.querySelector('.p5-pr-btn');
  assert.match(row.textContent, /80 kg × 8/);
  assert.doesNotMatch(row.textContent, /carga|repetições|90 kg|15 reps/, 'the list keeps one line per exercise');

  row.click();
  await flush();
  assert.equal(p.sheet.querySelector('.p5-evo-best').textContent, 'Recordes de todo o histórico');
  assert.deepEqual(recordRows(p.sheet), [
    ['Força estimada (e1RM)', '101,3 kg · 80 kg × 8 · ' + recordDay(daysAgo(2))],
    ['Maior carga', '90 kg × 1 · ' + recordDay(daysAgo(400))],
    ['Mais repetições', '15 reps com 50 kg · ' + recordDay(daysAgo(20)) + ' · Hevy'],
  ]);
  assert.match(recordDay(daysAgo(400)), /^\d{2}\/\d{2}\/\d{4}$/);
  assert.ok(p.sheet.querySelector('.p5-chart-svg'), 'the evolution still loads below');
});

test('PRs: a loadless exercise shows its real best reps and their day, with no load or e1RM', async () => {
  const records = { e1rm: null, load: null, reps: { kg: 0, reps: 15, date: daysAgo(45) } };
  const p = await pilot({
    // The older fields describe the latest session (11 reps, 2 days ago).
    prs: [{ ...pr('Barra fixa', 'Costas', 2, 0), bestKg: 0, bestReps: 11, records }, pr('Remada curvada', 'Costas', 10, 90)],
    history: () => jsonRes(200, { sessions: [{ date: daysAgo(2), work: [{ kg: 0, reps: 11 }] }] }),
  });
  await p.openProgress();
  assert.deepEqual(p.names(), ['Remada curvada', 'Barra fixa'], 'ordered by the day of the record');
  const row = p.view.querySelectorAll('.p5-pr-btn')[1];
  assert.match(row.textContent, new RegExp('15 reps.*' + recordDay(daysAgo(45))));
  assert.doesNotMatch(row.textContent, /kg|e1RM|Recente|11 reps/);

  row.click();
  await flush();
  assert.deepEqual(recordRows(p.sheet), [['Mais repetições', '15 reps · ' + recordDay(daysAgo(45))]]);
  assert.doesNotMatch(p.sheet.querySelector('.p5-evo-records').textContent, /kg|e1RM|carga/);
});

test('PRs: without valid records (older API) the sheet keeps its single best line', async () => {
  const broken = {
    e1rm: { kg: 'x', reps: 8, e1rm: 90, date: daysAgo(2) },
    load: { kg: 0, reps: 3, date: daysAgo(2) },
    reps: { kg: 0, reps: 0, date: 'ontem' },
  };
  const outsideLimits = {
    load: { kg: 1001, reps: 1, date: daysAgo(2) },
    reps: { kg: 0, reps: 101, date: daysAgo(2) },
  };
  for (const records of [undefined, null, [], 'x', broken, outsideLimits]) {
    const p = await pilot({ prs: [{ ...pr('Barra fixa', 'Costas', 2, 0), bestKg: 0, bestReps: 12, records }] });
    await p.openProgress();
    const row = p.view.querySelector('.p5-pr-btn');
    assert.match(row.textContent, /12 reps/, String(records));
    row.click();
    await flush();
    assert.equal(p.sheet.querySelector('.p5-evo-records'), null, String(records));
    assert.match(p.sheet.querySelector('.p5-evo-best').textContent, /^Melhor: 12 reps · /);
  }
});

test('guides: the "?" also works inside Telegram', async () => {
  const app = await boot({ scripts: ['guides.js'], globals: (ctx) => ({ ShapeBody: bodyStub(ctx) }) });
  const btn = app.doc.querySelector('.guide-help-btn');
  assert.ok(btn);
  btn.click();
  assert.equal(app.doc.getElementById('sheet').hidden, false);
});

test('guides and PR controls keep 44px targets', () => {
  const css = read('styles.css');
  const rule = (sel) => new RegExp(`\\n${sel.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css.replace(/\r/g, ''))[1];
  assert.match(rule('.guide-help-btn'), /width: 44px;\s*height: 44px/);
  assert.match(rule('.p5-pr-btn'), /min-height: 54px/);
  assert.match(rule('.p5-pr-more'), /min-height: 44px/);
});
