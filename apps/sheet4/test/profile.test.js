'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot, plain } = require('./core_helpers');

const NOW = '2026-10-20T15:00:00-03:00';
const KEY = 'test-key';

function emptyTabs() {
  return {
    objectives: [],
    goals: [],
    plans: [],
    exercises: [],
    workouts: [],
    diary: [],
    reviews: [],
    measures: [],
    weeks: [],
    evolution: [],
    food: [],
    foods: [],
    favorites: [],
    ingredients: [],
  };
}

function configuredTabs() {
  return Object.assign(emptyTabs(), {
    objectives: [
      {
        id: 'O001',
        name: 'Recomposição corporal',
        analysisType: 'recomposicao',
        start: '2026-09-15',
        status: 'Vigente',
        goal: 'M001',
      },
    ],
    goals: [
      {
        id: 'M001',
        objective: 'O001',
        start: '2026-09-15',
        status: 'Vigente',
        kcal: 2400,
        protein: 150,
        fat: 65,
        carbs: 303.75,
        strengthPerWeek: 4,
        cardioPerWeek: 2,
      },
    ],
    diary: [
      { date: '2026-10-18', weightKg: 81.2 },
      { date: '2026-10-19', weightKg: 80.8 },
    ],
    measures: [
      { date: '2026-10-10', waistCm: 84, hipCm: 98, chestCm: 102, armCm: 36, thighCm: 58 },
    ],
  });
}

function setup(opts = {}) {
  const ctx = boot({
    tabs: Object.assign(emptyTabs(), opts.tabs || {}),
    config: opts.config || {},
    now: opts.now || NOW,
    properties: { SHEET_API_KEY: KEY },
  });
  ctx.api = (op, args, requestId) => plain(ctx.SheetApi.run(op, args, requestId));
  return ctx;
}

const ok = (r) => {
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  return r.result;
};
const codes = (r) => r.errors.map((e) => `${e.path}:${e.code}`);

test('profile.get on an empty/legacy sheet without routine.waterGoalL returns nulls safely', () => {
  const ctx = setup();
  const res = ok(ctx.api('profile.get', {}));
  assert.equal(res.today, '2026-10-20');
  assert.deepEqual(res.profile, {
    name: null,
    heightCm: null,
    startWeightKg: null,
    weightKg: null,
    weightDate: null,
    measures: null,
  });
  assert.equal(res.objective, null);
  assert.deepEqual(res.routine, { strengthPerWeek: null, cardioPerWeek: null });
  assert.deepEqual(res.goals, {
    id: null,
    start: null,
    kcal: null,
    protein: null,
    carbs: null,
    fat: null,
    waterL: null,
  });
  assert.equal(ctx.Config.get('routine.waterGoalL'), null);
});

test('profile.get reads Config, active phase, latest weight, latest measures and water goal', () => {
  const ctx = setup({
    tabs: configuredTabs(),
    config: {
      'client.name': 'Luan',
      'client.heightCm': 178,
      'client.startWeightKg': 83,
      'routine.strengthPerWeek': 4,
      'routine.cardioPerWeek': 2,
      'routine.waterGoalL': 3.2,
    },
  });
  const res = ok(ctx.api('profile.get', {}));
  assert.equal(res.profile.name, 'Luan');
  assert.equal(res.profile.heightCm, 178);
  assert.equal(res.profile.startWeightKg, 83);
  assert.equal(res.profile.weightKg, 80.8);
  assert.equal(res.profile.weightDate, '2026-10-19');
  assert.deepEqual(res.profile.measures, {
    date: '2026-10-10',
    waistCm: 84,
    hipCm: 98,
    chestCm: 102,
    armCm: 36,
    thighCm: 58,
  });
  assert.equal(res.objective.id, 'O001');
  assert.equal(res.objective.analysisType, 'recomposicao');
  assert.deepEqual(res.routine, { strengthPerWeek: 4, cardioPerWeek: 2 });
  assert.deepEqual(res.goals, {
    id: 'M001',
    start: '2026-09-15',
    kcal: 2400,
    protein: 150,
    carbs: 303.75,
    fat: 65,
    waterL: 3.2,
  });

  // catalog / phase.get also expose waterL on goal without breaking legacy behavior
  const cat = ok(ctx.api('catalog', {}));
  assert.equal(cat.phase.goal.waterL, 3.2);
});

test('profile.upsert full onboarding on an empty sheet creates O001, M001, Config, Diary and Measures', () => {
  const ctx = setup();
  const res = ok(ctx.api('profile.upsert', {
    profile: {
      name: 'Novo Usuário',
      heightCm: 175,
      weightKg: 78.5,
      measures: { waistCm: 82, armCm: 35 },
    },
    objective: { analysisType: 'deficit' },
    routine: { strengthPerWeek: 4, cardioPerWeek: 3 },
    goals: { kcal: 2100, protein: 160, fat: 60, waterL: 3.0 },
  }, 'req-onboard-1'));

  assert.equal(res.profile.name, 'Novo Usuário');
  assert.equal(res.profile.heightCm, 175);
  assert.equal(res.profile.startWeightKg, 78.5);
  assert.equal(res.profile.weightKg, 78.5);
  assert.equal(res.profile.weightDate, '2026-10-20');
  assert.equal(res.profile.measures.waistCm, 82);
  assert.equal(res.profile.measures.armCm, 35);
  assert.equal(res.profile.measures.hipCm, null);
  assert.equal(res.objective.id, 'O001');
  assert.equal(res.objective.analysisType, 'deficit');
  assert.deepEqual(res.routine, { strengthPerWeek: 4, cardioPerWeek: 3 });
  assert.equal(res.goals.id, 'M001');
  assert.equal(res.goals.kcal, 2100);
  assert.equal(res.goals.protein, 160);
  assert.equal(res.goals.fat, 60);
  assert.equal(res.goals.carbs, 230); // (2100 - 4*160 - 9*60)/4 = 920/4 = 230
  assert.equal(res.goals.waterL, 3.0);
  assert.equal(res.changed.objective, 'created');
  assert.equal(res.changed.goal, 'created');
  assert.equal(res.changed.diary, true);
  assert.equal(res.changed.measures, true);
  assert.ok(res.writeId);

  // Version integrity & cross-links
  assert.deepEqual(plain(ctx.Objectives.validate()), []);
  assert.deepEqual(plain(ctx.Goals.validate()), []);
  assert.equal(ctx.Objectives.get('O001').fields.goal, 'M001');
  assert.equal(ctx.Goals.get('M001').fields.objective, 'O001');
  assert.equal(ctx.Days.get('2026-10-20').objective, 'O001');
  assert.equal(ctx.Days.get('2026-10-20').goal, 'M001');
  assert.equal(ctx.Measures.on('2026-10-20').objective, 'O001');
});

test('profile.upsert does not duplicate Objective or Goal when values are unchanged', () => {
  const ctx = setup({
    tabs: configuredTabs(),
    config: {
      'client.name': 'Luan',
      'client.heightCm': 178,
      'routine.strengthPerWeek': 4,
      'routine.cardioPerWeek': 2,
      'routine.waterGoalL': 3.2,
    },
  });
  const res = ok(ctx.api('profile.upsert', {
    profile: { name: 'Luan', heightCm: 178 },
    objective: { analysisType: 'recomposicao' },
    routine: { strengthPerWeek: 4, cardioPerWeek: 2 },
    goals: { kcal: 2400, protein: 150, waterL: 3.2 },
  }));

  assert.deepEqual(res.changed, {
    config: [],
    objective: null,
    goal: null,
    diary: false,
    measures: false,
  });
  assert.equal(ctx.Objectives.list().length, 1);
  assert.equal(ctx.Goals.list().length, 1);
  assert.equal(res.writeId, undefined);
});

test('profile.upsert partial edits preserve existing values and open append-only versions when changed', () => {
  const ctx = setup({
    tabs: configuredTabs(),
    config: {
      'client.name': 'Luan',
      'client.heightCm': 178,
      'routine.strengthPerWeek': 4,
      'routine.cardioPerWeek': 2,
      'routine.waterGoalL': 3.0,
    },
  });

  // Only waterL changed: no new Goal row
  const r1 = ok(ctx.api('profile.upsert', { goals: { waterL: 3.5 } }));
  assert.equal(r1.goals.waterL, 3.5);
  assert.equal(r1.changed.goal, null);
  assert.deepEqual(r1.changed.config, ['routine.waterGoalL']);
  assert.equal(ctx.Goals.list().length, 1);

  // Change objective + kcal (omitting carbs/fat preserves fat=65 and recomputes carbs)
  const r2 = ok(ctx.api('profile.upsert', {
    objective: { analysisType: 'ganho_controlado' },
    goals: { kcal: 2700, protein: 150 },
  }));
  assert.equal(r2.objective.id, 'O002');
  assert.equal(r2.objective.analysisType, 'ganho_controlado');
  assert.equal(r2.goals.id, 'M002');
  assert.equal(r2.goals.kcal, 2700);
  assert.equal(r2.goals.fat, 65);
  assert.equal(r2.goals.carbs, 378.75); // (2700 - 600 - 585) / 4
  assert.equal(r2.changed.objective, 'created');
  assert.equal(r2.changed.goal, 'created');
  assert.equal(ctx.Objectives.list().length, 2);
  assert.equal(ctx.Goals.list().length, 2);
  assert.deepEqual(plain(ctx.Objectives.validate()), []);
  assert.deepEqual(plain(ctx.Goals.validate()), []);

  // Editing again on the same day updates O002/M002 in-place cleanly without version conflict
  const r3 = ok(ctx.api('profile.upsert', {
    objective: { analysisType: 'performance' },
    goals: { kcal: 2800, protein: 160, carbs: 390 },
  }));
  assert.equal(r3.objective.id, 'O002');
  assert.equal(r3.objective.analysisType, 'performance');
  assert.equal(r3.goals.id, 'M002');
  assert.equal(r3.goals.kcal, 2800);
  assert.equal(r3.goals.carbs, 390);
  assert.equal(r3.changed.objective, 'updated');
  assert.equal(r3.changed.goal, 'updated');
  assert.equal(ctx.Objectives.list().length, 2);
  assert.equal(ctx.Goals.list().length, 2);
  assert.deepEqual(plain(ctx.Objectives.validate()), []);
  assert.deepEqual(plain(ctx.Goals.validate()), []);
});

test('profile.upsert idempotency with requestId deduplicates retries and rejects conflicting payloads', () => {
  const ctx = setup();
  const payload = {
    profile: { name: 'Ana', heightCm: 165, weightKg: 62 },
    objective: { analysisType: 'manutencao' },
    routine: { strengthPerWeek: 3, cardioPerWeek: 2 },
    goals: { kcal: 1950, protein: 120, waterL: 2.5 },
  };
  const first = ok(ctx.api('profile.upsert', payload, 'req-profile-dup'));
  const second = ok(ctx.api('profile.upsert', payload, 'req-profile-dup'));
  assert.equal(second.deduplicated, true);
  assert.equal(second.writeId, first.writeId);
  assert.equal(ctx.Objectives.list().length, 1);
  assert.equal(ctx.Goals.list().length, 1);

  const conflict = ctx.api('profile.upsert', { goals: { waterL: 4.0 } }, 'req-profile-dup');
  assert.equal(conflict.ok, false);
  assert.deepEqual(codes(conflict), ['requestId:conflict']);
});

test('profile.upsert rejects invalid inputs before writing anything', () => {
  const ctx = setup();
  assert.deepEqual(codes(ctx.api('profile.upsert', {})), ['args:empty']);
  assert.deepEqual(codes(ctx.api('profile.upsert', { extra: 1 })), ['args.extra:unknown_field']);
  assert.deepEqual(
    codes(ctx.api('profile.upsert', {
      date: '2026-10-21',
      profile: { heightCm: 90, weightKg: 400, measures: { waistCm: 0 } },
      objective: { analysisType: 'invalido' },
      routine: { strengthPerWeek: 20, cardioPerWeek: -1 },
      goals: { kcal: 200, protein: 5, waterL: 25 },
    })),
    [
      'args.date:date_in_future',
      'args.profile.heightCm:out_of_range',
      'args.profile.weightKg:out_of_range',
      'args.profile.measures.waistCm:out_of_range',
      'args.objective.analysisType:not_in_catalog',
      'args.routine.strengthPerWeek:out_of_range',
      'args.routine.cardioPerWeek:out_of_range',
      'args.goals.kcal:out_of_range',
      'args.goals.protein:out_of_range',
      'args.goals.waterL:out_of_range',
    ],
  );
  // Creating first goal without kcal/protein fails validation
  assert.deepEqual(
    codes(ctx.api('profile.upsert', { goals: { carbs: 200 } })),
    ['args.goals.kcal:required', 'args.goals.protein:required'],
  );
  assert.equal(ctx.Objectives.list().length, 0);
  assert.equal(ctx.Goals.list().length, 0);
});

test('profile.upsert preserves existing Objective and Goal metadata when opening new versions (#1)', () => {
  const ctx = setup({
    tabs: {
      objectives: [
        {
          id: 'O001',
          name: 'Recomposição corporal',
          analysisType: 'recomposicao',
          start: '2026-09-15',
          status: 'Vigente',
          expectation: 'Perder gordura mantendo força',
          weightRateMinPct: -0.4,
          weightRateMaxPct: 0.1,
          goal: 'M001',
          plan: 'F002',
          reviewer: 'Nutricionista',
          notes: 'Fase inicial com foco em técnica',
        },
      ],
      goals: [
        {
          id: 'M001',
          objective: 'O001',
          start: '2026-09-15',
          status: 'Vigente',
          kcal: 2400,
          protein: 150,
          proteinMin: 140,
          proteinMax: 165,
          fat: 65,
          carbs: 303.75,
          fiber: 30,
          kcalTolerance: 0.08,
          fatTolerance: 0.12,
          strengthPerWeek: 4,
          cardioPerWeek: 2,
          activitiesPerWeek: 1,
          stepsPerDay: 9000,
          reviewer: 'Nutricionista',
        },
      ],
    },
    config: { 'client.reviewer': 'Outro Revisor' },
  });

  // Update only kcal on a later date -> M002 preserves all other Goal fields
  const rGoal = ok(ctx.api('profile.upsert', { goals: { kcal: 2250 } }));
  assert.equal(rGoal.changed.goal, 'created');
  const m2 = ctx.Goals.get('M002').fields;
  assert.equal(m2.kcal, 2250);
  assert.equal(m2.protein, 150);
  assert.equal(m2.proteinMin, 140);
  assert.equal(m2.proteinMax, 165);
  assert.equal(m2.fat, 65);
  assert.equal(m2.fiber, 30);
  assert.equal(m2.stepsPerDay, 9000);
  assert.equal(m2.activitiesPerWeek, 1);
  assert.equal(m2.kcalTolerance, 0.08);
  assert.equal(m2.fatTolerance, 0.12);
  assert.equal(m2.reviewer, 'Nutricionista');

  // Update objective on a later date -> O002 preserves expectation, weightRate*, plan, notes, reviewer
  const rObj = ok(ctx.api('profile.upsert', { objective: { analysisType: 'deficit' } }));
  assert.equal(rObj.changed.objective, 'created');
  const o2 = ctx.Objectives.get('O002').fields;
  assert.equal(o2.analysisType, 'deficit');
  assert.equal(o2.expectation, 'Perder gordura mantendo força');
  assert.equal(o2.weightRateMinPct, -0.4);
  assert.equal(o2.weightRateMaxPct, 0.1);
  assert.equal(o2.plan, 'F002');
  assert.equal(o2.notes, 'Fase inicial com foco em técnica');
  assert.equal(o2.reviewer, 'Nutricionista');
  assert.deepEqual(plain(ctx.Objectives.validate()), []);
  assert.deepEqual(plain(ctx.Goals.validate()), []);
});

test('invalid routine.waterGoalL cell text does not break phase.get, catalog or profile.get (#2)', () => {
  const ctx = setup({
    tabs: configuredTabs(),
    config: {
      'client.name': 'Luan',
      'routine.waterGoalL': '2,5 L',
    },
  });
  const phase = ok(ctx.api('phase.get', { date: '2026-10-20' }));
  assert.equal(phase.goal.waterL, null);
  const cat = ok(ctx.api('catalog', {}));
  assert.equal(cat.phase.goal.waterL, null);
  const prof = ok(ctx.api('profile.get', {}));
  assert.equal(prof.goals.waterL, null);

  // Overwriting the invalid cell with a valid value succeeds
  const fixed = ok(ctx.api('profile.upsert', { goals: { waterL: 2.5 } }));
  assert.equal(fixed.goals.waterL, 2.5);
});

test('same-day edit preserves existing reason when reason is omitted (#5)', () => {
  const ctx = setup({
    tabs: {
      objectives: [
        {
          id: 'O001',
          name: 'Déficit',
          analysisType: 'deficit',
          start: '2026-10-20',
          status: 'Vigente',
          reason: 'Motivo original da fase',
        },
      ],
      goals: [
        {
          id: 'M001',
          objective: 'O001',
          start: '2026-10-20',
          status: 'Vigente',
          kcal: 2100,
          protein: 150,
          reason: 'Motivo original da meta',
        },
      ],
    },
  });

  const res = ok(ctx.api('profile.upsert', {
    objective: { analysisType: 'recomposicao' },
    goals: { kcal: 2300, protein: 155 },
  }));
  assert.equal(res.changed.objective, 'updated');
  assert.equal(res.changed.goal, 'updated');
  assert.equal(ctx.Objectives.get('O001').fields.reason, 'Motivo original da fase');
  assert.equal(ctx.Goals.get('M001').fields.reason, 'Motivo original da meta');
});

test('measures saved in the same profile.upsert are stamped with the newly opened objective (#6)', () => {
  const ctx = setup({ tabs: configuredTabs() });
  const stampedDuringSave = [];
  const origSave = ctx.Measures.save;
  ctx.Measures.save = (date, fields) => {
    const row = origSave(date, fields);
    stampedDuringSave.push(ctx.Measures.on(date).objective);
    return row;
  };

  const res = ok(ctx.api('profile.upsert', {
    objective: { analysisType: 'ganho_controlado' },
    profile: { measures: { waistCm: 81.5 } },
  }));
  assert.equal(res.objective.id, 'O002');
  assert.deepEqual(stampedDuringSave, ['O002']);
  assert.equal(ctx.Measures.on('2026-10-20').objective, 'O002');
});
