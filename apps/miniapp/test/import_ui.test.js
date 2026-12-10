'use strict';
/**
 * PR 2D "Trazer treinos do Hevy ou Strong": preview, name solving, commit, undo, the offline state,
 * the capability gate and the "Hevy" seal in the exercise history. Synthetic data only.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE } = require('./app_harness');
const I = require('../src/import.js');

const TITLE = 'Trazer treinos do Hevy ou Strong';
const IMPORT_ID = 'a'.repeat(32);
const EVIL = '<img src=x onerror=alert(1)>';

async function flush(turns = 12) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const PREVIEW = {
  importId: IMPORT_ID,
  format: 'hevy',
  workouts: 142,
  dateRange: { from: '2024-03-04', to: '2026-12-01' },
  sets: 3104,
  skipped: { cardio: 23, invalid: 0 },
  duplicates: 6,
  alreadyImported: 0,
  exercises: [
    { raw: 'Bench Press (Barbell)', count: 40, match: { id: 1, name: 'Supino Reto Barra', via: 'alias' }, suggestions: [] },
    { raw: EVIL, count: 3, match: null, suggestions: [{ id: 7, name: 'Remada Curvada' }] },
    { raw: 'Aparelho da academia', count: 1, match: null, suggestions: [] },
    { raw: 'Prancha esquisita', count: 2, match: null, suggestions: [] },
  ],
};

const CATALOG = Object.assign({}, SAMPLE, { view: '' });
const LIBRARY = { exercises: [{ id: 9, name: 'Leg Press 45', group: 'Quadríceps', equipment: 'maquina', aliases: ['leg 45'] }] };

async function bootImport({ workoutImport = true, imports = [], previewReply, commitReply, history } = {}) {
  const calls = [];
  const navigator = { onLine: true };
  const windowListeners = {};
  let list = imports.slice();
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push({ url, method, body: init && init.body, headers: init && init.headers });
    if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { plan: true, workoutImport } });
    if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog: CATALOG });
    if (url === '/api/profile') return jsonRes(200, { profile: null, onboardingDismissed: true });
    if (url === '/api/exercises/catalog') return jsonRes(200, LIBRARY);
    if (url.startsWith('/api/exercises/history')) return jsonRes(200, history);
    if (url.startsWith('/api/import/workouts/preview')) return previewReply ? previewReply() : jsonRes(200, PREVIEW);
    if (url.endsWith('/commit')) {
      if (commitReply) return commitReply();
      list = [{ importId: IMPORT_ID, format: 'hevy', workouts: 136, dateRange: PREVIEW.dateRange }];
      return jsonRes(200, { importId: IMPORT_ID, imported: 136, skippedDuplicates: 6, createdExercises: 1 });
    }
    if (url === '/api/import/workouts') return jsonRes(200, { imports: list });
    if (url === `/api/import/${IMPORT_ID}` && method === 'DELETE') { list = []; return jsonRes(200, {}); }
    return jsonRes(404, { error: 'not_found' });
  };
  const app = await boot({
    telegram: null,
    storage: storageWith(),
    navigator,
    fetch,
    globals: (ctx) => {
      ctx.location.search = '?mode=standalone';
      ctx.location.href = 'https://shape.example.test/shape/';
      return {
        ShapeImportUI: I, // index.html loads import.js before app.js
        ShapePhase5UI: require('../src/phase5-ui.js'),
        AbortController,
        sessionStorage: storageWith(),
        history: { replaceState() {} },
        addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
        removeEventListener() {},
      };
    },
  });
  await flush();
  const doc = app.doc;
  const $ = (id) => doc.getElementById(id);
  const buttons = (text) => doc.querySelectorAll('button').filter((b) => b.textContent === text);
  const button = (text) => buttons(text)[0];
  const text = () => $('view').textContent;
  const setOnline = (value) => {
    navigator.onLine = value;
    (windowListeners[value ? 'online' : 'offline'] || []).forEach((fn) => fn({}));
  };
  const openProfile = async () => {
    const profile = doc.querySelectorAll('button').find((b) => b.textContent.includes('Meu perfil'));
    assert.ok(profile, 'expected the "Meu perfil" button');
    profile.click();
    await flush();
  };
  const openImport = async () => {
    await openProfile();
    button(TITLE).click();
    await flush();
  };
  const pickFile = async (file = { size: 100, text: async () => 'title,start_time\nsecret-row' }) => {
    const input = $('import-file');
    input.files = [file];
    input.dispatchEvent({ type: 'change', target: input });
    await flush();
  };
  const rows = () => doc.querySelectorAll('.import-name');
  const inRow = (row, label) => row.querySelectorAll('button').find((b) => b.textContent === label);
  return { app, calls, doc, $, button, buttons, text, setOnline, openProfile, openImport, pickFile, rows, inRow, storage: app.storage };
}

const commitCalls = (calls) => calls.filter((c) => c.url.endsWith('/commit'));

test('summary and source labels', () => {
  assert.equal(I.summaryText(PREVIEW), '142 treinos de mar/2024 a dez/2026 · 3.104 séries · 6 parecem repetidos');
  assert.equal(I.sourceLabel('import_strong'), 'Strong');
  assert.equal(I.sourceLabel('app'), '');
  assert.equal(I.sourceLabel('constructor'), '');
});

test('hidden without the feature flag', async () => {
  const { openProfile, button } = await bootImport({ workoutImport: false });
  await openProfile();
  assert.equal(button(TITLE), undefined);
});

test('disabled while offline, with a hint, and back when the connection returns', async () => {
  const { openProfile, button, text, setOnline, calls } = await bootImport();
  await openProfile();
  assert.equal(button(TITLE).hasAttribute('disabled'), false);
  setOnline(false);
  assert.equal(button(TITLE).hasAttribute('disabled'), true);
  assert.match(text(), /sem internet/);
  setOnline(true);
  assert.equal(button(TITLE).hasAttribute('disabled'), false);
  assert.equal(calls.filter((c) => c.url.startsWith('/api/import')).length, 0);
});

test('preview, solving the unknown names and commit', async () => {
  const t = await bootImport();
  await t.openImport();
  assert.match(t.text(), /Onde exportar/);
  assert.equal(t.$('import-file').getAttribute('accept'), '.csv,text/csv');
  await t.pickFile();

  const sent = t.calls.find((c) => c.url.startsWith('/api/import/workouts/preview'));
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/api/import/workouts/preview?unit=kg');
  assert.deepEqual(Object.assign({}, sent.headers), { 'Content-Type': 'text/csv', 'X-Shape-Account': 'luan' });
  assert.equal(sent.body, 'title,start_time\nsecret-row', 'the raw file');
  assert.ok(![...t.storage.map.values()].some((v) => v.includes('secret-row')), 'the file is never stored');

  assert.match(t.text(), /142 treinos de mar\/2024 a dez\/2026 · 3\.104 séries · 6 parecem repetidos/);
  assert.match(t.text(), /23 séries de cardio não importadas/);
  assert.equal(t.rows().length, 3, 'only the unknown names');
  assert.match(t.app.say(), /Quase lá — só 3 nomes para conferir/);
  assert.equal(t.doc.querySelectorAll('img').length, 0, 'names from the file are text, never markup');
  assert.ok(t.text().includes(EVIL));
  const confirm = () => t.doc.querySelector('.import-confirm');
  assert.equal(confirm().textContent, 'Importar 136 treinos');
  assert.equal(confirm().hasAttribute('disabled'), true);

  // 1: a suggestion.
  t.inRow(t.rows()[0], 'Remada Curvada').click();
  assert.match(t.rows()[0].textContent, /Vira: Remada Curvada/);

  // 2: search the whole catalog.
  t.inRow(t.rows()[1], 'Buscar no catálogo').click();
  const search = t.rows()[1].querySelector('input');
  t.app.input(search, 'leg 45');
  t.rows()[1].querySelector('.result').click();
  assert.match(t.rows()[1].textContent, /Vira: Leg Press 45/);
  assert.equal(confirm().hasAttribute('disabled'), true);

  // 3: create my own; the muscle group is required.
  t.inRow(t.rows()[2], 'Criar como meu exercício').click();
  const ok = () => t.rows()[2].querySelector('.import-create-ok');
  ok().click();
  assert.match(t.rows()[2].textContent, /Escolha o grupo muscular/);
  t.rows()[2].querySelectorAll('select')[0].value = 'Abdômen';
  ok().click();
  assert.match(t.rows()[2].textContent, /Novo exercício seu: Prancha esquisita/);
  assert.equal(confirm().hasAttribute('disabled'), false);

  const catalogBefore = t.calls.filter((c) => c.url === '/api/catalog').length;
  confirm().click();
  await flush();
  const [commit] = commitCalls(t.calls);
  assert.equal(commit.url, `/api/import/workouts/${IMPORT_ID}/commit`);
  assert.deepEqual(JSON.parse(commit.body), {
    mapping: {
      [EVIL]: { exerciseId: 7 },
      'Aparelho da academia': { exerciseId: 9 },
      'Prancha esquisita': { create: { name: 'Prancha esquisita', group: 'Abdômen' } },
    },
    remember: true,
    skipDuplicates: true,
  });
  assert.match(t.text(), /136 treinos importados · 6 repetidos pulados · 1 exercício criado/);
  assert.ok(t.button('Desfazer importação'));
  assert.ok(t.calls.filter((c) => c.url === '/api/catalog').length > catalogBefore, 'the catalog is refreshed');
});

test('"Não importar" solves a name and keeping the duplicates changes the total', async () => {
  const t = await bootImport();
  await t.openImport();
  await t.pickFile();
  for (let i = 0; i < 3; i++) t.inRow(t.rows()[i], 'Não importar').click();
  const box = t.$('import-skip-duplicates');
  box.checked = false;
  box.dispatchEvent({ type: 'change', target: box });
  const confirm = t.doc.querySelector('.import-confirm');
  assert.equal(confirm.textContent, 'Importar 142 treinos');
  confirm.click();
  await flush();
  const body = JSON.parse(commitCalls(t.calls)[0].body);
  assert.equal(body.skipDuplicates, false);
  assert.deepEqual(body.mapping[EVIL], { skip: true });
});

test('undo asks twice, deletes the import and removes it from the list', async () => {
  const t = await bootImport({
    imports: [{ importId: IMPORT_ID, format: 'strong', workouts: 12, dateRange: { from: '2025-01-02', to: '2025-01-30' } }],
  });
  await t.openImport();
  assert.match(t.text(), /Strong · 12 treinos de jan\/2025/);
  t.button('Desfazer importação').click();
  assert.equal(t.calls.filter((c) => c.method === 'DELETE').length, 0);
  t.button('Confirmar: desfazer').click();
  await flush();
  assert.deepEqual(t.calls.filter((c) => c.method === 'DELETE').map((c) => c.url), [`/api/import/${IMPORT_ID}`]);
  assert.equal(t.button('Desfazer importação'), undefined);
});

test('errors are explained and nothing is sent for a file over 5 MB', async () => {
  const big = await bootImport();
  await big.openImport();
  await big.pickFile({ size: I.MAX_BYTES + 1, text: async () => 'x' });
  assert.match(big.text(), /passa de 5 MB/);
  assert.equal(big.calls.filter((c) => c.url.includes('/preview')).length, 0);

  const limited = await bootImport({ previewReply: () => jsonRes(429, { code: 'rate_limited' }) });
  await limited.openImport();
  await limited.pickFile();
  assert.match(limited.text(), /5 prévias hoje/);
  assert.equal(limited.doc.querySelector('.import-screen .errors').getAttribute('role'), null);
  assert.match(limited.doc.getElementById('sr-announcer').textContent, /5 prévias hoje/);

  const expired = await bootImport({ commitReply: () => jsonRes(404, { code: 'import_not_found' }) });
  await expired.openImport();
  await expired.pickFile();
  for (let i = 0; i < 3; i++) expired.inRow(expired.rows()[i], 'Não importar').click();
  expired.doc.querySelector('.import-confirm').click();
  await flush();
  assert.match(expired.text(), /prévia expirou/);
  assert.ok(expired.$('import-file'));
});

test('imported sessions carry a quiet seal in the exercise history', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.match(app, /importBadge\(session\.source\)/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(css, /\.import-tag\s*\{/);
  assert.match(css, /\.import-file, \.import-select \{[^}]*min-height: 44px/);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'import.js'), 'utf8');
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('a lost commit response can simply be repeated', async () => {
  let attempts = 0;
  const t = await bootImport({
    commitReply: () => {
      if (++attempts === 1) throw new TypeError('network');
      return jsonRes(200, { importId: IMPORT_ID, imported: 136, skippedDuplicates: 6, createdExercises: 0 });
    },
  });
  await t.openImport();
  await t.pickFile();
  for (let i = 0; i < 3; i++) t.inRow(t.rows()[i], 'Não importar').click();
  t.doc.querySelector('.import-confirm').click();
  await flush();
  assert.match(t.text(), /Tente de novo: nada é duplicado/);
  t.doc.querySelector('.import-confirm').click();
  await flush();
  assert.match(t.text(), /136 treinos importados/);
});

test('future-dated sets and too many names are explained', async () => {
  const future = await bootImport({
    previewReply: () => jsonRes(200, Object.assign({}, PREVIEW, { skipped: { cardio: 0, invalid: 0, future: 2 } })),
  });
  await future.openImport();
  await future.pickFile();
  assert.match(future.text(), /2 séries com data no futuro ignoradas/);

  const many = await bootImport({ previewReply: () => jsonRes(413, { code: 'too_many_exercises' }) });
  await many.openImport();
  await many.pickFile();
  assert.match(many.text(), /mais de 500 nomes de exercício/);
});

test('session errors follow the app-wide rule: 401/403 and 409 account lock, a 403 forbidden does not', async () => {
  for (const [status, code, locks] of [[401, 'unauthenticated', true], [403, 'origin', true], [409, 'account', true], [403, 'forbidden', false]]) {
    const t = await bootImport({ previewReply: () => jsonRes(status, { code }) });
    await t.openImport();
    await t.pickFile();
    assert.equal(!!t.$('standalone-code'), locks, `${status} ${code}`);
  }
});
