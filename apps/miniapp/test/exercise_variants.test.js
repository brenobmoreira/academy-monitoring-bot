'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core.js');
const { exercises } = require('../../../services/agent/src/agent/data/exercises.shape-br.json');
const rows = exercises.map(row => ({ ...row, aliases: [...row.aliasesPt, ...row.aliasesEn] }));

// Synthetic searches, independent of the spelling of the canonical title.
// A different implement, position or support must not win a specific query.
const searches = [
  ['supino inclinado com halter', 'supino-inclinado-halter'],
  ['supino inclinado com halteres', 'supino-inclinado-halter'],
  ['supino reto halteres', 'supino-reto-halter'],
  ['supino inclinado com barra', 'supino-inclinado-barra'],
  ['supino inclinado na máquina', 'supino-inclinado-maquina'],
  ['supino inclinado smith', 'supino-inclinado-smith'],
  ['supino fechado com barra', 'supino-pegada-fechada'],
  ['supino com halteres no chão', 'supino-chao-halter'],
  ['supino solo barra', 'supino-chao-barra'],
  ['floor press (dumbbell)', 'supino-chao-halter'],
  ['supino inclinado no cabo', 'supino-inclinado-polia'],
  ['supino reto polia', 'supino-reto-polia'],
  ['crucifixo declinado cabos', 'crucifixo-declinado-polia'],
  ['búlgaro com barra', 'agachamento-bulgaro-barra'],
  ['bulgaro com halter', 'agachamento-bulgaro'],
  ['búlgaro no smith', 'agachamento-bulgaro-smith'],
  ['afundo bulgaro sem peso', 'agachamento-bulgaro-peso-corporal'],
  ['sumô barra', 'agachamento-sumo-barra'],
  ['terra sumo com halter', 'levantamento-terra-sumo-halter'],
  ['terra com halteres', 'levantamento-terra-halter'],
  ['terra romeno com halteres', 'terra-romeno-halter'],
  ['terra romeno no smith', 'terra-romeno-smith'],
  ['terra kettlebell', 'levantamento-terra-kettlebell'],
  ['agachamento com halteres', 'agachamento-com-halteres'],
  ['agachamento com barra', 'agachamento-livre'],
  ['agachamento frontal com halter', 'agachamento-frontal-halter'],
  ['agachamento frontal barra', 'agachamento-frontal'],
  ['agachamento frontal smith', 'agachamento-frontal-smith'],
  ['agachamento sumo com halteres', 'agachamento-sumo'],
  ['agachamento sumo barra', 'agachamento-sumo-barra'],
  ['passada com barra', 'passada-barra'],
  ['afundo com barra', 'afundo-barra'],
  ['afundo reverso com halter', 'recuo'],
  ['passada sem carga', 'passada-peso-corporal'],
  ['elevação pélvica halteres', 'elevacao-pelvica-halter'],
  ['hip thrust com barra', 'elevacao-pelvica'],
  ['ponte com halteres', 'ponte-de-gluteo-halter'],
  ['panturrilha sentada halter', 'panturrilha-sentado-halter'],
  ['panturrilha sentado barra', 'panturrilha-sentado-barra'],
  ['rosca spider com barra W', 'rosca-spider-barra-w'],
  ['rosca spider halteres', 'rosca-spider'],
  ['rosca drag com halter', 'rosca-drag-halter'],
  ['rosca scott com halteres', 'rosca-scott-halter'],
  ['rosca 21 com halteres', 'rosca-21-halter'],
  ['rosca 21 cabo', 'rosca-21-polia'],
  ['triceps frances com barra reta', 'triceps-frances-barra-reta'],
  ['tríceps testa com halteres', 'triceps-testa-halter'],
  ['triceps testa barra w', 'triceps-testa-barra-w'],
  ['desenvolvimento em pé barra', 'desenvolvimento-em-pe-barra'],
  ['desenvolvimento sentado com barra', 'desenvolvimento-barra'],
  ['desenvolvimento em pé com halteres', 'desenvolvimento-em-pe-halter'],
  ['military press', 'desenvolvimento-em-pe-barra'],
  ['elevação lateral com halter', 'elevacao-lateral-halter'],
  ['elevacao lateral sentada com halteres', 'elevacao-lateral-sentado-halter'],
  ['remada no banco com barra', 'remada-apoiada-barra'],
  ['remada curvada com halteres', 'remada-curvada-halter'],
  ['remada curvada na polia', 'remada-curvada-polia'],
  ['remada supinada halteres', 'remada-curvada-supinada-halter'],
  ['giro russo com halteres', 'giro-russo-halter'],
  ['flexão lateral no cabo', 'flexao-lateral-polia'],
  ['supino halteres', 'supino-reto-halter'],
  ['agachamento barra', 'agachamento-livre'],
  ['rosca com halteres', 'rosca-direta-halter'],
  ['rdl smith', 'terra-romeno-smith'],
  ['rdl no smith', 'terra-romeno-smith'],
  ['smith rdl', 'terra-romeno-smith'],
  ['smith machine rdl', 'terra-romeno-smith'],
  ['stiff no smith', 'stiff-smith'],
  ['rosca scott com barra reta', 'rosca-scott-barra'],
  ['rosca scott barra w', 'rosca-scott-barra-w'],
  ['preacher curl (ez bar)', 'rosca-scott-barra-w'],
];

test('exercise search ranks the requested variation first in common equipment queries', () => {
  const failures = [];
  for (const [query, slug] of searches) {
    const result = C.searchExercises(query, rows, 1)[0];
    if (result?.slug !== slug) failures.push({ query, expected: slug, first: result?.slug });
  }
  assert.deepEqual(failures, []);
});

test('every public name and exact alias resolves to its own exercise before partial matches', () => {
  for (const row of rows) {
    for (const query of [row.name, ...row.aliases]) {
      assert.equal(C.searchExercises(query, rows, 1)[0]?.slug, row.slug, query);
    }
  }
});

test('barbell and dumbbell entries are distinct objects and keep separate loads in a saved workout', () => {
  const catalog = C.normalizeCatalog({ v: 1, sessions: ['A'], ex: [['Nome local', 'Peito']] });
  const options = C.pickerOptions(catalog.ex, C.exerciseLibrary({ exercises: rows }));
  const cards = ['barra', 'halter'].map((equipment, i) => {
    const filtered = C.filterExercises(C.searchExercises('búlgaro', options), { equipment: [equipment] });
    assert.equal(filtered.length, 1);
    const card = C.newCard(filtered[0].name, filtered[0].group, null);
    card.library = true;
    card.sets = [{ kg: i ? '12' : '40', reps: '8', rir: '' }];
    return card;
  });
  const result = C.buildWorkout({ date: '2026-12-08', session: 'A', complete: false, cards }, catalog, { today: '2026-12-08' });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.args.exercises.map(e => [e.name, e.work[0].kg]), [
    ['Agachamento Búlgaro com Barra', 40], ['Agachamento Búlgaro', 12],
  ]);
});
