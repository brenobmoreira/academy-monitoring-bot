'use strict';
/** "Adicionar exercício": search by alias, group/equipment line, offline fallback and decimal week sets. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core.js');
const Body = require('../src/body.js');

const LIBRARY = C.exerciseLibrary({
  exercises: [
    { id: 1, name: 'Puxada Alta Pronada', group: 'Costas', equipment: 'polia', aliases: ['puxador', 'pulley frente'] },
    { id: 2, name: 'Agachamento Búlgaro', group: 'Quadríceps', equipment: 'halter', aliases: ['bulgaro'] },
    { id: 3, name: 'Coisa <img>', group: 'Peito', equipment: 'constructor', aliases: 'x' },
    { id: 4 },
    null,
  ],
});

test('exerciseLibrary drops malformed rows and tolerates a bad payload', () => {
  assert.equal(LIBRARY.length, 3);
  assert.deepEqual(LIBRARY[2].aliases, []);
  assert.deepEqual(C.exerciseLibrary(null), []);
  assert.deepEqual(C.exerciseLibrary({ exercises: 'x' }), []);
});

test('picker options keep the local spelling first and search names and aliases without accents', () => {
  const options = C.pickerOptions([{ name: 'agachamento bulgaro', group: 'Pernas' }], LIBRARY);
  assert.deepEqual(options.map((e) => e.name), ['agachamento bulgaro', 'Puxada Alta Pronada', 'Coisa <img>']);
  assert.equal(C.exerciseMeta(options[0]), 'Pernas · Halter');
  assert.equal(C.searchExercises('PUXADÓR', options, 20)[0].name, 'Puxada Alta Pronada');
  assert.equal(C.searchExercises('pulley frente', options, 20)[0].name, 'Puxada Alta Pronada');
  assert.equal(C.searchExercises('búlgaro', options, 20)[0].name, 'agachamento bulgaro');
  assert.deepEqual(C.searchExercises('nada disso', options, 20), []);
});

test('without the library the options are just the local exercises, with a clean meta line', () => {
  const options = C.pickerOptions([{ name: 'Remada', muscleGroup: 'Costas' }, { name: 'Sem grupo' }], null);
  assert.deepEqual(options.map((e) => C.exerciseMeta(e)), ['Costas', '']);
  assert.equal(C.exerciseMeta(LIBRARY[2]), 'Peito', 'unknown equipment is not shown');
});

const MIXED = C.pickerOptions([{ name: 'Barra fixa', group: 'Costas' }], C.exerciseLibrary({
  exercises: [
    { name: 'Remada Curvada', group: 'Costas', equipment: 'barra', aliases: ['remada com barra'] },
    { name: 'Remada Baixa', group: 'costas', equipment: 'polia', aliases: ['remada sentado'] },
    { name: 'Supino Reto', group: 'Peito', equipment: 'barra', aliases: ['supino'] },
    { name: 'Supino Inclinado com Halteres', group: 'Peito', equipment: 'halter', aliases: [] },
    { name: 'Flexão de Braço', group: 'Peito', equipment: 'peso_corporal', aliases: ['apoio'] },
    { name: 'Rosca Martelo', group: 'Bíceps', equipment: 'halter', aliases: ['hammer curl'] },
    { name: 'Prancha', group: '', equipment: 'constructor', aliases: [] },
  ],
}));
const names = (list) => list.map((e) => e.name);

test('search takes the words in any order, across name, group, equipment and aliases', () => {
  assert.deepEqual(names(C.searchExercises('curvada remada', MIXED)), ['Remada Curvada']);
  assert.deepEqual(names(C.searchExercises('frente PULLEY', MIXED.concat(LIBRARY))), ['Puxada Alta Pronada']);
  assert.deepEqual(names(C.searchExercises('halter peito', MIXED)), ['Supino Inclinado com Halteres']);
  assert.deepEqual(names(C.searchExercises('peso corporal flexao', MIXED)), ['Flexão de Braço']);
  assert.deepEqual(names(C.searchExercises('martelo curl', MIXED)), ['Rosca Martelo'], 'a word from the name and one from an alias');
  assert.deepEqual(names(C.searchExercises('BÍCEPS', MIXED)), ['Rosca Martelo']);
  assert.deepEqual(C.searchExercises('remada agachamento', MIXED), [], 'every word must be found');
});

test('search keeps the ranking: name hits, then alias hits, then words spread over fields', () => {
  assert.deepEqual(names(C.searchExercises('remada', MIXED)), ['Remada Curvada', 'Remada Baixa']);
  assert.deepEqual(names(C.searchExercises('costas barra', MIXED)), ['Barra fixa', 'Remada Curvada'],
    'name+group hit before the equipment-only hit');
  assert.deepEqual(names(C.searchExercises('supino', MIXED)), ['Supino Reto', 'Supino Inclinado com Halteres']);
  assert.deepEqual(names(C.searchExercises('apoio', MIXED)), ['Flexão de Braço']);
  assert.deepEqual(names(C.searchExercises('remada', MIXED, 1)), ['Remada Curvada'], 'limit still applies');
  assert.equal(C.searchExercises('', MIXED).length, MIXED.length, 'no query and no limit: everything');
});

test('search returns the very option objects, named as in the catalog (never the alias)', () => {
  const hit = C.searchExercises('hammer', MIXED)[0];
  assert.equal(hit, MIXED.find((e) => e.name === 'Rosca Martelo'));
  assert.equal(hit.name, 'Rosca Martelo');
  assert.deepEqual(Object.keys(hit).sort(), ['aliases', 'equipment', 'group', 'name']);
});

test('search sees an option edited after a previous search (cached text is refreshed)', () => {
  const e = { name: 'Elevação Lateral', group: 'Ombros', equipment: 'halter', aliases: [] };
  assert.deepEqual(C.searchExercises('abducao', [e]), []);
  e.aliases = ['abdução de ombro'];
  assert.deepEqual(C.searchExercises('abducao', [e]), [e]);
  e.group = 'Deltoide';
  assert.deepEqual(C.searchExercises('deltoide lateral', [e]), [e]);
});

test('facets list each group once (folded) and only known equipment, in a stable order', () => {
  const facets = C.exerciseFacets(MIXED);
  assert.deepEqual(facets.groups, [
    { key: 'biceps', label: 'Bíceps' }, { key: 'costas', label: 'Costas' }, { key: 'peito', label: 'Peito' },
  ]);
  assert.deepEqual(facets.equipment, [
    { key: 'barra', label: 'Barra' }, { key: 'halter', label: 'Halter' }, { key: 'polia', label: 'Polia' },
    { key: 'peso_corporal', label: 'Peso corporal' },
  ]);
  assert.deepEqual(C.exerciseFacets(null), { groups: [], equipment: [] });
});

test('filters combine: any chosen group AND any chosen equipment, keeping order and objects', () => {
  assert.equal(C.filterExercises(MIXED, {}).length, MIXED.length);
  assert.deepEqual(names(C.filterExercises(MIXED, { groups: ['costas'] })), ['Barra fixa', 'Remada Curvada', 'Remada Baixa']);
  assert.deepEqual(names(C.filterExercises(MIXED, { groups: ['costas'], equipment: ['barra'] })), ['Remada Curvada']);
  assert.deepEqual(names(C.filterExercises(MIXED, { groups: ['costas', 'peito'], equipment: ['barra'] })),
    ['Remada Curvada', 'Supino Reto']);
  assert.deepEqual(names(C.filterExercises(MIXED, { equipment: ['halter', 'polia'] })),
    ['Remada Baixa', 'Supino Inclinado com Halteres', 'Rosca Martelo']);
  assert.deepEqual(C.filterExercises(MIXED, { groups: ['__proto__'] }), []);
  const found = C.searchExercises('supino', MIXED);
  assert.deepEqual(names(C.filterExercises(found, { equipment: ['halter'] })), ['Supino Inclinado com Halteres'],
    'filters apply on top of the search, ranking kept');
  assert.equal(C.filterExercises(found, { equipment: ['halter'] })[0], found[1]);
});

test('facet counts follow the other filter, so each chip tells what it would show', () => {
  const plain = (counts) => ({ groups: { ...counts.groups }, equipment: { ...counts.equipment } });
  assert.deepEqual(plain(C.facetCounts(MIXED, {})), {
    groups: { costas: 3, peito: 3, biceps: 1 },
    equipment: { barra: 2, polia: 1, halter: 2, peso_corporal: 1 },
  });
  assert.deepEqual(plain(C.facetCounts(MIXED, { groups: ['peito'], equipment: ['halter'] })), {
    groups: { peito: 1, biceps: 1 },
    equipment: { barra: 1, halter: 1, peso_corporal: 1 },
  });
});

test('searching and filtering the whole catalog many times stays fast', () => {
  const big = [];
  for (let i = 0; i < 4000; i++) {
    big.push({ name: `Exercício ${i} variação`, group: ['Peito', 'Costas', 'Pernas'][i % 3], equipment: ['barra', 'halter', 'polia'][i % 3], aliases: [`apelido ${i}`, 'genérico'] });
  }
  const t0 = Date.now();
  for (const q of ['e', 'ex', 'exe', 'exer', 'exercicio', 'exercicio 39', 'variacao peito', 'halter costas', 'generico']) {
    const found = C.searchExercises(q, big);
    C.facetCounts(found, { groups: ['peito'] });
    C.filterExercises(found, { groups: ['peito'], equipment: ['barra'] });
  }
  assert.ok(Date.now() - t0 < 2000, 'nine keystrokes over 4000 exercises in under 2s');
});

test('decimal week sets (secondary muscles) survive weekList and the body map', () => {
  const catalog = C.normalizeCatalog({ v: 1, wk: [['Peito', 2], ['Tríceps', 0.5], ['Ombros', 1.5]] });
  assert.deepEqual(catalog.week.map((w) => w.sets), [2, 0.5, 1.5]);
  assert.deepEqual(Body.levels(C.muscleEntries(catalog, [], true)), { peito: 3, ombros: 3, triceps: 1 });
});

test('a card from the full catalog passes validation and feeds the body map with its own group', () => {
  const catalog = C.normalizeCatalog({ v: 1, sessions: ['A'], ex: [['Supino', 'Peito']] });
  const card = C.newCard('Puxada Alta Pronada', 'Costas', null);
  card.sets = [{ kg: '50', reps: '10', rir: '' }];
  const build = () => C.buildWorkout({ date: '2026-12-08', session: 'A', complete: false, cards: [card] }, catalog, { today: '2026-12-08' });
  assert.ok(build().errors.some((e) => e.path === 'exercises[0].name'));
  card.library = true;
  assert.deepEqual(build().errors, []);
  assert.deepEqual(C.muscleEntries(catalog, [{ name: card.name, sets: 1, group: card.group }], false), [{ group: 'Costas', sets: 1 }]);
});
