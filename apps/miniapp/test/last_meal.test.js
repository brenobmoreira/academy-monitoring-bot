'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core.js');

const today = '2028-02-29';
const catalog = { meals: ['Jantar', 'Ceia'], foods: ['Arroz'], units: ['g'], fav: ['Combo'] };
function fixture() {
  const data = new Map();
  const storage = {
    getItem: key => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  const form = { date: today, meal: 'Jantar', items: [
    { kind: 'food', food: 'Arroz', qty: '12,5', unit: 'g', measure: 'Pesada' },
    { kind: 'favorite', favorite: 'Combo', portions: '1,5' },
    { kind: 'description', description: 'Sopa', qty: '80', unit: 'g' },
    { kind: 'description', description: 'Salada' },
  ] };
  const { args } = C.buildFood(form, catalog, { today });
  assert.ok(args);
  return { data, storage, form, args, store: C.draftStore(storage, 'standalone:a') };
}

test('stores only normalized fields and restores independent editable copies', () => {
  const { data, store, args, form } = fixture();
  const expected = JSON.stringify(args);
  Object.assign(args, { id: 'fake', source: 'photo', waterL: 2, savedAt: 1 });
  Object.assign(args.items[0], { photo: true, lowConfidence: true, id: 'fake' });
  assert.equal(store.saveLastMeal(args), true);
  assert.match([...data.keys()][0], /^shape-miniapp:v2:.*standalone%3Aa$/);
  assert.deepEqual(JSON.parse([...data.values()][0]), JSON.parse(expected));
  args.items[0].qty = 1;
  const copy = store.loadLastMeal(today, catalog);
  assert.deepEqual(copy, form);
  copy.items[0].qty = '3';
  copy.items.pop();
  assert.deepEqual(store.loadLastMeal(today, catalog), form);
});

test('one slot per client, separate from drafts and sent', () => {
  const { data, storage, store, args, form } = fixture();
  const other = C.draftStore(storage, 'standalone:b');
  store.saveFood(form);
  store.recordSent({ t: 'food', label: 'fake' }, 1);
  const before = [...data];
  store.saveLastMeal(args);
  assert.equal(other.loadLastMeal(today, catalog), null);
  other.saveLastMeal(args);
  store.saveLastMeal({ ...args, meal: 'Ceia' });
  assert.equal(data.size, before.length + 2);
  for (const [key, value] of before) assert.equal(data.get(key), value);
  store.clearFood();
  assert.equal(store.loadLastMeal(today, catalog).meal, 'Ceia');
  assert.deepEqual(other.loadLastMeal(today, catalog), form);
});

test('keeps yesterday across month boundaries and deletes stale or future entries', () => {
  const { data, store, args, form } = fixture();
  store.saveLastMeal(args);
  assert.deepEqual(store.loadLastMeal('2028-03-01', catalog), form);
  assert.equal(store.loadLastMeal('2028-03-02', catalog), null);
  assert.equal(data.size, 0);
  store.saveLastMeal(args);
  assert.equal(store.loadLastMeal('2028-02-28', catalog), null);
  assert.equal(data.size, 0);
});

test('incompatible catalogs never restore a partial plate', () => {
  const { store, args, form } = fixture();
  store.saveLastMeal(args);
  for (const change of [{ meals: [] }, { fav: [] }, { foods: [] }, { units: ['ml'] },
    { fav: 'Combo' }, { meals: 'Jantar' }, { foods: null }, { foods: [], freeFoods: 'yes' }]) {
    assert.equal(store.loadLastMeal(today, { ...catalog, ...change }), null);
  }
  assert.deepEqual(store.loadLastMeal(today, { ...catalog, foods: null, freeFoods: true }), form);
  assert.deepEqual(store.loadLastMeal(today, catalog), form);
});

test('rejects malformed records and invalid saves without overwriting a valid plate', () => {
  const { data, store, args } = fixture();
  store.saveLastMeal(args);
  const [key, value] = [...data][0];
  for (const items of [[], {}, [null], Array(21).fill(args.items[0]), [{ food: 'Arroz', qty: '1' }],
    [{ food: 'Arroz', qty: 0 }], [{ food: 'Arroz', qty: 1, unit: 2 }],
    [{ food: 'Arroz', qty: 1, measure: 'fake' }], [{ description: ['Sopa'] }],
    [{ favorite: 'Combo', portions: false }], [{ favorite: 'Combo', portions: 51 }],
    [{ favorite: 'Combo', description: 'Sopa' }]]) {
    const invalid = { ...args, items };
    assert.equal(store.saveLastMeal(invalid), false);
    assert.equal(data.get(key), value);
    data.set(key, JSON.stringify(invalid));
    assert.equal(store.loadLastMeal(today, catalog), null);
    data.set(key, value);
  }
  for (const raw of ['{', 'null', '42', JSON.stringify({ ...args, meal: ['Jantar'] })]) {
    data.set(key, raw);
    assert.equal(store.loadLastMeal(today, catalog), null);
  }
});

test('quota failure cannot leave the previous plate as the latest confirmed meal', () => {
  const { store, args, storage } = fixture();
  assert.ok(store.saveLastMeal(args));
  storage.setItem = () => { throw new Error('quota'); };
  assert.equal(store.saveLastMeal({ ...args, meal: 'Ceia' }), false);
  assert.equal(store.loadLastMeal(today, catalog), null);
});

test('blocked or absent storage and missing client fail safely', () => {
  const { args, storage } = fixture();
  function blocked() { throw new Error('blocked'); }
  for (const store of [C.draftStore(null, 'a'), C.draftStore(storage, ''),
    C.draftStore({ getItem: blocked, setItem: blocked, removeItem: blocked }, 'a')]) {
    assert.equal(store.saveLastMeal(args), false);
    assert.equal(store.loadLastMeal(today, catalog), null);
  }
});
