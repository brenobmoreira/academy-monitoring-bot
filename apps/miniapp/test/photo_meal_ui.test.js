'use strict';
/**
 * PR 1B "Foto do prato": canvas compression (mocked), cancellation, appending the estimate without
 * touching typed items, capability / offline gating and `source: "photo"` on save.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot, storageWith, SAMPLE, C } = require('./app_harness');
const P = require('../src/photo-meal.js');

async function flush(turns = 12) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

/** A canvas whose JPEG size depends on the pass; records every draw. */
function fakeCanvasEnv({ width = 4000, height = 3000, sizeFor = () => 100000, fetch } = {}) {
  const draws = [];
  const env = {
    draws,
    AbortController,
    fetch,
    createImageBitmap: async () => ({ width, height, close() {} }),
    document: {
      createElement() {
        const canvas = {
          getContext: () => ({
            fillRect() {},
            drawImage: (_img, _x, _y, w, h) => draws.push({ w, h }),
          }),
          toBlob(cb, type, quality) {
            const draw = draws[draws.length - 1];
            draw.quality = quality;
            draw.type = type;
            cb({ size: sizeFor(draws.length), type });
          },
        };
        return canvas;
      },
    },
  };
  return env;
}

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const DRAFT = {
  items: [
    { name: 'Arroz branco cozido', foodId: 't1', grams: 150, confidence: 'high' },
    { name: 'Peito de frango grelhado', foodId: 't2', grams: 120.5, confidence: 'low' },
    { name: '=Molho <img src=x>', foodId: null, grams: 30, confidence: 'low' },
  ],
  totals: { kcal: 383, protein_g: 42, carbs_g: 42, fat_g: 3, fiber_g: 2 },
  note: 'Não dá para ver o óleo usado no preparo.',
};

test('compress redraws on a canvas at 1024 px, JPEG 0.7, and steps down toward 300 KB', async () => {
  const small = fakeCanvasEnv();
  const blob = await P.compress({}, small);
  assert.equal(blob.type, 'image/jpeg', 'redrawn JPEG: EXIF of the original never goes along');
  assert.deepEqual(small.draws, [{ w: 1024, h: 768, quality: 0.7, type: 'image/jpeg' }]);

  const heavy = fakeCanvasEnv({ sizeFor: (n) => (n < 3 ? 400 * 1024 : 200 * 1024) });
  await P.compress({}, heavy);
  assert.deepEqual(heavy.draws.map((d) => [d.w, d.quality]), [[1024, 0.7], [1024, 0.55], [800, 0.55]]);

  const tiny = fakeCanvasEnv({ width: 640, height: 480 });
  await P.compress({}, tiny);
  assert.equal(tiny.draws[0].w, 640, 'never upscales');

  await assert.rejects(P.compress({}, fakeCanvasEnv({ sizeFor: () => 600 * 1024 + 1 })), { code: 'too_large' });
});

test('the controller posts the JPEG with cookie auth and the hint', async () => {
  const calls = [];
  const env = fakeCanvasEnv({
    fetch: async (url, init) => { calls.push({ url, init }); return jsonRes(200, DRAFT); },
  });
  const out = await P.createController({ env }).run({}, { account: 'luan', hint: ' arroz integral ' });
  assert.equal(out.status, 'ok');
  assert.equal(calls[0].url, '/api/meals/photo-draft?hint=arroz%20integral');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'image/jpeg', 'X-Shape-Account': 'luan' });
});

test('cancel aborts the request and discards a late answer', async () => {
  let release;
  let signal;
  const env = fakeCanvasEnv({
    fetch: (url, init) => { signal = init.signal; return new Promise((r) => { release = r; }); },
  });
  const ctrl = P.createController({ env });
  const running = ctrl.run({}, {});
  await flush();
  assert.equal(ctrl.isBusy(), true);
  ctrl.cancel();
  assert.equal(signal.aborted, true);
  assert.equal(ctrl.isBusy(), false);
  release(jsonRes(200, DRAFT));
  assert.deepEqual(await running, { status: 'cancelled' });
});

test('planDraft: known foods become catalog items, the rest "sem cálculo", within the free slots', () => {
  const catalog = {
    foods: ['Arroz branco cozido', 'Peito de frango grelhado'],
    nutrition: {},
  };
  const plan = P.planDraft(DRAFT, catalog, 20);
  assert.deepEqual(plan.items.map((i) => [i.kind, i.food || i.description, i.qty, i.photo, i.lowConfidence]), [
    ['food', 'Arroz branco cozido', '150', true, false],
    ['food', 'Peito de frango grelhado', '120,5', true, true],
    ['description', 'Molho <img src=x>', '30', true, true],
  ]);
  assert.deepEqual(plan.warnings, [DRAFT.note]);
  const full = P.planDraft(DRAFT, catalog, 1);
  assert.equal(full.items.length, 1);
  assert.match(full.warnings.join(' '), /Limite de itens/);
});

/* The app ---------------------------------------------------------------------------------------- */

const CATALOG = Object.assign({}, SAMPLE, {
  view: '',
  meals: ['Café da manhã', 'Almoço', 'Lanche', 'Jantar'],
  foods: ['Arroz branco cozido', 'Peito de frango grelhado'],
  foodValues: {
    'Arroz branco cozido': ['g', 100, 128, 2.5, 28.1, 0.2, '', null],
    'Peito de frango grelhado': ['g', 100, 159, 32, 0, 2.5, '', null],
  },
});

const today = () => C.todayIn(CATALOG.tz, new Date());

/** The standalone PWA on the Refeição tab, with one item already typed on the plate. */
async function bootPhoto({ photoMeal = true, onLine = true, consent = true, photoReply } = {}) {
  const calls = [];
  const storage = storageWith();
  if (consent) storage.setItem(P.CONSENT_KEY, '1');
  const navigator = { onLine: true };
  const windowListeners = {};
  const env = fakeCanvasEnv();
  const fetch = async (url, init) => {
    calls.push({ url, method: (init && init.method) || 'GET', body: init && init.body, signal: init && init.signal });
    if (url === '/api/capabilities') {
      return jsonRes(200, { authMode: 'multi', features: { photoMeal, foodPortions: true } });
    }
    if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog: CATALOG });
    if (url === '/api/profile') return jsonRes(200, { profile: null, onboardingDismissed: true });
    if (url.startsWith('/api/meals/photo-draft')) return photoReply ? photoReply() : jsonRes(200, DRAFT);
    if (url === '/api/meals') return jsonRes(200, { status: 'saved' });
    return jsonRes(404, { error: 'not_found' });
  };
  const app = await boot({
    telegram: null,
    storage,
    navigator,
    fetch,
    globals: (ctx) => {
      ctx.location.search = '?mode=standalone';
      ctx.location.href = 'https://shape.example.test/shape/';
      const createElement = ctx.document.createElement.bind(ctx.document);
      ctx.document.createElement = (tag) => (tag === 'canvas' ? env.document.createElement(tag) : createElement(tag));
      return {
        ShapePhoto: P, // index.html loads photo-meal.js before app.js
        AbortController,
        sessionStorage: storageWith(),
        history: { replaceState() {} },
        createImageBitmap: env.createImageBitmap,
        addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
        removeEventListener() {},
      };
    },
  });
  await flush();
  app.tab('food');
  await flush();
  const doc = app.doc;
  const $ = (id) => doc.getElementById(id);
  const button = (text) => doc.querySelectorAll('button').find((b) => b.textContent === text);
  const names = () => doc.querySelectorAll('.plate-name').map((n) => n.textContent);
  /** A meal chosen and one item typed by hand, as a user would. */
  const typeItem = () => {
    button('Almoço').click();
    button('Sem cálculo').click();
    app.input(doc.querySelector('.textarea'), 'pastel de feira');
    button('Pôr no prato').click();
  };
  const pickFile = async () => {
    const input = $('photo-meal-input');
    input.files = [{ name: 'prato.jpg' }];
    input.dispatchEvent({ type: 'change', target: input });
    await flush();
  };
  return { app, calls, storage, navigator, windowListeners, $, button, names, typeItem, pickFile };
}

const photoCalls = (calls) => calls.filter((c) => c.url.startsWith('/api/meals/photo-draft'));

test('flag off hides the button; flag on shows it', async () => {
  const off = await bootPhoto({ photoMeal: false });
  assert.equal(off.$('btn-photo-meal'), null);
  assert.equal(off.$('photo-meal-input'), null);

  const on = await bootPhoto();
  assert.equal(on.$('btn-photo-meal').textContent, 'Foto do prato');
  const input = on.$('photo-meal-input');
  assert.equal(input.getAttribute('accept'), 'image/*');
  assert.equal(input.getAttribute('capture'), 'environment');
});

test('offline disables the button with "Precisa de internet"; back online enables it', async () => {
  const t = await bootPhoto();
  t.navigator.onLine = false;
  t.windowListeners.offline.forEach((fn) => fn());
  assert.equal(t.$('btn-photo-meal').disabled, true);
  assert.match(t.app.doc.querySelector('.photo-meal').textContent, /Precisa de internet/);

  t.navigator.onLine = true;
  t.windowListeners.online.forEach((fn) => fn());
  assert.equal(t.$('btn-photo-meal').disabled, false);
});

test('first use asks for consent before opening the camera', async () => {
  const t = await bootPhoto({ consent: false });
  let opened = 0;
  t.$('photo-meal-input').click = () => { opened += 1; };
  t.$('btn-photo-meal').click();
  assert.equal(opened, 0);
  assert.match(t.$('sheet').textContent, /um provedor externo de IA \(Google Gemini\)/);
  assert.match(t.$('sheet').textContent, /não salva a foto/);
  t.$('photo-consent-agree').click();
  assert.equal(opened, 1);
  assert.equal(t.storage.getItem(P.CONSENT_KEY), '1');
  t.$('btn-photo-meal').click();
  assert.equal(opened, 2);
});

test('the estimate is appended to typed items, flagged, never saved alone, then saved as "photo"', async () => {
  const t = await bootPhoto();
  t.typeItem();
  await t.pickFile();

  assert.deepEqual(t.names(), ['pastel de feira', 'Arroz branco cozido', 'Peito de frango grelhado', 'Molho <img src=x>']);
  const seal = t.app.doc.querySelector('.photo-seal');
  assert.match(seal.textContent, /Estimado pela foto — confira as quantidades/);
  assert.match(seal.textContent, /óleo usado no preparo/);
  assert.equal(t.app.doc.querySelectorAll('.plate-item.photo-low').length, 2);
  assert.equal(t.app.doc.querySelectorAll('img').length, 0, 'model text is never parsed as HTML');
  assert.equal(t.calls.filter((c) => c.url === '/api/meals').length, 0);

  t.app.press(); // revisar
  t.app.timers.run(5000);
  await flush();
  t.app.press(); // salvar
  await flush();
  const saved = t.calls.filter((c) => c.url === '/api/meals');
  assert.equal(saved.length, 1);
  const { args } = JSON.parse(saved[0].body);
  assert.equal(args.source, 'photo');
  assert.equal(args.items.length, 4);
});

test('cancelling while "Olhando seu prato…" aborts and leaves the plate alone', async () => {
  let release;
  const t = await bootPhoto({ photoReply: () => new Promise((r) => { release = r; }) });
  t.typeItem();
  await t.pickFile();
  assert.match(t.app.doc.querySelector('.photo-meal-status').textContent, /Olhando seu prato…/);
  assert.equal(t.$('btn-photo-meal'), null);

  t.button('Cancelar').click();
  assert.equal(photoCalls(t.calls)[0].signal.aborted, true);
  release(jsonRes(200, DRAFT));
  await flush();
  assert.deepEqual(t.names(), ['pastel de feira']);
  assert.ok(t.$('btn-photo-meal'));
});

test('a server error is shown and nothing is added', async () => {
  const t = await bootPhoto({
    photoReply: () => jsonRes(504, { code: 'timeout', error: { message: 'A análise demorou demais.' } }),
  });
  await t.pickFile();
  assert.match(t.app.doc.querySelector('.photo-meal').textContent, /A análise demorou demais\./);
  assert.deepEqual(t.names(), []);
});

/** A photo whose only item is not in the catalog, so it offers "Escolher no catálogo". */
const SAUCE = () => jsonRes(200, { items: [DRAFT.items[2]], totals: {}, note: '' });

test('"Escolher no catálogo" keeps the estimate until the swap, and the meal is still "photo"', async () => {
  const t = await bootPhoto({ photoReply: SAUCE });
  t.typeItem();
  await t.pickFile();
  const plate = ['pastel de feira', 'Molho <img src=x>'];

  t.button('Escolher no catálogo').click();
  assert.deepEqual(t.names(), plate);
  t.button('Sem cálculo').click(); // gave up by switching mode
  t.button('Alimento').click();
  assert.deepEqual(t.names(), plate);
  assert.equal(t.button('Manter como está'), undefined);

  t.button('Escolher no catálogo').click();
  t.button('Manter como está').click();
  assert.deepEqual(t.names(), plate);

  t.button('Escolher no catálogo').click();
  const search = t.app.doc.querySelectorAll('input').find((i) => i.getAttribute('aria-label') === 'Buscar alimento');
  t.app.input(search, 'arroz');
  t.button('Arroz branco cozido').click();
  assert.deepEqual(t.names(), plate, 'picking the food alone changes nothing');
  t.button('Pôr no prato').click();
  assert.deepEqual(t.names(), ['pastel de feira', 'Arroz branco cozido']);
  assert.ok(t.app.doc.querySelector('.photo-seal'));

  t.app.press();
  t.app.timers.run(5000);
  await flush();
  t.app.press();
  await flush();
  const { args } = JSON.parse(t.calls.find((c) => c.url === '/api/meals').body);
  assert.equal(args.source, 'photo');
  assert.equal(args.items.length, 2);
});

/** A photo still being analysed; `answer()` delivers the estimate. */
async function pendingPhoto() {
  let release;
  const t = await bootPhoto({ photoReply: () => new Promise((r) => { release = r; }) });
  t.typeItem();
  await t.pickFile();
  t.answer = async () => { release(jsonRes(200, DRAFT)); await flush(); };
  return t;
}

test('a late estimate still joins the same plate after more typing', async () => {
  const t = await pendingPhoto();
  t.button('Jantar').click();
  await t.answer();
  assert.equal(t.names().length, 4);
});

test('a late estimate is dropped after the plate was cleared', async () => {
  const t = await pendingPhoto();
  t.button('Limpar prato').click();
  await t.answer();
  assert.deepEqual(t.names(), []);
  assert.ok(t.$('btn-photo-meal'));
  assert.match(t.app.doc.body.textContent, /não somei a foto/);
});

test('a late estimate is dropped after the date changed', async () => {
  const t = await pendingPhoto();
  t.app.doc.querySelectorAll('.date-chip')[1].click();
  await t.answer();
  assert.deepEqual(t.names(), ['pastel de feira']);
});

test('a late estimate is dropped while the plate is under review', async () => {
  const t = await pendingPhoto();
  t.app.press();
  t.app.timers.run(5000); // the review opens
  await flush();
  await t.answer();
  t.app.press();
  await flush();
  const { args } = JSON.parse(t.calls.find((c) => c.url === '/api/meals').body);
  assert.equal(args.items.length, 1);
});
