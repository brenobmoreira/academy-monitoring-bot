'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { boot, storageWith, foodDraft, today, SAMPLE } = require('./app_harness.js');

const INDEX_HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
const MOTION_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'motion.js'), 'utf8');

function cardEls(app) {
  return app.doc.getElementById('view').querySelectorAll('.card');
}

function previewFetch(catalog) {
  return () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(catalog),
  });
}

function styleWidth(el) {
  if (el.style && el.style.width) return parseFloat(el.style.width);
  const raw = el.getAttribute('style') || '';
  const m = /width\s*:\s*([0-9.]+)%/.exec(raw);
  return m ? parseFloat(m[1]) : NaN;
}

function makeFoodCatalog({ loggedKcal = 1200, withGoal = true } = {}) {
  const ownName = 'Frango grelhado V3';
  const cat = Object.assign({}, SAMPLE, {
    today: today(),
    foods: [ownName],
    fv: [[0, 0, 100, 160, 32, 0, 3, null, null]],
    fu: ['g'],
  });
  if (withGoal) cat.goal = { k: 2400, p: 160, c: 240, g: 60 };
  else delete cat.goal;
  if (loggedKcal !== null) cat.day = { k: loggedKcal, p: 80, c: 120, g: 30, w: 1.0 };
  else delete cat.day;
  return cat;
}

test('V3 Workout: .card.is-open marks only active card and .set-trail pills focus set inputs', async () => {
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE) });
  const cards = cardEls(app);
  assert.ok(cards.length >= 2);
  const initiallyOpen = cards.filter((c) => c.classList.contains('is-open'));
  assert.equal(initiallyOpen.length, cards.filter((c) => c.querySelector('.card-head').getAttribute('aria-expanded') === 'true').length);

  if (!cards[0].classList.contains('is-open')) cards[0].querySelector('.card-head').click();
  assert.equal(cardEls(app)[0].classList.contains('is-open'), true);
  assert.equal(cardEls(app)[1].classList.contains('is-open'), false);

  const trail = cardEls(app)[0].querySelector('.set-trail');
  assert.ok(trail, 'expected .set-trail inside open card');
  const pills = trail.querySelectorAll('.set-pill');
  assert.ok(pills.length >= 2, 'expected at least 2 set pills for 2-set prescription');
  assert.equal(pills[0].textContent, 'S1');
  assert.equal(pills[0].classList.contains('is-current'), true);
  assert.equal(pills[1].textContent, 'S2');

  // Typing into set 1 updates S1 pill live without rebuilding inputs
  const kg1 = cardEls(app)[0].querySelectorAll('.step-input')[0];
  const reps1 = cardEls(app)[0].querySelectorAll('.step-input')[1];
  app.input(kg1, '60');
  app.input(reps1, '10');
  const livePills = cardEls(app)[0].querySelectorAll('.set-trail .set-pill');
  assert.equal(livePills[0].textContent, 'S1 60×10');
  assert.equal(livePills[0].classList.contains('is-done'), true);
  assert.equal(livePills[1].classList.contains('is-current'), true);

  // Clicking S1 pill focuses set 1's first .step-input
  livePills[0].click();
  assert.equal(app.doc.activeElement, cardEls(app)[0].querySelectorAll('.step-input')[0]);

  // Clicking future planned pill S2 adds set 2 and focuses its first .step-input
  cardEls(app)[0].querySelectorAll('.set-trail .set-pill')[1].click();
  const afterInputs = cardEls(app)[0].querySelectorAll('.step-input');
  assert.equal(afterInputs.length, 6, 'expected 2 work sets x 3 inputs (kg, reps, rir)');
  assert.equal(app.doc.activeElement, afterInputs[3]);
});

test('V3 Workout: .confirm-set-btn starts auto-rest, updates .rest-progress-fill, and preserves Shaping stroll on final set', async () => {
  let now = 200000;
  const pulses = [];
  const app = await boot({
    telegram: null,
    fetch: previewFetch(SAMPLE),
    loadStroll: true,
    loadAvatar: true,
    globals: {
      __shapeNow: () => now,
    },
  });

  const origPulse = app.ctx.ShapeAvatar.pulse;
  app.ctx.ShapeAvatar.pulse = (kind) => {
    pulses.push(kind);
    return origPulse.call(app.ctx.ShapeAvatar, kind);
  };

  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  const btn1 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.ok(btn1, 'expected .confirm-set-btn inside open card');
  assert.match(btn1.textContent, /^Confirmar série 1 · inicia /);

  // Confirm set 1 -> pre-fills from last workout & starts rest automatically
  btn1.click();
  const restBar = app.doc.getElementById('rest-bar');
  assert.equal(restBar.hidden, false, 'rest bar must open automatically after confirming non-final set');
  const fill = restBar.querySelector('.rest-progress-fill');
  assert.ok(fill, 'expected .rest-progress-fill inside #rest-bar');
  assert.equal(fill.style.width, '100%');
  assert.ok(pulses.includes('nod'), 'expected Avatar.pulse(nod)');

  // Advance clock halfway through rest and verify .rest-progress-fill shrinks
  const [m, s] = restBar.querySelector('.rest-time').textContent.split(':').map(Number);
  now += Math.round(((m * 60 + s) * 1000) / 2);
  app.timers.run(300);
  const midWidth = parseFloat(fill.style.width);
  assert.ok(midWidth > 40 && midWidth < 60, `expected mid-rest progress width near 50%, got ${fill.style.width}`);

  // Confirm final planned set (set 2) -> button says "Concluir exercício" and fires Shaping stroll
  const btn2 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn2.textContent, 'Concluir exercício');
  btn2.click();
  assert.equal(app.ctx.ShapeStroll.active(), true, 'expected Shaping stroll to fire when final planned set is confirmed');
});

test('V3 Food: .balance-fill-ghost previews plate in kcal and macros and resets to 0% when plate is empty', async () => {
  const catalogWithDay = makeFoodCatalog({ loggedKcal: 1200, withGoal: true });
  const items = [{ kind: 'food', food: catalogWithDay.foods[0], qty: '200', unit: 'g' }];

  const withPlate = await boot({
    view: 'food',
    catalog: catalogWithDay,
    storage: storageWith(foodDraft(today(), { items })),
  });
  const box = withPlate.doc.getElementById('daily-balance');
  const ghosts = box.querySelectorAll('.balance-fill-ghost');
  assert.equal(ghosts.length, 4, 'expected 4 .balance-fill-ghost bars (kcal + 3 macros)');
  const kcalGhostW = styleWidth(ghosts[0]);
  const kcalSolidW = styleWidth(box.querySelectorAll('.balance-fill')[0]);
  assert.equal(kcalSolidW, 50, 'logged kcal solid bar should be 1200/2400 = 50%');
  assert.ok(kcalGhostW > kcalSolidW, `expected kcal ghost (${kcalGhostW}%) > solid (${kcalSolidW}%)`);

  // Protein ghost must also exceed solid logged protein (80/160 = 50%, +64g = 90%)
  const protGhostW = styleWidth(ghosts[1]);
  const protSolidW = styleWidth(box.querySelectorAll('.balance-fill')[1]);
  assert.equal(protSolidW, 50);
  assert.equal(protGhostW, 90);

  // Empty plate -> all 4 ghost fills are 0%
  const emptyPlate = await boot({
    view: 'food',
    catalog: catalogWithDay,
  });
  const emptyGhosts = emptyPlate.doc.getElementById('daily-balance').querySelectorAll('.balance-fill-ghost');
  assert.equal(emptyGhosts.length, 4);
  emptyGhosts.forEach((g, idx) => {
    assert.equal(styleWidth(g), 0, `ghost #${idx} must be 0% when plate is empty`);
  });
});

test('V3 Food: stepWater(+0.25) triggers Sonner toast with Desfazer that reverts delta while keeping .water-undo in DOM', async () => {
  const catalogWithDay = makeFoodCatalog({ loggedKcal: 0, withGoal: true });
  const app = await boot({
    view: 'food',
    catalog: catalogWithDay,
    globals: (ctx) => {
      vm.runInNewContext(MOTION_SRC, ctx, { filename: 'motion.js' });
      return {};
    },
  });

  const add250 = app.doc.getElementById('daily-balance').querySelectorAll('.water-chip')
    .find((b) => b.getAttribute('data-water-add') === '0.25');
  assert.ok(add250);
  add250.click();

  // .water-undo stays in DOM
  assert.ok(app.doc.getElementById('daily-balance').querySelector('.water-undo'), '.water-undo must remain in DOM');
  assert.match(app.doc.getElementById('daily-balance').querySelector('.water-val').textContent, /1,25 L/);

  // Sonner toast with "Desfazer" action appears
  const toast = app.doc.body.querySelector('.st-toast');
  assert.ok(toast, 'expected Sonner .st-toast after +250 ml');
  const undoBtn = toast.querySelector('.st-toast-action');
  assert.ok(undoBtn, 'expected .st-toast-action button');
  assert.equal(undoBtn.textContent, 'Desfazer');

  // Clicking Desfazer reverts the water delta cleanly
  undoBtn.click();
  assert.match(app.doc.getElementById('daily-balance').querySelector('.water-val').textContent, /1 L/);
  assert.equal(app.doc.getElementById('daily-balance').querySelector('.water-undo'), null);
});

test('V3 Dock: #dock-primary toggles .is-quiet in workout and food views', async () => {
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE) });
  const dockPrimary = app.doc.getElementById('dock-primary');

  // Workout initial state (0 filled) -> quiet
  assert.equal(dockPrimary.classList.contains('is-quiet'), true);

  // Fill set 1 on card 0 while card 0 is still open -> still quiet (doesn't fight .confirm-set-btn)
  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  app.input(cardEls(app)[0].querySelectorAll('.step-input')[0], '60');
  app.input(cardEls(app)[0].querySelectorAll('.step-input')[1], '8');
  assert.equal(dockPrimary.classList.contains('is-quiet'), true);

  // Close card 0 with filled sets -> no card open + sets ready -> full Ember (not quiet)
  cardEls(app)[0].querySelector('.card-head').click();
  assert.equal(dockPrimary.classList.contains('is-quiet'), false);

  // Switch to food tab with empty plate & 0 water -> quiet
  app.tab('food');
  assert.equal(dockPrimary.classList.contains('is-quiet'), true);

  // Add +250 ml water -> full Ember (not quiet)
  const add250 = app.doc.getElementById('daily-balance').querySelectorAll('.water-chip')
    .find((b) => b.getAttribute('data-water-add') === '0.25');
  add250.click();
  assert.equal(dockPrimary.classList.contains('is-quiet'), false);
});

test('V3 Tabs & Shaping Ring: SVG icons with aria-hidden in tabs + syncProgress feeds kcal ratio on food tab', async () => {
  assert.match(INDEX_HTML, /id="tab-workout"[^>]*><svg[^>]*width="17"[^>]*height="17"[^>]*stroke-width="1\.8"[^>]*aria-hidden="true"/);
  assert.match(INDEX_HTML, /id="tab-food"[^>]*><svg[^>]*width="17"[^>]*height="17"[^>]*stroke-width="1\.8"[^>]*aria-hidden="true"/);
  assert.match(CSS, /\.water-track\s*\{[^}]*height:\s*2px;/);

  // Food tab with kcal goal -> Avatar.setProgress receives (logged + plate) / goal.kcal
  const progressCalls = [];
  const catalogWithGoal = makeFoodCatalog({ loggedKcal: 1200, withGoal: true });
  const appWithGoal = await boot({
    view: 'food',
    catalog: catalogWithGoal,
    loadAvatar: true,
  });
  const origSetProg = appWithGoal.ctx.ShapeAvatar.setProgress;
  appWithGoal.ctx.ShapeAvatar.setProgress = (v) => {
    progressCalls.push(v);
    return origSetProg.call(appWithGoal.ctx.ShapeAvatar, v);
  };
  // Trigger syncProgress via adding +250 ml water or switching tab back to food
  appWithGoal.tab('workout');
  appWithGoal.tab('food');
  assert.ok(progressCalls.length > 0);
  assert.equal(progressCalls[progressCalls.length - 1], 0.5, 'expected 1200/2400 = 0.5 on Shaping ring');

  // Food tab without kcal goal -> fallback to items.length / 3
  const fallbackCalls = [];
  const catalogNoGoal = makeFoodCatalog({ loggedKcal: null, withGoal: false });
  const appNoGoal = await boot({
    view: 'food',
    catalog: catalogNoGoal,
    loadAvatar: true,
    storage: storageWith(foodDraft(today(), { items: [{ kind: 'description', description: 'banana' }] })),
  });
  const origSetProg2 = appNoGoal.ctx.ShapeAvatar.setProgress;
  appNoGoal.ctx.ShapeAvatar.setProgress = (v) => {
    fallbackCalls.push(v);
    return origSetProg2.call(appNoGoal.ctx.ShapeAvatar, v);
  };
  appNoGoal.tab('workout');
  appNoGoal.tab('food');
  assert.ok(Math.abs(fallbackCalls[fallbackCalls.length - 1] - (1 / 3)) < 0.001, 'expected fallback items.length / 3');
});

test('V3 Telegram compatibility: tg.MainButton stays intact on workout and food tabs', async () => {
  const app = await boot();
  assert.equal(app.tg.MainButton.params.is_visible, true);
  assert.equal(app.tg.MainButton.params.text, 'Revisar treino');

  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  cardEls(app)[0].querySelector('.confirm-set-btn').click();
  assert.equal(app.tg.MainButton.params.is_visible, true);
  assert.equal(app.tg.MainButton.params.text, 'Revisar treino (1)');

  app.tab('food');
  assert.equal(app.tg.MainButton.params.is_visible, true);
  assert.equal(app.tg.MainButton.params.text, 'Revisar refeição');
});
