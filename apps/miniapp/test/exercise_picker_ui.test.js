'use strict';
/** "Adicionar exercício" sheet: group filter chips, result count, clear filters and paging past the first rows. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot, SAMPLE } = require('./app_harness');

const EXTRA = Array.from({ length: 110 }, (_, i) => [`Variação ${String(i + 1).padStart(3, '0')}`, i % 2 ? 'Core' : 'Glúteos']);
const CATALOG = Object.assign({}, SAMPLE, { ex: SAMPLE.ex.concat(EXTRA) });

async function openPicker() {
  const p = await boot({ catalog: CATALOG });
  p.doc.querySelectorAll('button').find((b) => b.textContent.trim() === 'Adicionar exercício').click();
  const sheet = p.doc.getElementById('sheet');
  const search = sheet.querySelectorAll('input').find((i) => i.getAttribute('type') === 'search');
  const group = (label) => sheet.querySelectorAll('div').find((d) => d.getAttribute('aria-label') === label) || null;
  const chip = (label) => group('Filtrar por grupo muscular').querySelectorAll('button')
    .find((b) => b.firstChild.textContent === label);
  const button = (text) => sheet.querySelectorAll('button').find((b) => b.textContent.trim() === text) || null;
  return {
    p, sheet, search, group, chip, button,
    results: () => sheet.querySelectorAll('.result'),
    count: () => sheet.querySelector('.ex-picker-count').textContent,
    clear: () => sheet.querySelector('.ex-picker-clear'),
    type: (value) => p.input(search, value),
  };
}

test('the picker shows the first rows, a count, and the rest of the catalog on demand', async () => {
  const t = await openPicker();
  const total = t.p.ctx.ShapeCore.normalizeCatalog(CATALOG).ex.length;
  const shown = t.results().length;
  assert.equal(shown, 60, 'only the first page is drawn');
  const options = Number(t.count().match(/^(\d+) exercícios · mostrando 60$/)[1]);
  assert.ok(options > 60 && options <= total, 'the count is the whole catalog, minus what is in the list');

  t.button('Mostrar mais 60').click();
  assert.equal(t.results().length, 120);
  assert.equal(t.p.doc.activeElement, t.results()[60], 'focus goes to the first new row');
  assert.equal(t.count(), `${options} exercícios${options > 120 ? ' · mostrando 120' : ''}`);
  const more = t.button(`Mostrar mais ${options - 120}`);
  if (options > 120) more.click();
  assert.equal(t.results().length, options, 'the whole catalog is reachable');
  assert.equal(t.sheet.querySelector('.ex-picker-more'), null);
  assert.equal(t.count(), `${options} exercícios`);
  assert.ok(t.sheet.querySelectorAll('.ex-picker-row').every((li) => li.firstChild.className === 'result'));
});

test('group chips combine, count what they would show, and clear back to the catalog', async () => {
  const t = await openPicker();
  assert.equal(t.group('Filtrar por equipamento'), null, 'no equipment row without equipment data (Telegram)');
  assert.equal(t.clear().hidden, true);
  const peito = t.chip('Peito');
  const costas = t.chip('Costas');
  assert.equal(peito.getAttribute('aria-pressed'), 'false');

  peito.click();
  assert.equal(peito.getAttribute('aria-pressed'), 'true');
  assert.equal(t.clear().hidden, false);
  const peitoTags = t.results().map((r) => r.children[1].textContent);
  assert.ok(peitoTags.length > 0 && peitoTags.every((g) => g === 'Peito'));
  assert.equal(t.count(), `${peitoTags.length} exercício${peitoTags.length === 1 ? '' : 's'}`);
  assert.equal(peito.children[1].textContent, String(peitoTags.length), 'the chip shows its count');

  costas.click();
  const both = t.results().map((r) => r.children[1].textContent);
  assert.ok(both.includes('Peito') && both.includes('Costas') && both.every((g) => g === 'Peito' || g === 'Costas'),
    'two groups: either of them');

  t.type('remada');
  assert.ok(t.results().length > 0 && t.results().every((r) => /^Remada/.test(r.firstChild.textContent)));
  assert.equal(peito.children[1].textContent, '0', 'counts follow the search');
  t.type('agachamento');
  assert.equal(t.results().length, 0);
  assert.equal(t.sheet.querySelector('.hint').textContent, 'Nenhum exercício com esses filtros.');
  t.type('zzz nada');
  assert.equal(t.sheet.querySelector('.hint').textContent, 'Nada com esse nome no catálogo.');

  t.type('');
  t.clear().click();
  assert.equal(peito.getAttribute('aria-pressed'), 'false');
  assert.equal(costas.getAttribute('aria-pressed'), 'false');
  assert.equal(t.clear().hidden, true);
  assert.equal(t.p.doc.activeElement, t.search, 'focus returns to the search field');
  assert.equal(t.results().length, 60);
});

test('search in the sheet takes words in any order and keeps adding the picked exercise', async () => {
  const t = await openPicker();
  t.type('HALTERES inclinado');
  const first = t.results()[0];
  assert.equal(first.firstChild.textContent, 'Supino inclinado com halteres');
  first.click();
  assert.match(t.p.doc.getElementById('view').textContent, /Supino inclinado com halteres/);
});
