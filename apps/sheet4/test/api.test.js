'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot, plain } = require('./core_helpers');
const { FOODS } = require('./food_helpers');

/** Tuesday. O001/M001 from 15/09; F001 15/09–27/09, F002 from 28/09 (workout_helpers plans). */
const NOW = '2026-10-20T15:00:00-03:00';
const KEY = 'test-key';

const planRow = (id, start, end, status, session, exercise, group, extra) => Object.assign({
  id, legacyStart: start, start, end, status, session, exercise, group,
  workSetsAdapt: 1, workSetsRegular: 2, repsMin: 6, repsMax: 10, rirAdapt: 3, rirRegular: 1, restS: 150,
  notes: '1 aquecimento + 1 feeder + 2 work sets',
}, extra || {});

function tabs() {
  return {
    objectives: [{ id: 'O001', name: 'Recomposição corporal', analysisType: 'recomposicao', start: '2026-09-15', status: 'Vigente', goal: 'M001', plan: 'F002' }],
    goals: [{ id: 'M001', objective: 'O001', start: '2026-09-15', status: 'Vigente', kcal: 2400, protein: 140, proteinMin: 135, proteinMax: 145, fat: 65, carbs: 313.75 }],
    plans: [
      planRow('F001', '2026-09-15', '2026-09-27', 'Encerrada', 'Upper', 'Supino reto', 'Peito'),
      planRow('F002', '2026-09-28', null, 'Vigente', 'Upper', 'Supino inclinado', 'Peito'),
      planRow('F002', '2026-09-28', null, 'Vigente', 'Upper', 'Puxada aberta', 'Costas'),
      planRow('F002', '2026-09-28', null, 'Vigente', 'Lower', 'Leg press', 'Quadríceps'),
    ],
    exercises: [
      { name: 'Supino inclinado', group: 'Peito' }, { name: 'Puxada aberta', group: 'Costas' },
      { name: 'Leg press', group: 'Quadríceps' }, { name: 'Supino reto', group: 'Peito' },
    ],
    workouts: [], diary: [], reviews: [], measures: [], weeks: [], evolution: [],
    food: [], foods: FOODS.map((f) => ({ ...f })), favorites: [], ingredients: [],
  };
}

function setup(opts = {}) {
  const ctx = boot({
    tabs: Object.assign(tabs(), opts.tabs || {}),
    config: Object.assign({ 'client.name': 'Cliente Teste', 'routine.sessionRotation': 'Upper, Lower', 'routine.strengthPerWeek': 3 }, opts.config || {}),
    now: opts.now || NOW,
    properties: { SHEET_API_KEY: KEY },
  });
  ctx.api = (op, args, requestId) => plain(ctx.SheetApi.run(op, args, requestId));
  ctx.http = (body) => plain(JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).getContent()));
  return ctx;
}

const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.errors)); return r.result; };
const codes = (r) => r.errors.map((e) => `${e.path}:${e.code}`);
const UPPER = [
  { name: 'Supino inclinado', warmup: { kg: 20, reps: 12 }, feeder: { kg: 40, reps: 5 }, work: [{ kg: 60, reps: 8, rir: 2 }, { kg: 62.5, reps: 8, rir: 1 }] },
  { name: 'Puxada aberta', work: [{ kg: 50, reps: 10 }, { kg: 50, reps: 9, rir: 0 }] },
];

/* Envelope and auth ------------------------------------------------------------------------------ */

test('doPost: key check, JSON errors, unknown envelope fields and ops', () => {
  const ctx = setup();
  assert.deepEqual(codes(ctx.http('not json')), ['body:invalid_json']);
  assert.deepEqual(codes(ctx.http([1])), ['body:wrong_type']);
  assert.deepEqual(codes(ctx.http({ key: 'nope', op: 'catalog' })), ['key:unauthorized']);
  assert.deepEqual(codes(ctx.http({ op: 'catalog' })), ['key:unauthorized']);
  assert.deepEqual(codes(ctx.http({ key: KEY, op: 'catalog', extra: 1 })), ['extra:unknown_field']);
  const bad = ctx.http({ key: KEY, op: 'drop.table' });
  assert.deepEqual(codes(bad), ['op:unknown_op']);
  assert.match(bad.errors[0].message, /aceitas: catalog, diary\.upsert/);
  assert.equal(ctx.http({ key: KEY, op: 'catalog' }).ok, true);
});

test('doPost without the Script Property answers internal, never an HTML page', () => {
  const ctx = setup();
  ctx.PropertiesService.getScriptProperties().deleteProperty('SHEET_API_KEY');
  const r = ctx.http({ key: '', op: 'catalog' });
  assert.deepEqual(codes(r), ['key:internal']);
});

/* catalog ---------------------------------------------------------------------------------------- */

test('catalog.weeklySessions: four Monday-based counts across New Year, through today', () => {
  const done = 'Concluído';
  const partial = 'Parcial';
  const row = (date, session, sessionState = done, exercise = 'Supino inclinado') => ({
    date, session, sessionState, exercise,
  });
  const ctx = setup({ now: '2027-01-06T15:00:00-03:00', tabs: { workouts: [
    row('2027-01-06', 'Upper'),
    row('2026-12-13', 'Upper'),
    row('2026-12-14', 'Upper'),
    row('2026-12-20', 'Upper'),
    row('2026-12-21', 'Upper', partial),
    row('2027-01-03', 'Upper', partial),
    row('2027-01-03', 'Upper'),
    row('2027-01-03', ' úPPER ', done, 'Puxada aberta'),
    row('2027-01-04', 'Upper'),
    row('2027-01-06', 'Lower', done, 'Leg press'),
    row('2027-01-07', 'Lower', done, 'Leg press'),
  ] } });
  const concluded = ctx.Workouts.concluded;
  let historyCalls = 0;
  ctx.Workouts.concluded = (rows, today) => {
    historyCalls += 1;
    return concluded(rows, today);
  };
  const catalog = ok(ctx.api('catalog', {}));
  assert.deepEqual(catalog.weeklySessions, [2, 0, 1, 3]);
  assert.equal(catalog.nextSession, 'Upper');
  assert.equal(historyCalls, 1);
  const empty = setup();
  assert.deepEqual(ok(empty.api('catalog', {})).weeklySessions, [0, 0, 0, 0]);
});

test('catalog foodTable: one food read, valid rows only, exact stored values and nullable household', () => {
  const ctx = setup();
  const read = ctx.Foods.all;
  let reads = 0;
  ctx.Foods.all = () => { reads++; return read(); };
  const c = ok(ctx.api('catalog', {}));
  assert.equal(reads, 1);
  assert.deepEqual(c.foods, FOODS.map((f) => f.name));
  assert.equal(c.foodTable.length, FOODS.length - 1);
  assert.deepEqual(c.foodTable[0], ['Ovo inteiro cozido', 'g', 100, 146, 13.3, 0.6, 9.5, 'un', 50]);
  assert.deepEqual(c.foodTable[1], ['Arroz branco cozido', 'g', 100, 128, 2.5, 28.1, 0.2, null, null]);
  assert.equal(typeof c.timings.foodTable, 'number');
  assert.equal(typeof c.timings.foodsRead, 'number');
});

test('catalog through the API equals the catalog computed without the read memory, with fewer sheet lookups', () => {
  const ctx = setup();
  const ss = ctx.SpreadsheetApp.getActive();
  const real = ss.getSheetByName.bind(ss);
  let lookups = 0;
  ss.getSheetByName = (name) => { lookups++; return real(name); };
  const strip = (c) => { const o = JSON.parse(JSON.stringify(c)); delete o.timings; return o; };
  const served = strip(ok(ctx.api('catalog', {})));
  const servedLookups = lookups;
  lookups = 0;
  const direct = strip(ctx.SheetApi.catalog_());
  assert.deepEqual(served, direct);
  assert.ok(servedLookups < lookups / 2, `${servedLookups} lookups served, ${lookups} without the memory`);
  assert.equal(ctx.Tabs.snapshot_, null);
});

test('catalog: today, client, phase in force with targets, rotation, next session, plan, foods', () => {
  const ctx = setup();
  const c = ok(ctx.api('catalog', {}));
  assert.equal(c.today, '2026-10-20');
  assert.equal(c.timezone, 'America/Sao_Paulo');
  assert.equal(c.client.name, 'Cliente Teste');
  assert.equal(c.phase.objective.id, 'O001');
  assert.equal(c.phase.objective.start, '2026-09-15');
  assert.equal(c.phase.goal.kcal, 2400);
  assert.equal(c.phase.goal.proteinMin, 135);
  assert.equal(c.phase.plan.id, 'F002');
  assert.deepEqual(c.sessions, ['Upper', 'Lower']);
  assert.equal(c.nextSession, 'Upper');
  assert.equal(c.trainingPhase, 'Regular');
  assert.deepEqual(c.exercises.slice(0, 2), [{ name: 'Supino inclinado', group: 'Peito' }, { name: 'Puxada aberta', group: 'Costas' }]);
  assert.deepEqual(c.plan.map((r) => [r.session, r.exercise, r.sets, r.repsMin, r.repsMax, r.rirMax]),
    [['Upper', 'Supino inclinado', 2, 6, 10, 1], ['Upper', 'Puxada aberta', 2, 6, 10, 1], ['Lower', 'Leg press', 2, 6, 10, 1]]);
  assert.equal(c.plan[0].prescription, '2×6–10 · RIR 0–1 · 150 s');
  assert.ok(c.foods.includes('Arroz branco cozido'));
  assert.deepEqual(c.foodLog, ['Não informado', 'Parcial', 'Completo']);
  assert.deepEqual(c.recent, []);
  assert.equal(c.lastWorkout, null);
  assert.deepEqual(codes(ctx.api('catalog', { x: 1 })), ['args.x:unknown_field']);
});

/* diary.upsert ----------------------------------------------------------------------------------- */

test('diary.upsert writes 4.0 fields through Diary.save, stamps ids, returns writeId; empty never erases, null clears', () => {
  const ctx = setup();
  const r = ok(ctx.api('diary.upsert', {
    date: '2026-10-19',
    fields: { weightKg: 82.4, waistCm: 84, sleepH: 7.5, steps: 8000, activityMin: 60, activity: 'Muay Thai', pain: 0, foodLog: 'Completo', hunger: 3 },
  }));
  assert.equal(r.date, '2026-10-19');
  assert.deepEqual(r.fields, { weightKg: 82.4, waistCm: 84, sleepH: 7.5, steps: 8000, activityMin: 60, activity: 'Muay Thai', pain: 0, foodLog: 'Completo', hunger: 3 });
  assert.deepEqual(r.ids, { objective: 'O001', goal: 'M001', plan: 'F002' });
  assert.equal(r.dayState, 'Completo');
  assert.ok(r.writeId);
  const day = ctx.Days.get('2026-10-19');
  assert.equal(day.pain, 0, 'zero is kept');
  // A second write with other fields keeps the first ones; null clears one.
  const r2 = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { sleepH: 6, waistCm: null } }));
  assert.deepEqual(r2.fields, { sleepH: 6, waistCm: null });
  assert.deepEqual(plain(r2.changed).sort(), ['sleepH', 'waistCm']);
  const after = ctx.Days.get('2026-10-19');
  assert.equal(after.weightKg, 82.4);
  assert.equal(after.waistCm, null);
  // Same values again: nothing written, no writeId.
  const r3 = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { sleepH: 6 } }));
  assert.equal(r3.writeId, undefined);
  // The running week was refreshed by the action commit.
  assert.equal(ctx.Tabs.read('weeks').length, 1);
});

test('diary.upsert validation: all errors at once, strict types, nothing written', () => {
  const ctx = setup();
  const r = ctx.api('diary.upsert', {
    date: '2026-10-21',
    fields: { weightKg: '82,4', sleepH: 30, steps: 10.5, foodLog: 'completo', muayThai: true, notes: ' ', activity: 5 },
    extra: 1,
  });
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r).sort(), [
    'args.date:date_in_future', 'args.extra:unknown_field', 'args.fields.activity:wrong_type', 'args.fields.foodLog:not_in_catalog',
    'args.fields.muayThai:unknown_field', 'args.fields.notes:empty', 'args.fields.sleepH:out_of_range',
    'args.fields.steps:wrong_type', 'args.fields.weightKg:wrong_type',
  ]);
  assert.equal(ctx.Tabs.read('diary').length, 0);
  assert.equal(ctx.Tabs.findSheet('log') ? ctx.Tabs.read('log').length : 0, 0);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-02-30', fields: {} })), ['args.date:invalid_date', 'args.fields:empty']);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '1900-01-01', fields: { sleepH: 7 } })), ['args.date:invalid_date']);
});

test('diary.upsert waterL: litres in 0–20; a Diário without the column refuses until Reaplicar layout adds it', () => {
  const ctx = setup();
  const r = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterL: 2.5 } }));
  assert.deepEqual(r.fields, { waterL: 2.5 });
  assert.equal(ctx.Days.get('2026-10-19').waterL, 2.5);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterL: 25 } })), ['args.fields.waterL:out_of_range']);

  // A spreadsheet set up before the column existed: empty header cell, as an older deployment left it.
  const old = setup();
  const sheet = old.Tabs.sheet('diary');
  const spec = old.Tabs.get('diary');
  sheet.getRange(spec.headerRow, old.Tabs.headerMap('diary').waterL).setValue('');
  old.Tabs.invalidate();
  ok(old.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82 } }));
  const refused = old.api('diary.upsert', { date: '2026-10-19', fields: { waterL: 2 } });
  assert.equal(refused.ok, false);
  assert.match(JSON.stringify(refused.errors), /Reaplicar layout/);
  const report = { columnsAdded: {} };
  old.Setup.addMissingColumns_('diary', report);
  assert.deepEqual(plain(report.columnsAdded), { 'Diário': ['Água L'] });
  ok(old.api('diary.upsert', { date: '2026-10-19', fields: { waterL: 2 } }));
  assert.equal(old.Days.get('2026-10-19').waterL, 2);
  assert.equal(old.Days.get('2026-10-19').weightKg, 82);
});

/* workout.upsert --------------------------------------------------------------------------------- */

test('workout.upsert: warm-up/feeder apart, work sets with RIR, Parcial, then complete; previous and comparison', () => {
  const ctx = setup();
  ok(ctx.api('workout.upsert', {
    date: '2026-10-13', session: 'Upper', complete: true,
    exercises: [{ name: 'Supino inclinado', work: [{ kg: 60, reps: 8, rir: 2 }, { kg: 60, reps: 7, rir: 1 }] }],
  }));
  const r = ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'upper', exercises: UPPER }));
  assert.equal(r.session, 'Upper');
  assert.equal(r.state, 'Parcial');
  assert.equal(r.plan, 'F002');
  assert.equal(r.objective, 'O001');
  assert.ok(r.writeId);
  const supino = r.exercises[0];
  assert.deepEqual(supino.warmup, { kg: 20, reps: 12 });
  assert.deepEqual(supino.feeder, { kg: 40, reps: 5 });
  assert.deepEqual(supino.work, [{ kg: 60, reps: 8, rir: 2 }, { kg: 62.5, reps: 8, rir: 1 }]);
  assert.equal(supino.volume, 980, 'only work sets count');
  assert.equal(supino.group, 'Peito');
  assert.deepEqual(supino.previous.work, [{ kg: 60, reps: 8, rir: 2 }, { kg: 60, reps: 7, rir: 1 }]);
  assert.equal(supino.previous.date, '2026-10-13');
  assert.equal(supino.comparison, 'progressed');
  assert.deepEqual(r.exercises[1].work, [{ kg: 50, reps: 10, rir: null }, { kg: 50, reps: 9, rir: 0 }]);
  const row = ctx.Tabs.read('workouts').find((x) => x.exercise === 'Supino inclinado' && ctx.Dates.key(x.date) === '2026-10-20');
  assert.equal(row.sessionState, 'Parcial');
  assert.equal(row.warmupKg, 20);
  assert.equal(row.rir2, 1);
  // A correction resending only the work sets keeps warm-up and feeder; complete concludes the session.
  const c = ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', complete: true, exercises: [{ name: 'Supino inclinado', work: [{ kg: 62.5, reps: 8, rir: 1 }] }] }));
  assert.equal(c.state, 'Concluído');
  assert.equal(c.next, 'Lower');
  assert.deepEqual(c.exercises[0].warmup, { kg: 20, reps: 12 });
  assert.deepEqual(c.exercises[0].work, [{ kg: 62.5, reps: 8, rir: 1 }]);
  assert.ok(ctx.Tabs.read('workouts').filter((x) => ctx.Dates.key(x.date) === '2026-10-20').every((x) => x.sessionState === 'Concluído'));
  assert.equal(ctx.Days.get('2026-10-20').sessions, 1);
  // complete with no exercises concludes what was saved (no-op here) and still answers.
  assert.equal(ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', complete: true, exercises: [] })).state, 'Concluído');
});

test('workout.upsert validation: paths, suggestions, 1–2 work sets, nothing written', () => {
  const ctx = setup();
  const r = ctx.api('workout.upsert', {
    date: '2026-10-20', session: 'Uper', phase: 'Regular',
    exercises: [
      { name: 'puxada', work: [{ kg: 50, reps: 10 }] },
      { name: 'Supino inclinado', sets: [], work: [{ kg: 60, reps: 8 }, { kg: 60, reps: 8 }, { kg: 60, reps: 8 }] },
      { name: 'Leg press', warmup: { kg: 40 }, work: [{ kg: '100', reps: 0, rir: 11 }] },
      { name: 'Leg press', work: [] },
    ],
  });
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r), [
    'args.phase:unknown_field', 'args.session:not_in_catalog', 'args.exercises[0].name:not_in_catalog',
    'args.exercises[1].sets:unknown_field', 'args.exercises[1].work:out_of_range',
    'args.exercises[2].warmup.reps:required', 'args.exercises[2].work[0].kg:wrong_type',
    'args.exercises[2].work[0].reps:out_of_range', 'args.exercises[2].work[0].rir:out_of_range',
    'args.exercises[3].name:duplicate', 'args.exercises[3].work:out_of_range',
  ]);
  const byPath = Object.fromEntries(r.errors.map((e) => [e.path, e]));
  assert.equal(byPath['args.session'].suggestions[0], 'Upper');
  assert.deepEqual(byPath['args.exercises[0].name'].suggestions, ['Puxada aberta']);
  assert.equal(ctx.Tabs.read('workouts').length, 0);
  assert.deepEqual(codes(ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', exercises: [] })), ['args.exercises:out_of_range']);
});

/* food.add --------------------------------------------------------------------------------------- */

test('food.add: catalogue food, household unit (estimated), no-calc; macros, Cálculo/Fonte and day totals', () => {
  const ctx = setup();
  const r = ok(ctx.api('food.add', {
    date: '2026-10-20', meal: 'Almoço',
    items: [
      { food: 'arroz branco cozido', qty: 150, unit: 'g' },
      { food: 'Ovo inteiro cozido', qty: 2, unit: 'un' },
      { description: 'Pastel de feira' },
    ],
  }));
  assert.ok(r.writeId);
  assert.deepEqual(r.items.map((i) => [i.food, i.qty, i.unit, i.calc, i.source]), [
    ['Arroz branco cozido', 150, 'g', 'Calculado', 'TACO/fonte confiável'],
    ['Ovo inteiro cozido', 100, 'g', 'Estimado', 'TACO/fonte confiável'],
    ['Pastel de feira', null, null, 'Sem cálculo', 'Pendente'],
  ]);
  assert.equal(r.items[0].kcal, 192);
  assert.equal(r.items[2].kcal, null, 'sem cálculo is never 0');
  assert.deepEqual([r.totals.kcal, r.totals.noCalcItems, r.totals.estimatedItems], [338, 1, 1]);
  assert.equal(r.dayState, 'Parcial');
  assert.equal(ctx.Days.get('2026-10-20').kcal, 338);
  // One action: undo removes the three rows and the totals.
  ok(ctx.api('write.undo', { writeId: r.writeId }));
  assert.equal(ctx.Tabs.read('food').length, 0);
});

test('food.add validation: unknown food with suggestions, impossible unit, incomplete catalogue row, item forms', () => {
  const ctx = setup();
  const r = ctx.api('food.add', {
    date: '2026-10-20',
    items: [
      { food: 'Arroz branco', qty: 100 },
      { food: 'Leite desnatado', qty: 200, unit: 'g' },
      { food: 'Granola sem cadastro completo', qty: 40, unit: 'g' },
      { food: 'Aveia em flocos', favorite: 'X' },
      { favorite: 'Nada' },
      { food: 'Aveia em flocos', qty: '40' },
    ],
  });
  assert.deepEqual(codes(r), [
    'args.meal:required', 'args.items[0].food:not_in_catalog', 'args.items[1].unit:invalid_unit',
    'args.items[2].food:incomplete_food', 'args.items[3]:conflict', 'args.items[4].favorite:not_in_catalog',
    'args.items[5].qty:wrong_type',
  ]);
  assert.ok(r.errors[1].suggestions.includes('Arroz branco cozido'));
  assert.match(r.errors[2].message, /sem densidade/);
  assert.equal(ctx.Tabs.read('food').length, 0);
});

test('food.add with a favourite × portions expands one row per ingredient', () => {
  const ctx = setup({
    tabs: {
      favorites: [{ name: 'Café padrão', version: 'v1' }],
      ingredients: [
        { favorite: 'Café padrão', food: 'Pão integral', qty: 50, unit: 'g', version: 'v1', check: 'Calculado' },
        { favorite: 'Café padrão', food: 'Leite desnatado', qty: 200, unit: 'ml', version: 'v1', check: 'Calculado' },
      ],
    },
  });
  const r = ok(ctx.api('food.add', { date: '2026-10-20', meal: 'Café da manhã', items: [{ favorite: 'cafe padrao', portions: 2 }] }));
  assert.deepEqual(r.items.map((i) => [i.food, i.qty, i.favorite]), [['Pão integral', 100, 'Café padrão · v1'], ['Leite desnatado', 400, 'Café padrão · v1']]);
});

/* reads ----------------------------------------------------------------------------------------- */

test('day.get, diary.range, workout.range and exercise.history (work sets only)', () => {
  const ctx = setup();
  ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82, sleepH: 7 } }));
  ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 81.8 } }));
  ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', exercises: UPPER }));
  ok(ctx.api('food.add', { date: '2026-10-20', meal: 'Almoço', items: [{ food: 'Arroz branco cozido', qty: 100 }] }));

  const d = ok(ctx.api('day.get', { date: '2026-10-20' }));
  assert.deepEqual(d.diary, { weightKg: 81.8 });
  assert.deepEqual(d.ids, { objective: 'O001', goal: 'M001', plan: 'F002' });
  assert.equal(d.totals.kcal, 128);
  assert.equal(d.food[0].food, 'Arroz branco cozido');
  assert.equal(d.workout[0].session, 'Upper');
  assert.equal(d.workout[0].state, 'Parcial');
  assert.deepEqual(d.workout[0].exercises[0].warmup, { kg: 20, reps: 12 });
  const empty = ok(ctx.api('day.get', { date: '2026-10-01' }));
  assert.deepEqual([empty.diary, empty.food, empty.workout, empty.dayState], [null, [], [], 'Sem registro']);
  assert.deepEqual(codes(ctx.api('day.get', { date: '2026-10-21' })), ['args.date:date_in_future']);

  const range = ok(ctx.api('diary.range', { from: '2026-10-19', to: '2026-10-25' }));
  assert.deepEqual(range.days.map((x) => [x.date, x.weightKg, x.sleepH]), [['2026-10-19', 82, 7], ['2026-10-20', 81.8, undefined]]);
  assert.deepEqual(codes(ctx.api('diary.range', { from: '2026-10-20', to: '2026-10-19' })), ['args.to:invalid_range']);
  assert.deepEqual(codes(ctx.api('diary.range', { from: '2026-01-01', to: '2026-10-19' })), ['args.to:out_of_range']);

  const w = ok(ctx.api('workout.range', { from: '2026-10-19', to: '2026-10-25' }));
  assert.deepEqual(w.rows.map((x) => [x.date, x.session, x.name, x.group, x.volume, x.state]), [
    ['2026-10-20', 'Upper', 'Supino inclinado', 'Peito', 980, 'Parcial'],
    ['2026-10-20', 'Upper', 'Puxada aberta', 'Costas', 950, 'Parcial'],
  ]);

  const h = ok(ctx.api('exercise.history', { name: 'supino inclinado' }));
  assert.equal(h.name, 'Supino inclinado');
  assert.deepEqual(h.sessions, [{ date: '2026-10-20', session: 'Upper', plan: 'F002', state: 'Parcial', equipment: null, work: [{ kg: 60, reps: 8, rir: 2 }, { kg: 62.5, reps: 8, rir: 1 }], volume: 980 }]);
  const bad = ctx.api('exercise.history', { name: 'Supino', limit: 0 });
  assert.deepEqual(codes(bad), ['args.name:not_in_catalog', 'args.limit:out_of_range']);
});

test('phase.get resolves ids and targets by date across a transition; week.get stored vs running', () => {
  const ctx = setup();
  ok(ctx.api('diary.upsert', { date: '2026-10-06', fields: { weightKg: 82 } }));
  ctx.Transition.apply({
    date: '2026-10-12', objective: { name: 'Ganho controlado', analysisType: 'ganho_controlado' },
    goal: { kcal: 2700, protein: 150, fat: 70 }, reason: 'Fim da recomposição',
  });
  ctx.Weeks.recomputeAll();
  const past = ok(ctx.api('phase.get', { date: '2026-10-05' }));
  assert.equal(past.objective.id, 'O001');
  assert.equal(past.objective.end, '2026-10-11');
  assert.equal(past.goal.id, 'M001');
  assert.equal(past.goal.kcal, 2400);
  assert.equal(past.plan.id, 'F002');
  assert.equal(past.recommendation.week, '2026-10-05');
  const now = ok(ctx.api('phase.get', { date: '2026-10-20' }));
  assert.deepEqual([now.objective.id, now.objective.name, now.objective.start, now.objective.analysisType], ['O002', 'Ganho controlado', '2026-10-12', 'ganho_controlado']);
  assert.equal(now.objective.days, 9);
  assert.deepEqual([now.goal.id, now.goal.kcal, now.goal.carbs], ['M002', 2700, 367.5]);
  const before = ok(ctx.api('phase.get', { date: '2026-09-01' }));
  assert.deepEqual([before.objective, before.goal, before.plan], [null, null, null]);
  const future = ok(ctx.api('phase.get', { date: '2026-12-01' }));
  assert.equal(future.objective.id, 'O002');

  const closed = ok(ctx.api('week.get', { date: '2026-10-08' }));
  assert.equal(closed.source, 'stored');
  assert.equal(closed.closed, true);
  assert.equal(closed.start, '2026-10-05');
  assert.equal(closed.objective, 'O001', 'a past week keeps the objective of its Sunday');
  assert.ok(closed.status);
  const running = ok(ctx.api('week.get', { date: '2026-10-20' }));
  assert.equal(running.source, 'computed');
  assert.equal(running.closed, false);
  assert.equal(running.objective, 'O002');
  assert.ok(running.recommendation);
});

/* write.undo and recent ------------------------------------------------------------------------ */

test('write.undo: last and by id, error codes mapped to args.writeId; catalog.recent lists the writes', () => {
  const ctx = setup();
  const a = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 82 } }));
  const b = ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', exercises: UPPER }));
  const recent = ok(ctx.api('catalog', {})).recent;
  assert.deepEqual(recent.map((x) => [x.writeId, x.op, x.date]), [[b.writeId, 'workout.upsert', '2026-10-20'], [a.writeId, 'diary.upsert', '2026-10-20']]);
  assert.deepEqual(recent[0].exercises, ['Supino inclinado', 'Puxada aberta']);
  assert.equal(recent[0].session, 'Upper');
  assert.match(recent[0].action, /^Bot: treino Upper 20\/10\/2026$/);

  const notLatest = ctx.api('write.undo', { writeId: a.writeId });
  assert.deepEqual(codes(notLatest), ['args.writeId:not_latest']);
  const u = ok(ctx.api('write.undo', { writeId: b.writeId }));
  assert.deepEqual([u.writeId, u.undone.op, u.undone.session, u.undone.date], [b.writeId, 'workout.upsert', 'Upper', '2026-10-20']);
  assert.equal(ctx.Tabs.read('workouts').length, 0);
  assert.deepEqual(codes(ctx.api('write.undo', { writeId: b.writeId })), ['args.writeId:already_undone']);
  assert.deepEqual(codes(ctx.api('write.undo', { writeId: 'zzz' })), ['args.writeId:not_found']);
  const last = ok(ctx.api('write.undo', {}));
  assert.deepEqual(last.undone.fields, ['weightKg']);
  assert.equal(ctx.Days.get('2026-10-20'), null);
  assert.deepEqual(codes(ctx.api('write.undo', {})), ['args:nothing_to_undo']);
  // Writes older than 30 minutes leave recent.
  ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { sleepH: 7 } }));
  ctx.__clock.advance(31 * 60 * 1000);
  assert.deepEqual(ok(ctx.api('catalog', {})).recent, []);
});

test('a domain refusal rolls the whole action back and answers rejected', () => {
  const ctx = setup({
    tabs: {
      favorites: [{ name: 'Lanche', version: 'v1' }],
      ingredients: [{ favorite: 'Lanche', food: 'Alimento apagado do catálogo', qty: 50, unit: 'g', version: 'v1', check: 'Calculado' }],
    },
  });
  const r = ctx.api('food.add', { date: '2026-10-20', meal: 'Lanche', items: [{ food: 'Arroz branco cozido', qty: 100 }, { favorite: 'Lanche' }] });
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r), ['args:rejected']);
  assert.match(r.errors[0].message, /Não foi possível lançar "Lanche · v1"/);
  assert.equal(ctx.Tabs.read('food').length, 0, 'the first item was rolled back too');
  assert.equal(ctx.Days.get('2026-10-20'), null);
});

/* requestId idempotency ------------------------------------------------------------------------- */

test('requestId validation: wrong_type, empty and too_long reported together with args errors', () => {
  const ctx = setup();
  assert.deepEqual(codes(ctx.http({ key: KEY, op: 'diary.upsert', requestId: 123, args: { date: '2026-10-20', fields: { weightKg: 82 } } })), ['requestId:wrong_type']);
  assert.deepEqual(codes(ctx.http({ key: KEY, op: 'diary.upsert', requestId: '   ', args: { date: '2026-10-20', fields: { weightKg: 82 } } })), ['requestId:empty']);
  assert.deepEqual(codes(ctx.http({ key: KEY, op: 'diary.upsert', requestId: 'x'.repeat(121), args: { date: '2026-10-20', fields: {} } })).sort(), ['args.fields:empty', 'requestId:too_long']);
  assert.equal(ctx.Tabs.read('diary').length, 0);
});

test('requestId idempotency: retrying food.add, diary.upsert and workout.upsert does not duplicate rows or actions', () => {
  const ctx = setup();

  // 1. food.add retry via doPost envelope
  const foodReq = {
    key: KEY,
    op: 'food.add',
    requestId: 'tg:101:food.add:abc',
    args: {
      date: '2026-10-20',
      meal: 'Almoço',
      items: [
        { food: 'arroz branco cozido', qty: 150, unit: 'g' },
        { food: 'Ovo inteiro cozido', qty: 2, unit: 'un' },
      ],
    },
  };
  const f1 = ok(ctx.http(foodReq));
  const f2 = ok(ctx.http(foodReq));
  assert.equal(f2.writeId, f1.writeId);
  assert.equal(f2.deduplicated, true);
  assert.deepEqual(f2.items, f1.items);
  assert.deepEqual(f2.totals, f1.totals);
  assert.equal(ctx.Tabs.read('food').length, 2, 'still 2 food rows, not 4');
  assert.equal(ctx.Days.get('2026-10-20').kcal, 338, 'day kcal not doubled');

  // 2. diary.upsert retry (even with different key order)
  const d1 = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 82.4, sleepH: 7.5 } }, 'tg:101:diary.upsert:def'));
  const d2 = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { sleepH: 7.5, weightKg: 82.4 } }, 'tg:101:diary.upsert:def'));
  assert.equal(d2.writeId, d1.writeId);
  assert.equal(d2.deduplicated, true);
  assert.deepEqual(d2.fields, d1.fields);
  assert.deepEqual(plain(d2.changed).sort(), ['sleepH', 'weightKg']);

  // 3. workout.upsert retry
  const w1 = ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'upper', exercises: UPPER, complete: true }, 'tg:101:workout.upsert:ghi'));
  const w2 = ok(ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', exercises: UPPER, complete: true }, 'tg:101:workout.upsert:ghi'));
  assert.equal(w2.writeId, w1.writeId);
  assert.equal(w2.deduplicated, true);
  assert.equal(w2.state, 'Concluído');
  assert.equal(w2.workVolume, w1.workVolume);
  assert.equal(w2.sessionsConcluded, w1.sessionsConcluded);
  assert.equal(w2.sessionsConcluded, 1);
  assert.deepEqual(w2.exercises, w1.exercises);
  assert.equal(ctx.ChangeLog.actions().length, 3, 'only 3 actions logged across 6 calls');

  // catalog.recent and write.undo do not leak internal requestId/sig fields
  const recent = ok(ctx.api('catalog', {})).recent;
  assert.equal(recent[0].requestId, undefined);
  assert.equal(recent[0].sig, undefined);
});

test('requestId idempotency holds for the retry window however many Log rows came after the write', () => {
  const ctx = setup();
  const args = { date: '2026-10-20', meal: 'Almoço', items: [{ food: 'Arroz branco cozido', qty: 150 }] };
  const first = ok(ctx.api('food.add', args, 'tg:42:food.add:late'));
  const filler = [];
  for (let i = 0; i < 450; i++) filler.push({ severity: 'Info', code: `f${i}`, tab: 'T', cell: 'A1', finding: 'x', action: '', state: 'Aberto' });
  ctx.Tabs.ensure('audit');
  ctx.ChangeLog.run('Outras gravações', () => ctx.Tabs.appendMany('audit', filler));
  assert.ok(ctx.Tabs.read('log').length > 400, 'the write is far beyond the last 200 Log rows');
  const retry = ok(ctx.api('food.add', args, 'tg:42:food.add:late'));
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.writeId, first.writeId);
  assert.equal(ctx.Tabs.read('food').length, 1, 'the meal is not appended twice');
  // The window is time based: a write older than it (and beyond the last rows) is no longer looked up.
  const old = new Date(Date.parse(NOW) - (ctx.SheetApi.REQUEST_ID_WINDOW_HOURS + 1) * 3600 * 1000);
  ctx.Tabs.read('log').filter((r) => r.action !== 'Outras gravações').forEach((r) => ctx.Tabs.update('log', r._row, { at: old }));
  ctx.Tabs.read('log').filter((r) => r.action === 'Outras gravações').slice(0, 300).forEach((r) => ctx.Tabs.update('log', r._row, { at: old }));
  assert.equal(ctx.SheetApi.findByRequestId_('tg:42:food.add:late'), null);
});

test('requestId conflict, user undo vs rolled-back partial failure, entryId lookup and log scan', () => {
  const ctx = setup({
    tabs: {
      favorites: [{ name: 'Lanche quebrado', version: 'v1' }],
      ingredients: [{ favorite: 'Lanche quebrado', food: 'Inexistente', qty: 50, unit: 'g', version: 'v1', check: 'Calculado' }],
    },
  });

  // 1. A failed write rolls back and strips requestId from its log rows, so retrying with the same requestId succeeds (B1)
  const bad = ctx.api('food.add', { date: '2026-10-20', meal: 'Lanche', items: [{ food: 'Arroz branco cozido', qty: 100 }, { favorite: 'Lanche quebrado' }] }, 'req-retry-after-fail');
  assert.equal(bad.ok, false);
  const fixed = ok(ctx.api('food.add', { date: '2026-10-20', meal: 'Lanche', items: [{ food: 'Arroz branco cozido', qty: 100 }] }, 'req-retry-after-fail'));
  assert.ok(fixed.writeId);
  assert.equal(ctx.Tabs.read('food').length, 1);

  // 2. Reusing the same requestId for a different payload or op is rejected with conflict
  const conflictPayload = ctx.api('food.add', { date: '2026-10-20', meal: 'Lanche', items: [{ food: 'Arroz branco cozido', qty: 200 }] }, 'req-retry-after-fail');
  assert.deepEqual(codes(conflictPayload), ['requestId:conflict']);
  const conflictOp = ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 80 } }, 'req-retry-after-fail');
  assert.deepEqual(codes(conflictOp), ['requestId:conflict']);

  // 3. M5: deleting an earlier food row shifts row numbers, but deduplicated food.add still resolves by entryId
  const second = ok(ctx.api('food.add', { date: '2026-10-20', meal: 'Jantar', items: [{ food: 'Ovo inteiro cozido', qty: 2, unit: 'un' }] }, 'req-second-food'));
  ctx.FoodLog.remove([6]);
  assert.equal(ctx.Tabs.read('food').length, 1);
  const secondRetry = ok(ctx.api('food.add', { date: '2026-10-20', meal: 'Jantar', items: [{ food: 'Ovo inteiro cozido', qty: 2, unit: 'un' }] }, 'req-second-food'));
  assert.equal(secondRetry.deduplicated, true);
  assert.deepEqual(secondRetry.items, second.items);

  // 4. B2: Undo error messages (not_latest / conflict) never leak requestId or sig
  const diaryWrite = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 82.0 } }, 'req-diary-secret-id'));
  const notLatest = ctx.api('write.undo', { writeId: second.writeId });
  assert.equal(notLatest.ok, false);
  assert.ok(!notLatest.errors[0].message.includes('req-diary-secret-id'));
  assert.ok(!notLatest.errors[0].message.includes('"sig"'));
  ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Diário').getRange('B6').setValue(99);
  const conflictUndo = ctx.api('write.undo', { writeId: diaryWrite.writeId });
  assert.equal(conflictUndo.ok, false);
  assert.ok(!conflictUndo.errors[0].message.includes('req-diary-secret-id'));
  assert.ok(!conflictUndo.errors[0].message.includes('"sig"'));
  ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Diário').getRange('B6').setValue(82.0);

  // 5. B1: After write.undo, a late redelivery of the same requestId returns deduplicated+undone without resurrecting the write
  ok(ctx.api('write.undo', { writeId: diaryWrite.writeId }));
  assert.equal(ctx.Days.get('2026-10-20').weightKg, null);
  const lateRedelivery = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 82.0 } }, 'req-diary-secret-id'));
  assert.equal(lateRedelivery.writeId, diaryWrite.writeId);
  assert.equal(lateRedelivery.deduplicated, true);
  assert.equal(lateRedelivery.undone, true);
  assert.equal(ctx.Days.get('2026-10-20').weightKg, null, 'undone write is not resurrected');

  // 6. M4: A write with a new requestId does 0 ChangeLog.decode calls while scanning Log
  let decodeCalls = 0;
  const origDecode = ctx.ChangeLog.decode;
  ctx.ChangeLog.decode = (t) => { decodeCalls += 1; return origDecode(t); };
  ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { sleepH: 8 } }, 'req-brand-new'));
  assert.equal(decodeCalls, 0, 'no Log JSON decoded on a fresh requestId');
});

test('catalog.recentGroups: work sets per muscle group over the last 7 days, most sets first', () => {
  const ctx = setup();
  assert.deepEqual(ok(ctx.api('catalog', {})).recentGroups, []);
  const names = ok(ctx.api('catalog', {})).plan.filter((r) => r.session === 'Upper' && r.group);
  const [first, second] = [names[0], names.find((r) => r.group !== names[0].group)];
  const set = { kg: 20, reps: 10 };
  // 8 days ago: outside the window. 6 days ago and today: inside.
  ok(ctx.api('workout.upsert', { date: '2026-10-12', session: 'Upper', exercises: [{ name: first.exercise, work: [set, set] }] }));
  ok(ctx.api('workout.upsert', { date: '2026-10-14', session: 'Upper', exercises: [{ name: first.exercise, work: [set] }] }));
  ok(ctx.api('workout.upsert', {
    date: '2026-10-20',
    session: 'Upper',
    exercises: [
      { name: first.exercise, work: [set], warmup: { kg: 10, reps: 10 } },
      { name: second.exercise, work: [set, set] },
    ],
  }));
  const got = ok(ctx.api('catalog', {})).recentGroups;
  assert.deepEqual(got, [first.group, second.group].sort().map((group) => ({ group, sets: 2 })));
});

test('catalog includes lastWork per plan row, todayDiary, and progressionSuggestions; food.copy, measures.upsert, foods.seed', () => {
  const ctx = setup({ config: { 'analysis.progressionSessions': 1, 'routine.loadIncrementKg': 2.5 } });

  // Log a workout on 2026-10-18 that hits top of rep range (10 reps) on Supino inclinado
  ok(ctx.api('workout.upsert', {
    date: '2026-10-18',
    session: 'Upper',
    complete: true,
    exercises: [
      { name: 'Supino inclinado', work: [{ kg: 60, reps: 10, rir: 1 }, { kg: 60, reps: 10, rir: 1 }] },
    ],
  }));
  ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { waterL: 2.0, steps: 6000 } }));

  const cat = ok(ctx.api('catalog', {}));
  assert.deepEqual(cat.todayDiary, { waterL: 2, steps: 6000 });
  assert.equal(cat.plan[0].lastWork.date, '2026-10-18');
  assert.equal(cat.plan[0].lastWork.text, '60 kg × 10 (RIR 1) · 60 kg × 10 (RIR 1)');
  assert.equal(cat.progressionSuggestions.length, 1);
  assert.equal(cat.progressionSuggestions[0].exercise, 'Supino inclinado');
  assert.equal(cat.progressionSuggestions[0].suggestedKg, 62.5);

  // food.copy copies a meal or whole day and supports undo + idempotency
  ok(ctx.api('food.add', {
    date: '2026-10-19',
    meal: 'Almoço',
    items: [{ food: 'Arroz branco cozido', qty: 150, unit: 'g' }],
  }));
  const cp1 = ok(ctx.api('food.copy', { from: '2026-10-19', to: '2026-10-20', meal: 'Almoço' }, 'req-copy-1'));
  const cp2 = ok(ctx.api('food.copy', { from: '2026-10-19', to: '2026-10-20', meal: 'Almoço' }, 'req-copy-1'));
  assert.equal(cp1.items.length, 1);
  assert.equal(cp1.items[0].food, 'Arroz branco cozido');
  assert.equal(cp2.deduplicated, true);
  assert.equal(cp2.writeId, cp1.writeId);

  // measures.upsert saves body circumferences, stamps objective, and supports idempotency
  const m1 = ok(ctx.api('measures.upsert', {
    date: '2026-10-20',
    fields: { waistCm: 83.5, chestCm: 102, armCm: 38.5, notes: 'Jejum' },
  }, 'req-meas-1'));
  const m2 = ok(ctx.api('measures.upsert', {
    date: '2026-10-20',
    fields: { waistCm: 83.5, chestCm: 102, armCm: 38.5, notes: 'Jejum' },
  }, 'req-meas-1'));
  assert.equal(m1.objective, 'O001');
  assert.deepEqual(m1.fields, { waistCm: 83.5, chestCm: 102, armCm: 38.5, notes: 'Jejum' });
  assert.equal(m2.deduplicated, true);

  // foods.seed inserts only non-existing valid foods
  const seedRes = ok(ctx.api('foods.seed', {
    foods: [
      { name: 'Arroz branco cozido', baseUnit: 'g', baseQty: 100, kcal: 128, protein: 2.5, carbs: 28.1, fat: 0.2, fiber: 1.6 },
      { name: 'Tilápia grelhada RU', baseUnit: 'g', baseQty: 100, kcal: 128, protein: 26, carbs: 0, fat: 2.7, fiber: 0, quality: 'TACO/fonte confiável' },
    ],
  }));
  assert.equal(seedRes.added, 1);
  assert.equal(seedRes.skipped, 1);
  assert.ok(ok(ctx.api('catalog', {})).foods.includes('Tilápia grelhada RU'));
});


/* User text starting with = + - @ stays literal ---------------------------------------------------- */

test('api writes: description, meal, item note and workout note starting with = + - @ round-trip as text', () => {
  const ctx = setup();
  const r = ok(ctx.api('food.add', {
    date: '2026-10-20', meal: '-Lanche',
    items: [{ description: '=1+1', note: '+5kg' }, { food: 'Arroz branco cozido', qty: 100, note: '@mae' }, { description: 'Pastel normal' }],
  }));
  assert.deepEqual(r.items.map((i) => i.food), ['=1+1', 'Arroz branco cozido', 'Pastel normal']);
  const w = ok(ctx.api('workout.upsert', {
    date: '2026-10-20', session: 'Upper',
    exercises: [{ name: 'Supino inclinado', note: '-dor leve no ombro', work: [{ kg: 60, reps: 8, rir: 2 }] }],
  }));
  assert.equal(w.exercises[0].note, '-dor leve no ombro');
  const d = ok(ctx.api('day.get', { date: '2026-10-20' }));
  assert.deepEqual(d.food.map((i) => [i.meal, i.food, i.note || null]), [
    ['-Lanche', '=1+1', '+5kg'], ['-Lanche', 'Arroz branco cozido', '@mae'], ['-Lanche', 'Pastel normal', null],
  ]);
  assert.equal(d.workout[0].exercises[0].note, '-dor leve no ombro');
  assert.equal(d.totals.kcal, 128, 'numbers untouched');
  const sheets = ctx.SpreadsheetApp.getActive().getSheets();
  sheets.forEach((s) => {
    const rng = s.getDataRange();
    assert.equal(rng.getFormulas().flat().filter((f) => /1\+1/.test(f)).length, 0, `no stray formula in ${s.getName()}`);
  });
});

/* S1: listener fault-isolation, proven rollback and writeState (spec §4.3.2 & §4.3.6) ----------- */

test('S1 listener fault-isolation: action.committed listener error keeps ok: true with derived_refresh_failed warning on write and undo', () => {
  const ctx = setup();
  const loggedErrors = [];
  const origErr = ctx.console.error;
  ctx.console.error = (...a) => { loggedErrors.push(a); origErr(...a); };
  ctx.Core.on('action.committed', () => {
    throw new Error('painel refresh boom');
  });

  const w = ctx.http({ key: KEY, op: 'diary.upsert', args: { date: '2026-10-20', fields: { weightKg: 81.5, sleepH: 7.5 } } });
  assert.equal(w.ok, true);
  assert.equal(w.writeState, undefined);
  assert.deepEqual(w.result.warnings, ['derived_refresh_failed']);
  assert.equal(ctx.Days.get('2026-10-20').weightKg, 81.5);
  assert.equal(loggedErrors.length, 1);

  // Existing warnings array on a domain result is preserved alongside derived_refresh_failed
  const origDiaryUpsert = ctx.SheetApi.diaryUpsert_.bind(ctx.SheetApi);
  ctx.SheetApi.diaryUpsert_ = (v) => Object.assign(origDiaryUpsert(v), { warnings: ['custom_notice'] });
  const w2 = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { steps: 9000 } }));
  assert.deepEqual(w2.warnings, ['custom_notice', 'derived_refresh_failed']);
  ctx.SheetApi.diaryUpsert_ = origDiaryUpsert;

  // write.undo also isolates listener failure and surfaces warnings
  const u = ctx.http({ key: KEY, op: 'write.undo', args: { writeId: w2.writeId } });
  assert.equal(u.ok, true);
  assert.deepEqual(u.result.warnings, ['derived_refresh_failed']);
  assert.equal(ctx.Days.get('2026-10-20').steps, null);
  assert.equal(loggedErrors.length, 3);
});

test('S1 partial update, restored: second setValue throw restores first cell, proves re-read == before, and answers writeState: "none"', () => {
  const ctx = setup();
  ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82.0, notes: 'intacto' } }));
  const diarySheet = ctx.Tabs.sheet('diary');
  const origGetRange = diarySheet.getRange.bind(diarySheet);
  const sleepCol = ctx.Tabs.headerMap('diary').sleepH;
  let sleepCalls = 0;
  diarySheet.getRange = (r, c, ...rest) => {
    const rng = origGetRange(r, c, ...rest);
    if (rest.length === 0 && r === 6 && c === sleepCol) {
      const realSet = rng.setValue.bind(rng);
      rng.setValue = (v) => {
        sleepCalls++;
        if (sleepCalls === 1) throw new Error('falha na 2a célula');
        return realSet(v);
      };
    }
    return rng;
  };

  const res = ctx.http({ key: KEY, op: 'diary.upsert', args: { date: '2026-10-19', fields: { weightKg: 84.3, sleepH: 8 } } });
  diarySheet.getRange = origGetRange;
  assert.equal(res.ok, false);
  assert.equal(res.writeState, 'none');
  assert.deepEqual(codes(res), ['args:rejected']);
  const dayRow = ctx.Days.get('2026-10-19');
  assert.equal(dayRow.weightKg, 82.0, 'first cell restored to before');
  assert.equal(dayRow.sleepH, null, 'second cell untouched');
  assert.equal(dayRow.notes, 'intacto', 'other columns intact');
});

test('S1 partial update, not proven: restore failure, re-read failure, or re-read mismatch answers rollback_failed with writeState: "unknown"', () => {
  // 1. Restoring write fails
  {
    const ctx = setup();
    ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82.0 } }));
    const diarySheet = ctx.Tabs.sheet('diary');
    const origGetRange = diarySheet.getRange.bind(diarySheet);
    const weightCol = ctx.Tabs.headerMap('diary').weightKg;
    const sleepCol = ctx.Tabs.headerMap('diary').sleepH;
    let weightSets = 0;
    diarySheet.getRange = (r, c, ...rest) => {
      const rng = origGetRange(r, c, ...rest);
      if (rest.length === 0 && r === 6 && c === weightCol) {
        const realSet = rng.setValue.bind(rng);
        rng.setValue = (v) => {
          weightSets++;
          if (weightSets === 2) throw new Error('falha ao restaurar 1a célula');
          return realSet(v);
        };
      }
      if (rest.length === 0 && r === 6 && c === sleepCol) {
        rng.setValue = () => { throw new Error('falha na 2a célula'); };
      }
      return rng;
    };
    const res = ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 85.0, sleepH: 7 } });
    assert.equal(res.ok, false);
    assert.equal(res.writeState, 'unknown');
    assert.deepEqual(codes(res), [':rollback_failed']);
  }

  // 2. Re-read throws after restoring write
  {
    const ctx = setup();
    ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82.0 } }));
    const diarySheet = ctx.Tabs.sheet('diary');
    const origGetRange = diarySheet.getRange.bind(diarySheet);
    const weightCol = ctx.Tabs.headerMap('diary').weightKg;
    const sleepCol = ctx.Tabs.headerMap('diary').sleepH;
    let sets = 0;
    let restored = false;
    diarySheet.getRange = (r, c, ...rest) => {
      const rng = origGetRange(r, c, ...rest);
      if (rest.length === 0 && r === 6 && c === weightCol) {
        const realSet = rng.setValue.bind(rng);
        rng.setValue = (v) => {
          sets++;
          const out = realSet(v);
          if (sets === 2) restored = true;
          return out;
        };
        const realFormulas = rng.getFormulas.bind(rng);
        rng.getFormulas = () => {
          if (restored) throw new Error('falha ao reler célula');
          return realFormulas();
        };
      }
      if (rest.length === 0 && r === 6 && c === sleepCol) {
        rng.setValue = () => { throw new Error('falha na 2a célula'); };
      }
      return rng;
    };
    const res = ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 85.0, sleepH: 7 } });
    assert.equal(res.ok, false);
    assert.equal(res.writeState, 'unknown');
    assert.deepEqual(codes(res), [':rollback_failed']);
  }

  // 3. Re-read differs from `before` (restoring setValue silently drops the write)
  {
    const ctx = setup();
    ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82.0 } }));
    const diarySheet = ctx.Tabs.sheet('diary');
    const origGetRange = diarySheet.getRange.bind(diarySheet);
    const weightCol = ctx.Tabs.headerMap('diary').weightKg;
    const sleepCol = ctx.Tabs.headerMap('diary').sleepH;
    let weightSets = 0;
    diarySheet.getRange = (r, c, ...rest) => {
      const rng = origGetRange(r, c, ...rest);
      if (rest.length === 0 && r === 6 && c === weightCol) {
        const realSet = rng.setValue.bind(rng);
        rng.setValue = (v) => {
          weightSets++;
          if (weightSets === 2) return rng; // silent no-op: cell stays 85.0 != 82.0
          return realSet(v);
        };
      }
      if (rest.length === 0 && r === 6 && c === sleepCol) {
        rng.setValue = () => { throw new Error('falha na 2a célula'); };
      }
      return rng;
    };
    const res = ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 85.0, sleepH: 7 } });
    assert.equal(res.ok, false);
    assert.equal(res.writeState, 'unknown');
    assert.deepEqual(codes(res), [':rollback_failed']);
  }
});

test('S1 skipped change and failed reverts in Undo or rollback_ answer rollback_failed with writeState: "unknown"', () => {
  // 1. A change that Undo.applied_ considers false (partial update) and whose restoration is skipped, leaving a cell != before
  {
    const ctx = setup();
    ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 82.0 } }));
    const diarySheet = ctx.Tabs.sheet('diary');
    const origGetRange = diarySheet.getRange.bind(diarySheet);
    const sleepCol = ctx.Tabs.headerMap('diary').sleepH;
    diarySheet.getRange = (r, c, ...rest) => {
      const rng = origGetRange(r, c, ...rest);
      if (rest.length === 0 && r === 6 && c === sleepCol) {
        rng.setValue = () => { throw new Error('falha parcial'); };
      }
      return rng;
    };
    ctx.Undo.restore_ = () => {}; // simulates skipping restoration without throwing
    const res = ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 86.0, sleepH: 7 } });
    assert.equal(res.ok, false);
    assert.equal(res.writeState, 'unknown');
    assert.notEqual(res.writeState, 'none');
    assert.deepEqual(codes(res), [':rollback_failed']);
  }

  // 2. Failed revert on append during rollback_ (clearContent throws)
  {
    const ctx = setup({
      tabs: {
        favorites: [{ name: 'Lanche quebrado', version: 'v1' }],
        ingredients: [{ favorite: 'Lanche quebrado', food: 'Inexistente', qty: 50, unit: 'g', version: 'v1', check: 'Calculado' }],
      },
    });
    const foodSheet = ctx.Tabs.sheet('food');
    const origGetRange = foodSheet.getRange.bind(foodSheet);
    foodSheet.getRange = (...a) => {
      const rng = origGetRange(...a);
      rng.clearContent = () => { throw new Error('clearContent falhou'); };
      return rng;
    };
    const res = ctx.api('food.add', {
      date: '2026-10-20',
      meal: 'Lanche',
      items: [{ food: 'Arroz branco cozido', qty: 100 }, { favorite: 'Lanche quebrado' }],
    });
    assert.equal(res.ok, false);
    assert.equal(res.writeState, 'unknown');
    assert.deepEqual(codes(res), [':rollback_failed']);
  }

  // 3. Failed revert during write.undo -> rollback_failed and writeState: "unknown"
  {
    const ctx = setup();
    const w = ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 81.2 } }));
    const diarySheet = ctx.Tabs.sheet('diary');
    const origGetRange = diarySheet.getRange.bind(diarySheet);
    diarySheet.getRange = (...a) => {
      const rng = origGetRange(...a);
      rng.clearContent = () => { throw new Error('falha no undo'); };
      return rng;
    };
    const u = ctx.api('write.undo', { writeId: w.writeId });
    assert.equal(u.ok, false);
    assert.equal(u.writeState, 'unknown');
    assert.deepEqual(codes(u), [':rollback_failed']);
  }
});

test('S1 clean domain refusals (rejected / invalid) answer writeState: "none", while internal outside an action or post-commit failure answers "unknown"', () => {
  // 1. Domain `rejected` with 0 tracked changes (workout complete with empty exercises on empty day)
  const ctx = setup({
    tabs: {
      favorites: [{ name: 'Lanche órfão', version: 'v1' }],
      ingredients: [{ favorite: 'Lanche órfão', food: 'Item removido', qty: 50, unit: 'g', version: 'v1', check: 'Calculado' }],
    },
  });
  const emptyComplete = ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', complete: true, exercises: [] });
  assert.equal(emptyComplete.ok, false);
  assert.equal(emptyComplete.writeState, 'none');
  assert.deepEqual(codes(emptyComplete), ['args:rejected']);

  // 2. Domain `rejected` with tracked changes proven restored (first food item + diary totals rolled back)
  const rolledBack = ctx.api('food.add', {
    date: '2026-10-20',
    meal: 'Lanche',
    items: [{ food: 'Arroz branco cozido', qty: 100 }, { favorite: 'Lanche órfão' }],
  });
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.writeState, 'none');
  assert.deepEqual(codes(rolledBack), ['args:rejected']);
  assert.equal(ctx.Tabs.read('food').length, 0);
  assert.equal(ctx.Days.get('2026-10-20'), null);

  // 3. Domain `invalid` (err.apiErrors) both without tracked changes and with tracked changes proven restored
  const origSave = ctx.Sessions.savePartial.bind(ctx.Sessions);
  ctx.Sessions.savePartial = () => {
    const err = new Error('Regra de domínio violada.');
    err.apiErrors = [{ path: 'rows', code: 'invalid', message: 'Regra de domínio violada.' }];
    throw err;
  };
  const invalidZero = ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', exercises: UPPER });
  assert.equal(invalidZero.ok, false);
  assert.equal(invalidZero.writeState, 'none');
  assert.deepEqual(codes(invalidZero), ['args.exercises:invalid']);

  ctx.Sessions.savePartial = () => {
    ctx.Tabs.append('diary', { date: '2026-10-20', weightKg: 80 });
    const err = new Error('Regra de domínio após escrita.');
    err.apiErrors = [{ path: 'rows', code: 'invalid', message: 'Regra de domínio após escrita.' }];
    throw err;
  };
  const invalidRolledBack = ctx.api('workout.upsert', { date: '2026-10-20', session: 'Upper', exercises: UPPER });
  ctx.Sessions.savePartial = origSave;
  assert.equal(invalidRolledBack.ok, false);
  assert.equal(invalidRolledBack.writeState, 'none');
  assert.deepEqual(codes(invalidRolledBack), ['args.exercises:invalid']);
  assert.equal(ctx.Days.get('2026-10-20'), null);

  // 4. Migration guard in ChangeLog.GUARDS refuses before ChangeLog.run starts -> writeState: "none"
  ctx.ChangeLog.GUARDS.push(() => { throw new Error('Migração em aberto.'); });
  const guarded = ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 80 } });
  ctx.ChangeLog.GUARDS.pop();
  assert.equal(guarded.ok, false);
  assert.equal(guarded.writeState, 'none');
  assert.deepEqual(codes(guarded), ['args:rejected']);

  // 5. `internal` outside an action (missing SHEET_API_KEY in doPost, or TypeError outside ChangeLog.run) -> writeState: "unknown"
  const ctxNoKey = setup();
  ctxNoKey.PropertiesService.getScriptProperties().deleteProperty('SHEET_API_KEY');
  const missingKey = ctxNoKey.http({ key: '', op: 'diary.upsert', args: { date: '2026-10-20', fields: { weightKg: 80 } } });
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.writeState, 'unknown');
  assert.deepEqual(codes(missingKey), ['key:internal']);

  const origCatalog = ctx.SheetApi.catalog_.bind(ctx.SheetApi);
  ctx.SheetApi.catalog_ = () => { throw new TypeError('unexpected null deref'); };
  const internalOutside = ctx.api('catalog', {});
  ctx.SheetApi.catalog_ = origCatalog;
  assert.equal(internalOutside.ok, false);
  assert.equal(internalOutside.writeState, 'unknown');
  assert.deepEqual(codes(internalOutside), [':internal']);

  // 6. Unlogged write (`foods.seed`) throwing during execution -> writeState: "unknown"
  const origSeed = ctx.SheetApi.foodsSeed_.bind(ctx.SheetApi);
  ctx.SheetApi.foodsSeed_ = () => { throw new Error('falha sem ChangeLog'); };
  const unloggedErr = ctx.api('foods.seed', {
    foods: [{ name: 'Item Novo', baseUnit: 'g', baseQty: 100, kcal: 100, protein: 10, carbs: 10, fat: 2, fiber: 1 }],
  });
  ctx.SheetApi.foodsSeed_ = origSeed;
  assert.equal(unloggedErr.ok, false);
  assert.equal(unloggedErr.writeState, 'unknown');

  // 7. Post-commit exception (after ChangeLog.run already committed) -> writeState: "unknown"
  const origDiary = ctx.SheetApi.diaryUpsert_.bind(ctx.SheetApi);
  ctx.SheetApi.diaryUpsert_ = (v) => {
    origDiary(v);
    return null; // causes `result.writeId = writeId` after ChangeLog.run commits to throw TypeError
  };
  const postCommit = ctx.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 81 } });
  ctx.SheetApi.diaryUpsert_ = origDiary;
  assert.equal(postCommit.ok, false);
  assert.equal(postCommit.writeState, 'unknown');
});

test('S1 PRE_WRITE_CODES: every single code in spec §4.3.2 answers ok: false with writeState: "none"', () => {
  const EXPECTED_PRE_WRITE_CODES = [
    'invalid_json',
    'unauthorized',
    'unknown_op',
    'wrong_type',
    'unknown_field',
    'empty',
    'too_long',
    'required',
    'out_of_range',
    'invalid_date',
    'date_in_future',
    'invalid_range',
    'not_in_catalog',
    'incomplete_food',
    'duplicate',
    'invalid_unit',
    'conflict',
    'nothing_to_undo',
    'not_found',
    'already_undone',
    'not_latest',
    'unavailable',
  ];

  const ctx = setup();
  // Prepare state for undo / conflict cases on a separate context so pre-write checks stay isolated
  const ctxUndo = setup();
  const firstWrite = ok(ctxUndo.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 80 } }, 'req-used'));
  const secondWrite = ok(ctxUndo.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 81 } }));
  const alreadyUndoneWrite = ok(ctxUndo.api('diary.upsert', { date: '2026-10-18', fields: { weightKg: 79 } }));
  ok(ctxUndo.api('write.undo', { writeId: alreadyUndoneWrite.writeId }));

  const ctxUndoConflict = setup();
  const conflictTarget = ok(ctxUndoConflict.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 82 } }));
  ctxUndoConflict.Tabs.sheet('diary').getRange(6, ctxUndoConflict.Tabs.headerMap('diary').weightKg).setValue(90);

  const ctxBusy = setup();
  ctxBusy.__lockBusy = true;

  const cases = [
    ['invalid_json', () => ctx.http('{bad json')],
    ['unauthorized', () => ctx.http({ key: 'wrong', op: 'diary.upsert', args: {} })],
    ['unknown_op', () => ctx.http({ key: KEY, op: 'nope.op', args: {} })],
    ['wrong_type', () => ctx.http([1, 2, 3])],
    ['wrong_type', () => ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: '80' } })],
    ['unknown_field', () => ctx.http({ key: KEY, op: 'catalog', stray: true })],
    ['unknown_field', () => ctx.api('diary.upsert', { date: '2026-10-20', fields: { nope: 1 } })],
    ['empty', () => ctx.api('diary.upsert', { date: '2026-10-20', fields: {} })],
    ['too_long', () => ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 80 } }, 'r'.repeat(121))],
    ['required', () => ctx.api('diary.upsert', { date: '2026-10-20' })],
    ['out_of_range', () => ctx.api('diary.upsert', { date: '2026-10-20', fields: { sleepH: 30 } })],
    ['invalid_date', () => ctx.api('diary.upsert', { date: '2026-02-30', fields: { weightKg: 80 } })],
    ['date_in_future', () => ctx.api('diary.upsert', { date: '2026-10-25', fields: { weightKg: 80 } })],
    ['invalid_range', () => ctx.api('food.copy', { from: '2026-10-20', to: '2026-10-20' })],
    ['not_in_catalog', () => ctx.api('food.add', { date: '2026-10-20', meal: 'Almoço', items: [{ food: 'Comida inexistente', qty: 100 }] })],
    ['incomplete_food', () => ctx.api('food.add', { date: '2026-10-20', meal: 'Almoço', items: [{ food: 'Granola sem cadastro completo', qty: 50 }] })],
    ['duplicate', () => ctx.api('workout.upsert', {
      date: '2026-10-20',
      session: 'Upper',
      exercises: [
        { name: 'Supino inclinado', work: [{ kg: 60, reps: 8 }] },
        { name: 'Supino inclinado', work: [{ kg: 60, reps: 8 }] },
      ],
    })],
    ['invalid_unit', () => ctx.api('food.add', { date: '2026-10-20', meal: 'Almoço', items: [{ food: 'Arroz branco cozido', qty: 1, unit: 'litro' }] })],
    ['conflict', () => ctx.api('food.add', { date: '2026-10-20', meal: 'Almoço', items: [{ food: 'Arroz branco cozido', description: 'ambos' }] })],
    ['conflict', () => ctxUndo.api('diary.upsert', { date: '2026-10-19', fields: { weightKg: 99 } }, 'req-used')],
    ['conflict', () => ctxUndoConflict.api('write.undo', { writeId: conflictTarget.writeId })],
    ['nothing_to_undo', () => ctx.api('write.undo', {})],
    ['not_found', () => ctxUndo.api('write.undo', { writeId: 'inexistente' })],
    ['already_undone', () => ctxUndo.api('write.undo', { writeId: alreadyUndoneWrite.writeId })],
    ['not_latest', () => ctxUndo.api('write.undo', { writeId: firstWrite.writeId })],
    ['unavailable', () => ctxBusy.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 80 } })],
  ];

  assert.ok(secondWrite.writeId);
  const seen = new Set();
  for (const [expectedCode, runCase] of cases) {
    const r = runCase();
    assert.equal(r.ok, false, `expected ok: false for ${expectedCode}`);
    assert.equal(r.writeState, 'none', `expected writeState: "none" for ${expectedCode}, got ${JSON.stringify(r)}`);
    assert.ok(r.errors.some((e) => e.code === expectedCode), `expected code ${expectedCode} in ${JSON.stringify(r.errors)}`);
    seen.add(expectedCode);
  }
  assert.deepEqual([...seen].sort(), [...EXPECTED_PRE_WRITE_CODES].sort());
});

test('catalog includes todayTotals matching day.get totals once food is logged today', () => {
  const ctx = setup();
  const emptyCat = ok(ctx.api('catalog', {}));
  assert.equal(emptyCat.todayTotals, null);

  ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { waterL: 1.5 } }));
  ok(ctx.api('food.add', {
    date: '2026-10-20',
    meal: 'Almoço',
    items: [{ food: 'Arroz branco cozido', qty: 150, unit: 'g' }],
  }));

  const cat = ok(ctx.api('catalog', {}));
  const day = ok(ctx.api('day.get', { date: '2026-10-20' }));
  assert.equal(cat.todayDiary.waterL, 1.5);
  assert.deepEqual(cat.todayTotals, {
    kcal: day.totals.kcal,
    protein: day.totals.protein,
    carbs: day.totals.carbs,
    fat: day.totals.fat,
    fiber: day.totals.fiber,
    noCalcItems: day.totals.noCalcItems,
    estimatedItems: day.totals.estimatedItems,
  });
  assert.equal(cat.todayTotals.kcal, 192);
});

test('diary.upsert waterDeltaL: atomic sum on empty/existing day, requestId idempotency, conflict, max cap and write.undo', () => {
  const ctx = setup();

  // 1. Sum on empty day + idempotent retry with same requestId
  const w1 = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.25 } }, 'req-water-1'));
  assert.deepEqual(w1.fields, { waterL: 0.25 });
  assert.equal(w1.waterDeltaL, 0.25);
  assert.deepEqual(plain(w1.changed), ['waterL']);
  assert.ok(w1.writeId);
  assert.equal(ctx.Days.get('2026-10-19').waterL, 0.25);

  const w1Retry = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.25 } }, 'req-water-1'));
  assert.equal(w1Retry.deduplicated, true);
  assert.equal(w1Retry.writeId, w1.writeId);
  assert.deepEqual(w1Retry.fields, { waterL: 0.25 });
  assert.equal(w1Retry.waterDeltaL, 0.25);
  assert.equal(ctx.Days.get('2026-10-19').waterL, 0.25, 'same requestId never adds delta twice');

  // Reusing same requestId with different delta conflicts
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.5 } }, 'req-water-1')), ['requestId:conflict']);

  // 2. Sum on day that already has water (0.25 + 0.5 = 0.75); retrying w1 AFTER w2 still returns w1's own 0.25 L snapshot!
  const w2 = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.5 } }, 'req-water-2'));
  assert.deepEqual(w2.fields, { waterL: 0.75 });
  assert.equal(w2.waterDeltaL, 0.5);
  assert.equal(ctx.Days.get('2026-10-19').waterL, 0.75);

  const w1RetryAfterW2 = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.25 } }, 'req-water-1'));
  assert.equal(w1RetryAfterW2.deduplicated, true);
  assert.equal(w1RetryAfterW2.writeId, w1.writeId);
  assert.deepEqual(w1RetryAfterW2.fields, { waterL: 0.25 }, 'deduplicated response preserves w1 snapshot instead of mixing w2 state');
  assert.equal(w1RetryAfterW2.waterDeltaL, 0.25);
  assert.equal(ctx.Days.get('2026-10-19').waterL, 0.75, 'live sheet total stays 0.75 L');

  const u2 = ok(ctx.api('write.undo', { writeId: w2.writeId }));
  assert.deepEqual(u2.undone.fields, ['waterL']);
  assert.equal(ctx.Days.get('2026-10-19').waterL, 0.25);
  const w2Late = ok(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.5 } }, 'req-water-2'));
  assert.equal(w2Late.deduplicated, true);
  assert.equal(w2Late.undone, true);
  assert.deepEqual(w2Late.fields, { waterL: 0.75 });
  assert.equal(ctx.Days.get('2026-10-19').waterL, 0.25);

  // Existing row without water -> waterDeltaL sets 0.5, and write.undo restores waterL to null while keeping weightKg
  ok(ctx.api('diary.upsert', { date: '2026-10-18', fields: { weightKg: 82.0 } }));
  const wExistingNoWater = ok(ctx.api('diary.upsert', { date: '2026-10-18', fields: { waterDeltaL: 0.5 } }, 'req-water-18'));
  assert.deepEqual(wExistingNoWater.fields, { waterL: 0.5 });
  assert.equal(ctx.Days.get('2026-10-18').weightKg, 82.0);
  const u18 = ok(ctx.api('write.undo', { writeId: wExistingNoWater.writeId }));
  assert.deepEqual(u18.undone.fields, ['waterL']);
  assert.equal(ctx.Days.get('2026-10-18').waterL, null);
  assert.equal(ctx.Days.get('2026-10-18').weightKg, 82.0);

  // 3. Validation: conflict when waterL + waterDeltaL come together, non-positive/invalid/null, and max 20 L overflow
  const conflict = ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterL: 2, waterDeltaL: 0.5 } });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.writeState, 'none');
  assert.deepEqual(codes(conflict), ['args.fields.waterDeltaL:conflict']);

  const conflictNull = ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterL: null, waterDeltaL: 0.5 } });
  assert.deepEqual(codes(conflictNull), ['args.fields.waterDeltaL:conflict']);

  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0 } })), ['args.fields.waterDeltaL:out_of_range']);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 0.04 } })), ['args.fields.waterDeltaL:out_of_range']);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: -0.25 } })), ['args.fields.waterDeltaL:out_of_range']);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: 20.5 } })), ['args.fields.waterDeltaL:out_of_range']);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: null } })), ['args.fields.waterDeltaL:wrong_type']);
  assert.deepEqual(codes(ctx.api('diary.upsert', { date: '2026-10-19', fields: { waterDeltaL: '0.5' } })), ['args.fields.waterDeltaL:wrong_type']);
  assert.deepEqual(ok(ctx.api('diary.upsert', { date: '2026-10-17', fields: { waterDeltaL: 0.05 } })).fields, { waterL: 0.05 });
  assert.deepEqual(ok(ctx.api('diary.upsert', { date: '2026-10-16', fields: { waterL: 0.01 } })).fields, { waterL: 0.01 });

  // Overflow against stored waterL (19.75 + 0.5 = 20.25 > 20) rolls back cleanly with writeState: 'none'
  ok(ctx.api('diary.upsert', { date: '2026-10-20', fields: { waterL: 19.75, weightKg: 81.0 } }));
  const overflow = ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 80.5, waterDeltaL: 0.5 } }, 'req-overflow');
  assert.equal(overflow.ok, false);
  assert.equal(overflow.writeState, 'none');
  assert.deepEqual(codes(overflow), ['args.fields.waterDeltaL:out_of_range']);
  assert.equal(ctx.Days.get('2026-10-20').waterL, 19.75);
  assert.equal(ctx.Days.get('2026-10-20').weightKg, 81.0, 'companion field in overflowing upsert was not written');

  // 4. Lock discipline: SpreadsheetApp.flush() runs before lock.releaseLock(), and a flush failure reports writeState: 'unknown'
  const events = [];
  const origLock = ctx.LockService.getScriptLock;
  ctx.LockService.getScriptLock = () => {
    const l = origLock();
    return {
      waitLock: (ms) => { events.push('wait'); return l.waitLock(ms); },
      releaseLock: () => { events.push('release'); return l.releaseLock(); },
      hasLock: () => l.hasLock(),
    };
  };
  const origFlush = ctx.SpreadsheetApp.flush;
  ctx.SpreadsheetApp.flush = () => { events.push('flush'); return origFlush(); };
  ok(ctx.api('diary.upsert', { date: '2026-10-15', fields: { waterDeltaL: 0.25 } }, 'req-flush-ok'));
  assert.deepEqual(events, ['wait', 'flush', 'release']);

  events.length = 0;
  ctx.SpreadsheetApp.flush = () => { events.push('flush_err'); throw new Error('Service Spreadsheets timed out'); };
  const flushFail = ctx.api('diary.upsert', { date: '2026-10-15', fields: { waterDeltaL: 0.25 } }, 'req-flush-fail');
  assert.equal(flushFail.ok, false);
  assert.equal(flushFail.writeState, 'unknown', 'flush failure after write must never claim writeState: none');
  assert.deepEqual(events, ['wait', 'flush_err', 'release'], 'lock is always released even when flush throws');

  events.length = 0;
  const rollbackFlushFail = ctx.api('diary.upsert', { date: '2026-10-20', fields: { weightKg: 80.5, waterDeltaL: 0.5 } }, 'req-rollback-flush-fail');
  assert.equal(rollbackFlushFail.ok, false);
  assert.equal(rollbackFlushFail.writeState, 'unknown', 'flush failure after rollback must also report writeState: unknown');
  assert.deepEqual(events, ['wait', 'flush_err', 'release']);
  ctx.SpreadsheetApp.flush = origFlush;
  ctx.LockService.getScriptLock = origLock;

  // 5. Deduplicated response returns persisted snapshot verbatim without mixing later Diário mutations
  ok(ctx.api('diary.upsert', { date: '2026-10-14', fields: { weightKg: 82.0 } }));
  const snap1 = ok(ctx.api('diary.upsert', { date: '2026-10-14', fields: { waterDeltaL: 0.5, weightKg: 82.0 } }, 'req-snap-1'));
  assert.deepEqual(snap1.fields, { waterL: 0.5, weightKg: 82.0 });
  const origDayState = snap1.dayState;

  // Later mutation changes weightKg, waterL and dayState on the same date
  ok(ctx.api('diary.upsert', { date: '2026-10-14', fields: { weightKg: 80.5, waterL: 3.0, sleepH: 8, steps: 10000, foodLog: 'Completo' } }, 'req-snap-2'));
  assert.equal(ctx.Days.get('2026-10-14').weightKg, 80.5);
  assert.notEqual(ctx.Diary.dayState('2026-10-14'), origDayState);

  const snap1Retry = ok(ctx.api('diary.upsert', { date: '2026-10-14', fields: { waterDeltaL: 0.5, weightKg: 82.0 } }, 'req-snap-1'));
  assert.equal(snap1Retry.deduplicated, true);
  assert.equal(snap1Retry.writeId, snap1.writeId);
  assert.deepEqual(snap1Retry.fields, { waterL: 0.5, weightKg: 82.0 }, 'persisted snapshot is never polluted by later weightKg/waterL writes');
  assert.equal(snap1Retry.dayState, origDayState, 'persisted snapshot preserves original dayState');
  const recentEntry = ok(ctx.api('catalog', {})).recent.find((r) => r.writeId === snap1.writeId);
  assert.ok(recentEntry && !('snapshot' in recentEntry), 'catalog.recent never leaks internal snapshot metadata');

  // Legacy Log entry without meta.snapshot also never leaks live Diário mutations
  const logLayout = ctx.Tabs.layout('log');
  const logLast = logLayout.sheet.getLastRow();
  for (let r = ctx.Tabs.get('log').firstDataRow; r <= logLast; r++) {
    const aid = String(logLayout.sheet.getRange(r, logLayout.map.actionId).getValue() || '');
    if (aid !== snap1.writeId) continue;
    const rawAction = String(logLayout.sheet.getRange(r, logLayout.map.action).getValue() || '');
    const parsed = ctx.SheetApi.parseLabel_(rawAction);
    delete parsed.meta.snapshot;
    logLayout.sheet.getRange(r, logLayout.map.action).setValue(`${parsed.text} ${JSON.stringify(parsed.meta)}`);
  }
  const origIdsOn = ctx.Days.idsOn;
  ctx.Days.idsOn = () => ({ objective: 'MUTATED-OBJ', goal: 'MUTATED-GOAL', plan: 'MUTATED-PLAN' });
  const snap1LegacyRetry = ok(ctx.api('diary.upsert', { date: '2026-10-14', fields: { waterDeltaL: 0.5, weightKg: 82.0 } }, 'req-snap-1'));
  ctx.Days.idsOn = origIdsOn;
  assert.equal(snap1LegacyRetry.deduplicated, true);
  assert.equal(snap1LegacyRetry.writeId, snap1.writeId);
  assert.deepEqual(snap1LegacyRetry.fields, { waterL: 0.5, weightKg: 82.0 }, 'legacy fallback never pulls later weightKg from live Diário');
  assert.equal(snap1LegacyRetry.dayState, null, 'legacy fallback omits mutated live dayState when not in Log');
  assert.deepEqual(snap1LegacyRetry.ids, { objective: null, goal: null, plan: null }, 'legacy fallback returns null for missing Log ids without calling Days.idsOn');
});
