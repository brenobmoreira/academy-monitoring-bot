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

  // One tap repeats S1, so the final action must disclose the values before saving.
  const btn2 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn2.textContent, 'Repetir 60 kg × 8 · concluir');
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

test('Workout: confirmed rows reopen and editing a decimal load updates the next empty set', async () => {
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE) });
  const card = () => cardEls(app)[0];
  const fields = () => card().querySelectorAll('.step-input');
  if (!card().classList.contains('is-open')) card().querySelector('.card-head').click();
  app.input(fields()[0], '62,5');
  app.input(fields()[1], '9');
  card().querySelector('.confirm-set-btn').click();
  assert.equal(card().querySelector('.confirm-set-btn').textContent, 'Repetir 62,5 kg × 9 · concluir');
  assert.equal(card().getAttribute('data-incomplete'), 'true');
  card().querySelectorAll('.set-pill')[1].click();
  assert.equal(fields()[3].getAttribute('placeholder'), '62,5');
  assert.equal(fields()[4].getAttribute('placeholder'), '9');
  assert.ok(card().querySelector('.set').hasAttribute('hidden'));
  card().querySelectorAll('.set-pill')[0].click();
  assert.equal(card().querySelector('.set').hidden, false);
  assert.equal(app.doc.activeElement, fields()[0]);
  app.input(fields()[0], '65');
  assert.equal(fields()[3].getAttribute('placeholder'), '65');
  assert.equal(fields()[3].value, '');
});

test('R1 [C1 & B2]: prescription without rest seconds uses suggested 1:30 (90s) and finishing exercise clears its rest timer', async () => {
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE), loadStroll: true, loadAvatar: true });
  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  const btn1 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn1.textContent, 'Confirmar série 1 · inicia 1:30', 'must use restInfo.suggested (1:30), never 0:00');

  btn1.click();
  const restBar = app.doc.getElementById('rest-bar');
  assert.equal(restBar.hidden, false);
  assert.equal(restBar.querySelector('.rest-time').textContent, '1:30', 'rest timer must start at 1:30 (90s), not 0:15');

  // Finishing exercise via button must stop the finished exercise's active rest timer (B2)
  const btn2 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn2.textContent, 'Repetir 60 kg × 8 · concluir');
  btn2.click();
  assert.equal(restBar.hidden, true, 'active rest belonging to finished exercise must be cleared on completion');
  assert.equal(app.ctx.ShapeStroll.active(), true);
});

test('R1 [A1]: typing S1 and confirming does not fabricate S2, and Concluir exercício never fills extra blank set', async () => {
  // (a) User types 60x10 in S1 of a 2-set plan and clicks confirm -> confirms S1, starts 1:30 rest, does NOT create S2
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE), loadStroll: true });
  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  app.input(cardEls(app)[0].querySelectorAll('.step-input')[0], '60');
  app.input(cardEls(app)[0].querySelectorAll('.step-input')[1], '10');
  const btn1 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn1.textContent, 'Confirmar série 1 · inicia 1:30');
  btn1.click();

  assert.equal(cardEls(app)[0].classList.contains('is-open'), true, 'exercise must stay open after confirming S1');
  assert.equal(cardEls(app)[0].querySelectorAll('.step-input').length, 3, 'must NOT create a fabricated S2');
  assert.equal(app.doc.getElementById('rest-bar').hidden, false);
  assert.equal(app.doc.getElementById('rest-bar').querySelector('.rest-time').textContent, '1:30');
  assert.equal(app.ctx.ShapeStroll.active(), false);

  // (b) With doneCount >= planned (1-set plan, S1 filled) + extra blank S2, clicking Concluir exercício must NOT fill S2
  const oneSetCat = JSON.parse(JSON.stringify(SAMPLE));
  oneSetCat.plan[0].p = '1×8–10';
  const appOne = await boot({ telegram: null, fetch: previewFetch(oneSetCat), loadStroll: true });
  if (!cardEls(appOne)[0].classList.contains('is-open')) cardEls(appOne)[0].querySelector('.card-head').click();
  appOne.input(cardEls(appOne)[0].querySelectorAll('.step-input')[0], '60');
  appOne.input(cardEls(appOne)[0].querySelectorAll('.step-input')[1], '10');
  const extraBtn2 = cardEls(appOne)[0].querySelectorAll('button').find((b) => b.textContent === 'Série 2');
  assert.ok(extraBtn2, 'expected Série 2 extra button');
  extraBtn2.click();
  assert.equal(cardEls(appOne)[0].querySelectorAll('.step-input').length, 6);

  const finishBtn = cardEls(appOne)[0].querySelector('.confirm-set-btn');
  assert.equal(finishBtn.textContent, 'Concluir exercício');
  finishBtn.click();
  assert.equal(appOne.ctx.ShapeStroll.active(), true);
  // Check extra blank S2 inputs were NOT auto-filled
  appOne.ctx.ShapeStroll.settle('cancel');
  cardEls(appOne)[0].querySelector('.card-head').click();
  const inputsAfter = cardEls(appOne)[0].querySelectorAll('.step-input');
  assert.equal(inputsAfter[3].value, '', 'extra blank S2 kg must remain empty');
  assert.equal(inputsAfter[4].value, '', 'extra blank S2 reps must remain empty');
});

test('R1 [A2]: water Desfazer toast is cleared on review and guarded against stale review/date clicks', async () => {
  const catalogWithDay = makeFoodCatalog({ loggedKcal: 0, withGoal: true });
  const capturedToasts = [];
  const app = await boot({
    view: 'food',
    catalog: catalogWithDay,
    globals: (ctx) => {
      vm.runInNewContext(MOTION_SRC, ctx, { filename: 'motion.js' });
      const origToast = ctx.ShapeMotion.toast;
      ctx.ShapeMotion.toast = (text, opts) => {
        capturedToasts.push({ text, opts });
        return origToast(text, opts);
      };
      return {};
    },
  });

  // Add +250 ml -> toast captured
  const add250 = () => app.doc.getElementById('daily-balance').querySelectorAll('.water-chip')
    .find((b) => b.getAttribute('data-water-add') === '0.25');
  add250().click();
  assert.equal(capturedToasts.length, 1);
  assert.ok(app.doc.body.querySelector('.st-toast'));

  // Enter water review -> active toasts cleared & stale onAction must not corrupt MainButton
  app.press();
  app.timers.run(400);
  assert.equal(app.review.hidden, false, 'should be on review screen');
  assert.equal(app.doc.body.querySelector('.st-toast'), null, 'toasts must be cleared on entering review');
  const mainTextInReview = app.tg.MainButton.params.text;
  capturedToasts[0].opts.onAction();
  assert.equal(app.tg.MainButton.params.text, mainTextInReview, 'stale toast action must not corrupt MainButton in review');

  // Return to form, add +250 ml on Hoje, switch date to Ontem, add +250 ml on Ontem, then fire Hoje's stale toast
  app.tg.BackButton.handler();
  add250().click();
  const hojeToast = capturedToasts[capturedToasts.length - 1];
  app.doc.getElementById('dates').children[1].click(); // Ontem
  assert.equal(app.doc.body.querySelector('.st-toast'), null, 'toasts cleared on date switch');
  add250().click(); // +250 ml on Ontem
  assert.match(app.doc.getElementById('daily-balance').querySelector('.water-val').textContent, /0,25 L/);
  hojeToast.opts.onAction(); // stale toast from Hoje must be ignored on Ontem
  assert.match(app.doc.getElementById('daily-balance').querySelector('.water-val').textContent, /0,25 L/);
});

test('R1 [M1]: invalid set (reps=0, blank kg) does not silently mutate memory when clicking confirm', async () => {
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE) });
  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  const kgInput = cardEls(app)[0].querySelectorAll('.step-input')[0];
  const repsInput = cardEls(app)[0].querySelectorAll('.step-input')[1];
  app.input(repsInput, '0');
  assert.equal(kgInput.value, '');

  cardEls(app)[0].querySelector('.confirm-set-btn').click();
  // Memory & DOM must remain unsullied (kg still empty, reps still '0', focus moved to invalid reps field)
  assert.equal(cardEls(app)[0].querySelectorAll('.step-input')[0].value, '');
  assert.equal(cardEls(app)[0].querySelectorAll('.step-input')[1].value, '0');
  assert.equal(app.doc.activeElement, cardEls(app)[0].querySelectorAll('.step-input')[1]);
  // Re-open card to ensure underlying model was not mutated silently
  cardEls(app)[0].querySelector('.card-head').click();
  cardEls(app)[0].querySelector('.card-head').click();
  assert.equal(cardEls(app)[0].querySelectorAll('.step-input')[0].value, '', 'underlying model kg must not have been mutated');
  assert.equal(cardEls(app)[0].querySelectorAll('.step-input')[1].value, '0');
});

test('R1 [M2]: unplanned exercise (planned === null) adds blank S2 and focuses it after S1 is confirmed', async () => {
  const freeCatalog = JSON.parse(JSON.stringify(SAMPLE));
  freeCatalog.plan[0].p = 'até a falha';
  const app = await boot({ telegram: null, fetch: previewFetch(freeCatalog) });
  if (!cardEls(app)[0].classList.contains('is-open')) cardEls(app)[0].querySelector('.card-head').click();
  app.input(cardEls(app)[0].querySelectorAll('.step-input')[0], '50');
  app.input(cardEls(app)[0].querySelectorAll('.step-input')[1], '12');

  // First click confirms S1 and starts rest
  const btn1 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn1.textContent, 'Confirmar série 1 · inicia 1:30');
  btn1.click();
  assert.equal(app.doc.getElementById('rest-bar').hidden, false);

  // Now all sets are confirmed and planned === null -> button offers Adicionar série 2
  const btn2 = cardEls(app)[0].querySelector('.confirm-set-btn');
  assert.equal(btn2.textContent, 'Adicionar série 2');
  btn2.click();

  const inputs = cardEls(app)[0].querySelectorAll('.step-input');
  assert.equal(inputs.length, 6, 'S2 must be added');
  assert.equal(inputs[3].value, '', 'S2 kg starts blank');
  assert.equal(inputs[4].value, '', 'S2 reps starts blank');
  assert.equal(app.doc.activeElement, inputs[3], 'S2 first input must receive focus');
});

test('confirmCardSet calls Avatar.pulse("nod") before syncProgress/changed so tick/full pulse is not cancelled', async () => {
  // 1. fill_and_confirm path (clicking confirm on a blank set with last-session hint)
  const app = await boot({ telegram: null, fetch: previewFetch(SAMPLE), loadAvatar: true });
  const card0 = cardEls(app)[0];
  if (!card0.classList.contains('is-open')) card0.querySelector('.card-head').click();

  const events = [];
  const avatar = app.ctx.ShapeAvatar;
  const origPulse = avatar.pulse;
  const origSetProgress = avatar.setProgress;
  avatar.pulse = function (kind) {
    events.push('pulse:' + kind);
    return origPulse.apply(this, arguments);
  };
  avatar.setProgress = function (p) {
    events.push('setProgress:' + p);
    return origSetProgress.apply(this, arguments);
  };

  cardEls(app)[0].querySelector('.confirm-set-btn').click();
  const nodIdx = events.indexOf('pulse:nod');
  const progIdx = events.findIndex((e) => e.startsWith('setProgress:'));
  assert.ok(nodIdx >= 0, `expected pulse:nod in ${JSON.stringify(events)}`);
  assert.ok(progIdx > nodIdx, `expected setProgress after pulse:nod, got ${JSON.stringify(events)}`);
  const pose = app.doc.getElementById('shape').querySelector('.dt-pose');
  const lastAnim = pose._animations.at(-1);
  assert.equal(
    lastAnim && lastAnim.options.duration,
    260,
    `partial set confirmation with auto-rest must keep tick (260ms) active without silent rest ring firing full (400ms), got ${lastAnim && lastAnim.options.duration}`
  );
  assert.notEqual(lastAnim.playState, 'idle', 'tick pulse must not be cancelled');

  // Verify full (400ms) still fires when reaching 100% without { silent: true }
  avatar.setProgress(0.5, { silent: true });
  const countAfterSilent = pose._animations.length;
  avatar.setProgress(1, { silent: true });
  assert.equal(pose._animations.length, countAfterSilent, 'setProgress(..., { silent: true }) must not trigger pulse');
  avatar.setProgress(0.5, { silent: true });
  avatar.setProgress(1);
  assert.equal(pose._animations.at(-1).options.duration, 400, 'setProgress(1) without silent must still fire full (400ms)');

  // 2. confirm_filled path (typing valid kg/reps then confirming)
  const card1 = cardEls(app)[1];
  if (!card1.classList.contains('is-open')) card1.querySelector('.card-head').click();
  const inputs1 = cardEls(app)[1].querySelectorAll('.step-input');
  app.input(inputs1[0], '40');
  app.input(inputs1[1], '10');
  events.length = 0;
  cardEls(app)[1].querySelector('.confirm-set-btn').click();
  const nodIdx2 = events.indexOf('pulse:nod');
  const progIdx2 = events.findIndex((e) => e.startsWith('setProgress:'));
  assert.ok(nodIdx2 >= 0, `expected pulse:nod on confirm_filled in ${JSON.stringify(events)}`);
  assert.ok(progIdx2 > nodIdx2, `expected setProgress after pulse:nod on confirm_filled, got ${JSON.stringify(events)}`);
});
