'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { exerciseTrend, addDays, normalizeCatalog, pulsoGain } = require('../src/core.js');

const today = '2026-01-10';
const session = (age, kg = 60, reps = 8, rir = null) => ({
  date: addDays(today, -age), work: [{ kg, reps, rir }],
});
const regular = () => [session(0), session(7), session(14)];
const same = (set) => regular().map((row) => ({ ...row, work: [set] }));
const trend = (sessions) => exerciseTrend(sessions, today);

test('assisted movements reject cached load suggestions and gains from extra counterweight', () => {
  const lastWork = { date: addDays(today, -2), next: { kg: 55, reps: 8, kind: 'load' } };
  for (const name of ['Barra Fixa Assistida', 'Mergulho Assistido', 'Gravitron', 'Paralela com contra-peso',
    'Assisted chin up', 'Supino Máquina']) {
    const row = normalizeCatalog({ v: 1, plan: [{ s: 'A', e: name, lastWork }] }, true).plan[0];
    const card = { name, sets: [{ kg: '55', reps: '8', rir: '2' }], l: '50 kg × 8' };
    assert.equal(Boolean(row.next), name === 'Supino Máquina', name);
    assert.equal(Boolean(pulsoGain(card, 0)), name === 'Supino Máquina', name);
  }
});

test('exerciseTrend: three identical references give a stable reps comparison', () => {
  const rows = regular();
  delete rows[1].work[0].rir;
  assert.deepEqual(trend(rows), {
    kind: 'stable', metric: 'reps', first: 8, last: 8, from: '2025-12-27', to: today,
    count: 3, kg: 60, reps: 8,
  });
});

test('exerciseTrend: sort a copy, use only the latest three and break load ties by reps', () => {
  const rows = [session(14, 60, 8, 1.5), session(30), session(0, 60, 10, 1.5), session(7, 60, 9, 1.5)];
  rows[1].source = 'import_hevy';
  for (const row of rows) {
    row.work.unshift({ kg: 50, reps: 12 }, { kg: 60, reps: 7, type: 'normal' });
    row.work.push({ kg: 60, reps: 6 });
    row.work.forEach(Object.freeze);
    Object.freeze(row.work);
    Object.freeze(row);
  }
  assert.deepEqual(trend(Object.freeze(rows)), {
    kind: 'up', metric: 'reps', first: 8, last: 10, from: '2025-12-27', to: today,
    count: 3, kg: 60, reps: 10,
  });
});

test('exerciseTrend: fixed reps compare loads, including a flat step in either direction', () => {
  assert.deepEqual(trend([session(1, 57.5), session(8), session(15)]), {
    kind: 'down', metric: 'load', first: 60, last: 57.5, from: '2025-12-26', to: '2026-01-09',
    count: 3, kg: 57.5, reps: 8,
  });
  assert.equal(trend([session(0), session(7), session(14, 55)]).kind, 'up');
});

test('exerciseTrend: unloaded work compares reps only', () => {
  const rows = [session(0, 0, 8), session(7, 0, 9), session(14, 0, 10)];
  assert.deepEqual(trend(rows), {
    kind: 'down', metric: 'reps', first: 10, last: 8, from: '2025-12-27', to: today,
    count: 3, kg: 0, reps: 8,
  });
  assert.equal(trend([session(0, 5), session(7, 2.5), session(14, 0)]), null);
});

test('exerciseTrend: neither reversals nor changing both dimensions yield a signal', () => {
  for (const rows of [
    [session(0), session(7, 65), session(14)],
    [session(0, 65), session(7, 55), session(14)],
    [session(0, 60, 9), session(7, 60, 10), session(14)],
    [session(0, 65, 7), session(7), session(14, 55, 9)],
    [session(0, 65), session(7, 60, 9), session(14)],
    [session(0, 120), session(7, 80), session(14, 40)],
    [session(0, 60, 17), session(7, 60, 10), session(14)],
  ]) assert.equal(trend(rows), null);
});

test('exerciseTrend: require a real today and three unambiguous recent dates', () => {
  for (const value of [null, {}, [], regular().slice(0, 2), new Array(3), [null, ...regular()]]) {
    assert.equal(trend(value), null);
  }
  for (const date of [undefined, null, '2026-02-29', '2026-1-10', today + 'T00:00:00Z']) {
    assert.equal(exerciseTrend(regular(), date), null);
    assert.equal(trend([...regular(), { ...session(1), date }]), null);
  }
  for (const age of [-1, 0, 7, 14]) assert.equal(trend([...regular(), session(age)]), null);
  assert.equal(trend([session(21), session(28), session(35)]).kind, 'stable');
  assert.equal(trend([session(22), session(28), session(35)]), null);
  assert.equal(trend([session(0), session(7), session(36)]), null);
});

test('exerciseTrend: do not skip a compromised session or pick a convenient alternative set', () => {
  for (const extra of [
    { source: 'import_hevy' }, { source: 'import_strong' }, { supersetWith: 'Remada' }, { assisted: true },
    { work: undefined }, { work: [] }, { work: {} }, { work: Array(21).fill({ kg: 60, reps: 8 }) },
  ]) assert.equal(trend([session(0), { ...session(7), ...extra }, session(14), session(21)]), null);
  for (const type of ['assisted', 'failure', 'dropset', 'warmup', 'unknown', null]) {
    const rows = regular();
    rows[1].work.push({ kg: 50, reps: 6, type });
    assert.equal(trend(rows), null);
  }
});

test('exerciseTrend: RIR must agree across references and exact ties', () => {
  for (const rir of [null, 1.5]) {
    assert.equal(trend([session(0, 60, 8, 1), session(7, 60, 8, rir), session(14, 60, 8, 1)]), null);
  }
  for (const rir of [0, -1, 6, Infinity, NaN, '1']) {
    assert.equal(trend(same({ kg: 60, reps: 8, rir })), null);
  }
  for (const rir of [0, 2]) {
    const rows = regular();
    rows[0].work.push({ kg: 60, reps: 8, rir });
    assert.equal(trend(rows), null);
    rows[0].work.reverse();
    assert.equal(trend(rows), null);
  }
});

test('exerciseTrend: malformed or extreme data cannot become a stable trend', () => {
  for (const set of [null, {}, { kg: 60, reps: 8, assisted: true },
    ...[null, false, '60', -1, 0.0001, 501, Infinity, NaN].map((kg) => ({ kg, reps: 8 })),
    ...[null, true, '8', 0, 1.5, 31, Infinity, NaN].map((reps) => ({ kg: 60, reps })),
  ]) assert.equal(trend(same(set)), null);
  assert.equal(trend(same({ kg: 500, reps: 30, rir: 5 })).kind, 'stable');
});
