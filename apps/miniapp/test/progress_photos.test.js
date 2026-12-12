'use strict';
/**
 * PR 3A-2: private progress photos (gallery, discretion mode, comparator). Synthetic data only;
 * canvas, createImageBitmap and blob: URLs are mocked.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, slide } = require('./app_harness');
const Photos = require('../src/progress-photos.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'progress-photos.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
const CATALOG = Object.assign({}, SAMPLE, { view: '' });
const isDisabled = (el) => !!(el.disabled || el.hasAttribute('disabled'));
const pid = (n) => n.toString(16).padStart(32, '0');

async function flush(turns = 14) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}
const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const PHOTOS = [
  { id: pid(3), angle: 'frente', date: '2026-12-08', width: 720, height: 960, weight: { kg: 80.1, date: '2026-12-07' } },
  { id: pid(2), angle: 'lado', date: '2026-11-20', width: 720, height: 960, weight: null },
  { id: pid(1), angle: 'frente', date: '2026-09-01', width: 720, height: 960, weight: { kg: 82.4, date: '2026-09-01' } },
];

function canvasStub(log, sizeFor) {
  return {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {}, fillStyle: '' }),
    toBlob(cb, type, quality) {
      const out = sizeFor ? sizeFor({ width: this.width, type, quality }) : { type, size: 100000 };
      log.push({ width: this.width, height: this.height, type, quality });
      cb(out === null ? null : { type: out.type, size: out.size });
    },
  };
}

async function bootPhotos({ flag = true, photos = PHOTOS, online = true, storage = storageWith(), blobStatus = 200, postStatus = 200, today = '2026-12-08', stallBlob = false } = {}) {
  const calls = [];
  const created = [];
  const revoked = [];
  const navigator = { onLine: online };
  const listeners = {};
  let list = photos.slice();
  let urlSeq = 0;
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push({ url, method, body: init && init.body, headers: (init && init.headers) || {} });
    if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { plan: true, progress: true, progressPhotos: flag } });
    if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog: CATALOG });
    if (url === '/api/profile') return jsonRes(200, { profile: null, onboardingDismissed: true });
    if (url.startsWith('/api/progress?')) {
      return jsonRes(200, { today, streak: { currentDays: 1, bestDays: 2, activeToday: true }, heatmap: [], weightSeries: [], measuresSeries: [], weeklyConsistency: [], prs: [] });
    }
    if (url === '/api/progress/photos' && method === 'GET') return jsonRes(200, { photos: list, quota: { count: list.length, bytes: 1000, maxCount: 300, maxBytes: 150000000 } });
    if (url.startsWith('/api/progress/photos?') && method === 'POST') return jsonRes(postStatus, postStatus === 200 ? { id: 'ok' } : { error: 'nope' });
    if (url.startsWith('/api/progress/photos/') && method === 'GET') {
      if (blobStatus !== 200) return jsonRes(blobStatus, { error: 'not_found' });
      return { ok: true, status: 200, blob: async () => (stallBlob ? new Promise(() => {}) : { type: 'image/jpeg', size: 10 }) };
    }
    if (url.startsWith('/api/progress/photos/') && method === 'DELETE') {
      list = list.filter((p) => !url.endsWith(p.id));
      return jsonRes(200, {});
    }
    return jsonRes(404, { error: 'not_found' });
  };
  const canvasLog = [];
  const app = await boot({
    telegram: null,
    storage,
    navigator,
    fetch,
    scripts: ['phase5-ui.js', 'progress-photos.js'], // a fresh module per page, like a page load
    globals: (ctx) => {
      ctx.location.search = '?mode=standalone';
      ctx.location.href = 'https://shape.example.test/shape/';
      return {
        AbortController,
        sessionStorage: storageWith(),
        history: { replaceState() {} },
        URL: {
          createObjectURL: () => { const u = 'blob:test/' + (++urlSeq); created.push(u); return u; },
          revokeObjectURL: (u) => revoked.push(u),
        },
        crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 255; return a; } },
        createImageBitmap: async () => ({ width: 2000, height: 3000, close() {} }),
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener() {},
      };
    },
  });
  await flush();
  const doc = app.doc;
  const realCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => (tag === 'canvas' ? canvasStub(canvasLog) : realCreate(tag));
  doc.hidden = false;
  const $ = (id) => doc.getElementById(id);
  const api = {
    app, doc, calls, created, revoked, canvasLog, navigator,
    card: () => doc.querySelector('.pp-card'),
    button: (text) => doc.querySelectorAll('button').filter((b) => b.textContent === text)[0],
    photoCalls: () => calls.filter((c) => c.url.startsWith('/api/progress/photos')),
    openProgress: async () => {
      const btn = $('btn-progress');
      assert.ok(btn, 'expected the Progresso tab');
      btn.click();
      await flush();
    },
    setOnline: (v) => {
      navigator.onLine = v;
      (listeners[v ? 'online' : 'offline'] || []).forEach((fn) => fn({}));
    },
    hide: () => {
      doc.hidden = true;
      doc.dispatchEvent({ type: 'visibilitychange', target: doc });
    },
    Photos: app.ctx.ShapeProgressPhotos,
  };
  return api;
}

/* compression ---------------------------------------------------------------------------------- */

function fakeWindow({ sizeFor, bitmap, noBitmap, image } = {}) {
  const log = [];
  const closed = [];
  const win = {
    document: { createElement: () => canvasStub(log, sizeFor) },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  };
  if (!noBitmap) {
    win.createImageBitmap = async (file, opts) => {
      log.push({ decodeOptions: opts });
      if (bitmap === 'fail') throw new Error('unsupported');
      return { width: bitmap ? bitmap.width : 4000, height: bitmap ? bitmap.height : 3000, close() { closed.push(true); } };
    };
  }
  if (image) win.Image = image;
  return { win, log, closed };
}

test('prepareImage: 1280 px, webp first, JPEG fallback, orientation honoured, bitmap closed', async () => {
  const { win, log, closed } = fakeWindow({ sizeFor: ({ type }) => ({ type: 'image/jpeg', size: 200000 }) });
  const out = await Photos.prepareImage({ name: 'a.heic' }, win);
  assert.deepEqual(log[0], { decodeOptions: { imageOrientation: 'from-image' } });
  const encodes = log.slice(1);
  assert.equal(encodes[0].type, 'image/webp'); // probe: the browser answers JPEG, so JPEG is used
  assert.equal(encodes[0].width, 1280);
  assert.equal(encodes[0].height, 960);
  assert.equal(encodes[1].type, 'image/jpeg');
  assert.equal(encodes[1].quality, 0.82);
  assert.equal(out.mime, 'image/jpeg');
  assert.equal(out.width, 1280);
  assert.equal(closed.length, 1);
});

test('prepareImage: uses WebP when the browser exports it', async () => {
  const { win } = fakeWindow({ sizeFor: ({ type }) => ({ type, size: 90000 }) });
  const out = await Photos.prepareImage({}, win);
  assert.equal(out.mime, 'image/webp');
});

test('prepareImage: lowers quality to 0.6 first, then the size to 1024 px', async () => {
  const { win, log } = fakeWindow({
    sizeFor: ({ type, width }) => ({ type, size: width === 1280 ? 900000 : 500000 }),
  });
  const out = await Photos.prepareImage({}, win);
  const encodes = log.slice(1);
  const at1280 = encodes.filter((e) => e.width === 1280).map((e) => e.quality);
  assert.deepEqual(at1280, [0.82, 0.74, 0.66, 0.6]);
  const firstSmall = encodes.findIndex((e) => e.width === 1024);
  assert.ok(firstSmall > at1280.length - 1, '1024 px only after the quality ladder ends');
  assert.equal(out.width, 1024);
  assert.ok(out.blob.size <= Photos.MAX_BYTES);
});

test('prepareImage: a photo that never fits is refused', async () => {
  const { win } = fakeWindow({ sizeFor: ({ type }) => ({ type, size: 5000000 }) });
  await assert.rejects(Photos.prepareImage({}, win), (e) => /grande demais/.test(e.userMessage));
});

test('prepareImage: undecodable image shows the JPEG hint', async () => {
  const { win } = fakeWindow({ bitmap: 'fail' });
  await assert.rejects(Photos.prepareImage({}, win), (e) => e.userMessage === 'Não consegui abrir essa imagem. Tente salvar como JPEG.');
  const none = fakeWindow({ noBitmap: true });
  await assert.rejects(Photos.prepareImage({}, none.win), (e) => /Tente salvar como JPEG/.test(e.userMessage));
});

test('prepareImage: falls back to <img> decoding when createImageBitmap is missing', async () => {
  class FakeImage {
    set src(v) { this.naturalWidth = 1000; this.naturalHeight = 500; setImmediate(() => this.onload()); }
  }
  const { win } = fakeWindow({ noBitmap: true, image: FakeImage, sizeFor: ({ type }) => ({ type, size: 1000 }) });
  const out = await Photos.prepareImage({}, win);
  assert.equal(out.width, 1000); // never upscaled
  assert.equal(out.height, 500);
});

/* gating --------------------------------------------------------------------------------------- */

test('the card is hidden when the flag is off', async () => {
  const t = await bootPhotos({ flag: false });
  await t.openProgress();
  assert.ok(t.doc.getElementById('view').textContent.includes('Progresso'));
  assert.equal(t.card(), null);
  assert.equal(t.photoCalls().length, 0);
});

test('Telegram never mounts the module nor calls the photo API', async () => {
  const calls = [];
  const tgApp = await boot({
    fetch: async (url) => { calls.push(url); return jsonRes(404, {}); },
    scripts: ['phase5-ui.js', 'progress-photos.js'],
  });
  assert.equal(tgApp.doc.querySelector('.pp-card'), null);
  assert.ok(!calls.some((u) => u.includes('progress/photos')));
  assert.ok(tgApp.ctx.ShapeProgressPhotos, 'the script itself may load');
});

/* discretion ----------------------------------------------------------------------------------- */

test('starts blurred, toggles, and hold-to-reveal shows one photo', async () => {
  const t = await bootPhotos();
  await t.openProgress();
  const card = t.card();
  assert.ok(card, 'card mounted');
  assert.ok(card.classList.contains('is-concealed'));
  assert.equal(card.querySelector('.pp-veil-btn').textContent, 'Mostrar');
  assert.equal(card.querySelectorAll('.pp-tile').length, 3);
  assert.match(CSS, /\.is-concealed \.pp-sensitive \{ filter: blur\(28px\); \}/);
  // Held tile: revealed until release.
  const tile = card.querySelector('.pp-tile');
  tile.dispatchEvent({ type: 'pointerdown', button: 0 });
  t.app.timers.run(300);
  assert.ok(tile.classList.contains('is-revealed'));
  tile.dispatchEvent({ type: 'pointerup' });
  assert.ok(!tile.classList.contains('is-revealed'));
  // A quick tap does not reveal.
  tile.dispatchEvent({ type: 'pointerdown', button: 0 });
  t.app.timers.run(50);
  tile.dispatchEvent({ type: 'pointerup' });
  t.app.timers.run(500);
  assert.ok(!tile.classList.contains('is-revealed'));
  // Global toggle.
  card.querySelector('.pp-veil-btn').click();
  assert.ok(!card.classList.contains('is-concealed'));
  assert.equal(card.querySelector('.pp-veil-btn').textContent, 'Ocultar');
});

test('re-hides on visibilitychange and when leaving the tab, revoking every blob URL', async () => {
  const t = await bootPhotos();
  await t.openProgress();
  t.card().querySelector('.pp-veil-btn').click();
  assert.ok(!t.card().classList.contains('is-concealed'));
  t.hide();
  assert.ok(t.card().classList.contains('is-concealed'), 'hidden page re-hides');
  t.doc.hidden = false;
  assert.ok(t.created.length >= 3, 'thumbnails were loaded as blob: URLs');
  // Reveal again, then switch tab.
  t.card().querySelector('.pp-veil-btn').click();
  const before = t.created.length;
  t.doc.getElementById('tab-workout').click();
  await flush();
  assert.equal(t.revoked.length, before, 'every blob URL is revoked on leaving');
  await t.openProgress();
  assert.ok(t.card().classList.contains('is-concealed'), 'comes back hidden');
  assert.ok(t.created.length > before, 'photos are fetched again, not kept');
});

test('reset() revokes every blob URL (logout / account switch) and forgets the photos', async () => {
  const t = await bootPhotos();
  await t.openProgress();
  const made = t.created.length;
  assert.ok(made >= 3);
  t.Photos.reset();
  assert.equal(t.revoked.length, made);
  assert.equal(t.card() && t.card().querySelectorAll('.pp-tile').length, 0);
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.equal((app.match(/ProgressPhotos\.reset\(\)/g) || []).length, 2, 'wired at both ShareCard.reset points');
});

test('images and weights come only through fetch with X-Shape-Account, never storage', async () => {
  const storage = storageWith();
  const t = await bootPhotos({ storage });
  await t.openProgress();
  const image = t.photoCalls().find((c) => c.url === `/api/progress/photos/${pid(3)}`);
  assert.ok(image, 'thumbnail fetched');
  assert.equal(image.headers['X-Shape-Account'], 'luan');
  for (const [, v] of storage.map) assert.ok(!/blob:|progress\/photos|data:image/.test(v));
  assert.doesNotMatch(SRC, /indexedDB|caches\.|sessionStorage/);
});

/* upload --------------------------------------------------------------------------------------- */

test('first upload asks for the exact consent, remembers it, and sends an idempotent binary POST', async () => {
  const storage = storageWith();
  const t = await bootPhotos({ storage });
  await t.openProgress();
  const input = t.doc.querySelector('input.pp-file');
  assert.equal(input.getAttribute('accept'), 'image/*');
  assert.equal(input.getAttribute('capture'), null, 'no capture: camera and gallery');
  t.button('Adicionar foto').click();
  assert.equal(t.card().querySelector('.pp-consent-text').textContent,
    'Suas fotos ficam no servidor do Shape, visíveis só na sua conta. Quem administra o servidor tem acesso técnico aos arquivos. Ao apagar, a cópia some do backup em até 7 dias.');
  t.button('Entendi, continuar').click();
  assert.equal(storage.getItem('shape.progressPhotos.consent:v1:luan'), '1');
  input.files = [{ name: 'a.jpg' }];
  input.dispatchEvent({ type: 'change', target: input });
  await flush();
  assert.ok(t.card().querySelector('.pp-preview'), 'preview before sending');
  t.button('Lado').click();
  t.button('Enviar foto').click();
  await flush();
  const post = t.calls.find((c) => c.method === 'POST' && c.url.startsWith('/api/progress/photos?'));
  assert.ok(post);
  assert.match(post.url, /^\/api\/progress\/photos\?id=[0-9a-f]{32}&angle=lado&date=2026-12-08$/);
  assert.equal(post.headers['Content-Type'], 'image/webp');
  assert.equal(post.headers['X-Shape-Account'], 'luan');
  assert.ok(post.body && post.body.size > 0);
  assert.match(t.card().textContent, /Foto enviada\./);
  // Second time: no consent screen.
  t.button('Adicionar foto').click();
  assert.equal(t.card().querySelector('.pp-consent'), null);
});

test('decode error is shown to the person', async () => {
  const t = await bootPhotos({ storage: storageWith({ 'shape.progressPhotos.consent:v1:luan': '1' }) });
  t.app.ctx.createImageBitmap = async () => { throw new Error('heic'); };
  await t.openProgress();
  const input = t.doc.querySelector('input.pp-file');
  input.files = [{ name: 'a.heic' }];
  input.dispatchEvent({ type: 'change', target: input });
  await flush();
  assert.match(t.card().textContent, /Não consegui abrir essa imagem\. Tente salvar como JPEG\./);
});

test('offline disables sending with a clear notice and never queues photos', async () => {
  const t = await bootPhotos({ storage: storageWith({ 'shape.progressPhotos.consent:v1:luan': '1' }) });
  await t.openProgress();
  t.setOnline(false);
  const add = t.button('Adicionar foto');
  assert.ok(isDisabled(add));
  assert.match(t.card().querySelector('.pp-offline').textContent, /Sem conexão\. Fotos não ficam na fila offline/);
  add.click();
  assert.equal(t.calls.filter((c) => c.method === 'POST').length, 0);
  assert.doesNotMatch(SRC, /Queue|pending/);
});

test('going offline with a prepared photo disables Enviar foto', async () => {
  const t = await bootPhotos({ storage: storageWith({ 'shape.progressPhotos.consent:v1:luan': '1' }) });
  await t.openProgress();
  const input = t.doc.querySelector('input.pp-file');
  input.files = [{ name: 'a.jpg' }];
  input.dispatchEvent({ type: 'change', target: input });
  await flush();
  t.setOnline(false);
  const send = t.button('Enviar foto');
  assert.ok(isDisabled(send));
  send.click();
  assert.equal(t.calls.filter((c) => c.method === 'POST').length, 0);
});

/* detail, delete, missing file ------------------------------------------------------------------ */

test('detail sheet: save, confirmed delete, and no share action anywhere', async () => {
  const t = await bootPhotos();
  await t.openProgress();
  t.card().querySelector('.pp-tile').click();
  await flush();
  const sheet = t.doc.getElementById('sheet');
  assert.ok(sheet.querySelector('.pp-save'));
  assert.ok(sheet.querySelector('.pp-delete'));
  assert.ok(!t.doc.querySelectorAll('button').some((b) => /compartilh|share/i.test(b.textContent + (b.getAttribute('aria-label') || ''))));
  assert.doesNotMatch(SRC, /navigator\.share|\.share\(|canShare/);
  sheet.querySelector('.pp-delete').click();
  assert.equal(t.calls.filter((c) => c.method === 'DELETE').length, 0, 'asks first');
  assert.equal(sheet.querySelector('.pp-delete-yes').classList.contains('slide-confirm'), true);
  slide(sheet.querySelector('.pp-delete-yes'));
  await flush();
  const del = t.calls.find((c) => c.method === 'DELETE');
  assert.equal(del.url, `/api/progress/photos/${pid(3)}`);
  assert.equal(t.card().querySelectorAll('.pp-tile').length, 2);
});

test('a missing file (404) shows a clear state and offers to delete the record', async () => {
  const t = await bootPhotos({ blobStatus: 404 });
  await t.openProgress();
  assert.match(t.card().textContent, /Arquivo ausente/);
  t.card().querySelector('.pp-tile').click();
  await flush();
  const sheet = t.doc.getElementById('sheet');
  assert.match(sheet.textContent, /não está mais no servidor/);
  assert.equal(sheet.querySelector('.pp-delete').textContent, 'Apagar registro');
});

/* comparator ----------------------------------------------------------------------------------- */

test('comparator: side by side by default, oldest vs newest, neutral caption', async () => {
  const t = await bootPhotos();
  await t.openProgress();
  const open = t.button('Comparar');
  assert.ok(!isDisabled(open));
  open.click();
  await flush();
  const sheet = t.doc.getElementById('sheet');
  assert.equal(sheet.querySelectorAll('.pp-figure').length, 2);
  assert.match(sheet.querySelector('.pp-legend-dates').textContent, /01\/09\/2026 → 08\/12\/2026 · 98 dias/);
  assert.match(sheet.querySelector('.pp-legend-weight').textContent, /82,4 kg → 80,1 kg \(−2,3 kg\)/);
  assert.ok(sheet.classList.contains('is-concealed') || sheet.querySelector('.pp-sheet').classList.contains('is-concealed'), 'respects discretion');
  assert.doesNotMatch(CSS.slice(CSS.indexOf('Progress photos:')), /--mint|--alert|--amber|#15803d|#c81e1e/);
});

test('comparator: slider mode moves the clip with the range input', async () => {
  const t = await bootPhotos();
  await t.openProgress();
  t.button('Comparar').click();
  await flush();
  t.button('Deslizar').click();
  const sheet = t.doc.getElementById('sheet');
  const range = sheet.querySelector('input.pp-range');
  assert.equal(range.getAttribute('min'), '0');
  assert.equal(range.getAttribute('max'), '100');
  assert.ok(range.getAttribute('aria-label'));
  assert.equal(sheet.querySelector('.pp-layer-top').style.clipPath, 'inset(0 50% 0 0)');
  range.value = '30';
  range.dispatchEvent({ type: 'input', target: range });
  assert.equal(sheet.querySelector('.pp-layer-top').style.clipPath, 'inset(0 70% 0 0)');
  assert.equal(range.getAttribute('aria-valuetext'), '30% antes, 70% depois');
});

test('Comparar is disabled without two photos of the same angle', async () => {
  const t = await bootPhotos({ photos: PHOTOS.slice(0, 2) });
  await t.openProgress();
  assert.ok(isDisabled(t.button('Comparar')));
});

/* hygiene -------------------------------------------------------------------------------------- */

test('module and styles: no innerHTML, a11y basics', () => {
  assert.doesNotMatch(SRC, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(CSS, /\.pp-btn \{[^}]*min-height: 44px/);
  assert.match(CSS, /\.pp-range \{[^}]*height: 44px/);
  assert.doesNotMatch(SRC, /capture/);
  assert.doesNotMatch(SRC, /transition/);
});

/* R1 polish -------------------------------------------------------------------------------------- */

const CONSENTED = () => storageWith({ 'shape.progressPhotos.consent:v1:luan': '1' });

async function uploadWith(t) {
  await t.openProgress();
  const input = t.doc.querySelector('input.pp-file');
  input.files = [{ name: 'a.jpg' }];
  input.dispatchEvent({ type: 'change', target: input });
  await flush();
  t.button('Enviar foto').click();
  await flush();
  return t.card().querySelector('.p5-error');
}

test('upload errors 422, 408 and 503 get their own clear messages', async () => {
  const expected = { 422: /data da foto é inválida ou está fora do intervalo/, 408: /tempo esgotado/, 503: /armazenamento de fotos está indisponível/ };
  for (const status of [422, 408, 503]) {
    const t = await bootPhotos({ storage: CONSENTED(), postStatus: status });
    const err = await uploadWith(t);
    assert.ok(err, `error shown for ${status}`);
    assert.match(err.textContent, expected[status]);
    assert.doesNotMatch(err.textContent, /Verifique a conexão/);
  }
});

test('the date limit on 29/02 never produces an invalid leap day five years back', async () => {
  const t = await bootPhotos({ storage: CONSENTED(), today: '2028-02-29' });
  await t.openProgress();
  const input = t.doc.querySelector('input.pp-file');
  input.files = [{ name: 'a.jpg' }];
  input.dispatchEvent({ type: 'change', target: input });
  await flush();
  const date = t.card().querySelector('input.pp-date');
  assert.equal(date.getAttribute('min'), '2023-02-28');
  assert.equal(date.getAttribute('max'), '2028-02-29');
});

test('the timeout stays armed until the image body has been read', async () => {
  const t = await bootPhotos({ stallBlob: true });
  await t.openProgress();
  assert.match(t.card().textContent, /Carregando…/);
  t.app.timers.run(46000);
  await flush();
  assert.match(t.card().textContent, /Não carregou/);
});

test('DEFAULT_CAPABILITIES lists progressPhotos: false', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.match(app, /photoMeal: false,\s+progressPhotos: false,/);
});
