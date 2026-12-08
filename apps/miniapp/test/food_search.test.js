'use strict';
/** PR 1A (Bloco 1 Dieta): alias + typo search, catalog `fx` extras, meal `source`. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core.js');

const FOODS = ['Pão, trigo, francês', 'Pão, de queijo, assado', 'Frango, peito, sem pele, grelhado', 'Feijão, carioca, cozido', 'Arroz, tipo 1, cozido'];
const ALIASES = {
  'Pão, trigo, francês': ['pao frances', 'pao de sal', 'cacetinho'],
  'Frango, peito, sem pele, grelhado': ['frango grelhado', 'peito de frango'],
  'Feijão, carioca, cozido': ['feijao'],
};
const opts = { aliases: (name) => ALIASES[name] || [], typos: true };

test('withinOneEdit: substitution, insertion, deletion and adjacent swap; never two edits', () => {
  assert.equal(C.withinOneEdit('frango', 'frango'), true);
  assert.equal(C.withinOneEdit('frango', 'franho'), true);
  assert.equal(C.withinOneEdit('frango', 'frngo'), true);
  assert.equal(C.withinOneEdit('frango', 'frrango'), true);
  assert.equal(C.withinOneEdit('frango', 'frnago'), true);
  assert.equal(C.withinOneEdit('frango', 'fnrago'), false);
  assert.equal(C.withinOneEdit('frango', 'farngo'), true);
  assert.equal(C.withinOneEdit('frango', 'frangoss'), false);
  assert.equal(C.withinOneEdit('abc', 'cba'), false);
});

test('search matches aliases, ranked after the same kind of hit on a name', () => {
  assert.deepEqual(C.search('cacetinho', FOODS, 5, null, opts), ['Pão, trigo, francês']);
  assert.deepEqual(C.search('pao de sal', FOODS, 5, null, opts), ['Pão, trigo, francês']);
  // "pao": name prefix of both breads; the alias exact hit is not needed to rank them.
  assert.deepEqual(C.search('pao', FOODS, 5, null, opts), ['Pão, trigo, francês', 'Pão, de queijo, assado']);
  // Exact alias beats a name hit that is only "anywhere".
  assert.deepEqual(C.search('feijao', FOODS, 5, null, opts)[0], 'Feijão, carioca, cozido');
  // Without opts the old behaviour is unchanged: aliases are ignored.
  assert.deepEqual(C.search('cacetinho', FOODS, 5), []);
});

test('typo tolerance: only words of 5+ letters, below every exact/prefix/word-start hit', () => {
  assert.deepEqual(C.search('frnago', FOODS, 5, null, opts), ['Frango, peito, sem pele, grelhado']);
  assert.deepEqual(C.search('grelahdo', FOODS, 5, null, opts), ['Frango, peito, sem pele, grelhado']);
  assert.deepEqual(C.search('feijoa', FOODS, 5, null, opts), ['Feijão, carioca, cozido']); // swap, partial word
  assert.deepEqual(C.search('arrz', FOODS, 5, null, opts), []); // 4 letters: no typo allowed
  assert.deepEqual(C.search('frnago', FOODS, 5, null, { aliases: opts.aliases }), []); // typos off
  assert.deepEqual(C.search('frnago xyz', FOODS, 5, null, opts), []); // every word must match
  // An exact hit outranks a typo hit, whatever the list order.
  const list = ['Queijo prato', 'Queijo parto'];
  assert.deepEqual(C.search('parto', list, 5, null, opts), ['Queijo parto', 'Queijo prato']);
});

test('fx extras: parsed by index into foods; malformed rows and portions are dropped', () => {
  const names = ['Pão, trigo, francês', 'Arroz, tipo 1, cozido'];
  const extras = C.foodExtras(names, [
    [0, 'pao frances|cacetinho', [['1 unidade', 50], ['<b>x</b>', 0], ['enorme', 5000], 'x']],
    [1, '', []],
    [7, 'fantasma', []],
    ['0', 'x', []],
  ]);
  const catalog = { extras };
  assert.deepEqual(C.foodAliases('Pão, trigo, francês', catalog), ['pao frances', 'cacetinho']);
  assert.deepEqual(C.foodPortions('pão, trigo,  francês', catalog), [{ label: '1 unidade', g: 50 }]);
  assert.deepEqual(C.foodPortions('Arroz, tipo 1, cozido', catalog), []);
  assert.deepEqual(C.foodAliases('Nada', {}), []);
  const normalized = C.normalizeCatalog({ v: 1, foods: names, fx: [[1, 'arroz', [['1 colher', 25]]]] });
  assert.deepEqual(C.foodPortions('Arroz, tipo 1, cozido', normalized), [{ label: '1 colher', g: 25 }]);
  assert.deepEqual(C.normalizeCatalog({ v: 1 }).extras, Object.create(null));
});

test('buildFood sends source only for voice/photo/barcode', () => {
  const base = { date: '2026-12-08', meal: 'Almoço', items: [{ kind: 'description', description: 'pastel' }] };
  const at = { today: '2026-12-08' };
  assert.equal(C.buildFood({ ...base, source: 'voice' }, {}, at).args.source, 'voice');
  assert.equal(C.buildFood({ ...base, source: 'photo' }, {}, at).args.source, 'photo');
  assert.equal('source' in C.buildFood({ ...base, source: 'manual' }, {}, at).args, false);
  assert.equal('source' in C.buildFood({ ...base, source: 'fax' }, {}, at).args, false);
  assert.equal('source' in C.buildFood(base, {}, at).args, false);
});
