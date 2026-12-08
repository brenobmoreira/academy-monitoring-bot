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
