'use strict';
/**
 * Ember's stroll between exercises (src/stroll.js) wired into the workout form (src/app.js):
 * when it fires, what skip / cancel / reduced motion leave behind, the finale, and packaging.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, SAMPLE, today, storageWith } = require('./app_harness');
const S = require('../src/stroll.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const QUIET = 1800; // STROLL_QUIET_MS in app.js
const RAF = { requestAnimationFrame: () => 1, cancelAnimationFrame() {} };

const view = (app) => app.doc.getElementById('view');
const cardEls = (app) => view(app).querySelectorAll('.card');
const isOpen = (el) => el.querySelector('.card-head').getAttribute('aria-expanded') === 'true';
const buttonIn = (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text);
const ghosts = (app) => app.doc.body.querySelector('.stroll-ghosts');
const skipLayer = (app) => app.doc.body.querySelector('.stroll-skip');
const finaleEl = (app) => app.doc.body.querySelector('.stroll-finale');

/** One planned set per exercise, two exercises: the quickest way to a complete workout. */
function shortCatalog(prescription = '1×8–10') {
  const c = JSON.parse(JSON.stringify(SAMPLE));
  c.plan = c.plan.filter((r) => r.s === c.next).slice(0, 2).map((r) => Object.assign({}, r, { p: prescription }));
  return c;
}

function openCard(app, i) {
  const el = cardEls(app)[i];
  if (!isOpen(el)) el.querySelector('.card-head').click();
}
/** Types kg and reps of work set `j` of card `i` (3 steppers per work set: kg, reps, RIR). */
function fillSet(app, i, j, kg, reps) {
  app.input(cardEls(app)[i].querySelectorAll('.step-input')[j * 3], kg);
  app.input(cardEls(app)[i].querySelectorAll('.step-input')[j * 3 + 1], reps);
}
function addSet(app, i, label) {
  buttonIn(cardEls(app)[i], label).click();
}
/** Lets the avatar's first-open intro land so the body can be borrowed. */
function landIntro(app) {
  app.timers.run(1500);
  const layer = app.doc.body.querySelector('.pl-intro');
  if (!layer) return;
  [layer, ...layer.querySelectorAll('div')].forEach((el) => el._animations.slice().forEach((a) => a.finish()));
}
function giveHostSize(app) {
  const host = app.doc.getElementById('shape');
  const r = { left: 16, top: 12, width: 40, height: 40, right: 56, bottom: 52 };
  host._rect = r;
  const art = host.querySelector('.dt-svg');
  if (art) art._rect = r;
}
/** Plays every cue of the running beat to the end, in time order. */
function playToEnd(app) {
  for (let guard = 0; guard < 50; guard++) {
    const clock = app.doc.body.querySelector('.stroll-clock');
    if (!clock) return;
    const pending = clock._animations.filter((a) => a.playState === 'running')
      .sort((a, b) => a.options.duration - b.options.duration);
    if (!pending.length) return;
    pending[0].finish();
  }
}

/** Supino (2 planned sets) done up to its last set; the beat is armed but waiting. */
async function supinoUpToLastSet(opts = {}) {
  const app = await boot(Object.assign({ loadStroll: true }, opts));
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  addSet(app, 0, 'Série 2');
  fillSet(app, 0, 1, '60', '7');
  return app;
}

test('the beat waits for the LAST planned set: one of two sets filled never moves the cards', async () => {
  const app = await boot({ loadStroll: true });
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  app.timers.run(QUIET * 3);
  assert.equal(app.ctx.ShapeStroll.active(), false);
  assert.equal(ghosts(app), null);
  assert.ok(isOpen(cardEls(app)[0]), 'Supino stays open with a set to go');
  assert.equal(isOpen(cardEls(app)[1]), false);

  addSet(app, 0, 'Série 2');
  fillSet(app, 0, 1, '60', '7');
  app.timers.run(QUIET - 100);
  assert.equal(app.ctx.ShapeStroll.active(), false, 'still inside the quiet window');
  app.timers.run(200);
  assert.equal(app.ctx.ShapeStroll.active(), true, 'the last set fires the beat once the user is quiet');
  assert.ok(ghosts(app));
  assert.ok(skipLayer(app));
});

test('typing in the card holds the beat until focus leaves it (focus is never stolen)', async () => {
  const app = await boot({ loadStroll: true });
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  addSet(app, 0, 'Série 2');
  const reps = () => cardEls(app)[0].querySelectorAll('.step-input')[4];
  app.focus(reps());
  fillSet(app, 0, 1, '60', '1'); // "10" passes through "1": already a valid set
  app.timers.run(QUIET * 3);
  assert.equal(app.ctx.ShapeStroll.active(), false, 'no beat while the reps field has focus');
  assert.equal(app.doc.activeElement, reps());
  app.input(reps(), '10');
  app.focus(null);
  app.timers.run(QUIET + 50);
  assert.equal(app.ctx.ShapeStroll.active(), true);
});

test('prose prescriptions never fire the beat (only an explicit NxReps tells the last set)', async () => {
  const c = shortCatalog('até a falha');
  const app = await boot({ loadStroll: true, catalog: c });
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  app.timers.run(QUIET * 3);
  assert.equal(app.ctx.ShapeStroll.active(), false);
  assert.ok(isOpen(cardEls(app)[0]));
});

test('tap to skip lands on the end state: finished card stamped closed, next card open, no ghosts', async () => {
  const app = await supinoUpToLastSet();
  app.timers.run(QUIET + 50);
  assert.ok(app.ctx.ShapeStroll.active());
  assert.match(app.say(), /Supino reto com barra fechado\. Agora: Remada curvada\./, 'aria-live bubble announces it');
  skipLayer(app).click();
  assert.equal(app.ctx.ShapeStroll.active(), false);
  assert.equal(ghosts(app), null);
  assert.equal(skipLayer(app), null);
  const [chip, next] = cardEls(app);
  assert.equal(isOpen(chip), false, 'the finished card is its stamped head');
  assert.equal(chip.getAttribute('data-status'), 'filled');
  assert.match(chip.querySelector('.card-summary').textContent, /60×8\s+60×7/);
  assert.ok(isOpen(next), 'the next exercise is open');
  assert.match(app.say(), /^Remada curvada: última vez 50 kg × 10/);
  // The open/closed state is part of the draft, so a reload reopens the right card.
  app.timers.run(1000);
  const draft = [...app.storage.map.values()].map((v) => JSON.parse(v)).find((v) => v.cards);
  assert.deepEqual(draft.cards.slice(0, 2).map((c) => !!c.open), [false, true]);
});

test('full motion: ONE body is borrowed from the avatar, walks the route and perches on the next card', async () => {
  const app = await boot({ loadStroll: true, loadAvatar: true, globals: RAF });
  landIntro(app);
  giveHostSize(app);
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  addSet(app, 0, 'Série 2');
  fillSet(app, 0, 1, '60', '7');
  app.timers.run(QUIET + 50);
  const St = app.ctx.ShapeStroll;
  assert.ok(St.active());
  const host = app.doc.getElementById('shape');
  assert.equal(host.getAttribute('data-vacant'), 'true', 'the header orb is vacant: the body is travelling');
  assert.equal(host.getAttribute('data-handoff'), 'instant', 'handed off on the same frame, no fade');
  const bodies = app.doc.body.querySelectorAll('.orb-glider');
  assert.equal(bodies.length, 1, 'exactly one travelling Ember');
  assert.ok(bodies[0]._animations.some((a) => a.frames.length > 100), 'route baked into dense WAAPI keyframes');
  assert.equal(app.ctx.ShapeAvatar.perch(cardEls(app)[1], { mode: 'card' }), false, 'nobody else can steer the borrowed body');
  const sentence = ghosts(app).querySelector('.stroll-sentence');
  assert.equal(sentence.textContent, 'Agora:Remadacurvada', 'word-by-word spans: lead, Ember slot, name');
  assert.equal(ghosts(app).querySelectorAll('.stroll-ghost').length, 2, 'finished card + next head lifted out of flow');
  const route = St.exercise.lastRoute;
  assert.ok(route.marks.tEnd > 2800 && route.marks.tEnd < 3400, `~3.1s beat, got ${route.marks.tEnd}`);

  playToEnd(app);
  assert.equal(St.active(), false, 'the beat ends by itself');
  assert.equal(ghosts(app), null);
  assert.equal(host.getAttribute('data-handoff'), null, 'body given back to the avatar');
  assert.equal(app.doc.body.querySelectorAll('.orb-glider').length, 1);
  assert.ok(isOpen(cardEls(app)[1]));
  assert.equal(isOpen(cardEls(app)[0]), false);
});

for (const skip of [false, true]) {
  test(`standalone keeps one header Shaping while editing and after the stroll (${skip ? 'skip' : 'end'})`, async () => {
    const frames = new Map();
    let id = 0;
    function flushFrames() {
      for (let i = 0; frames.size && i < 80; i++) {
        const batch = [...frames.values()];
        frames.clear();
        for (const fn of batch) fn(i * 16.67);
      }
      assert.equal(frames.size, 0);
    }
    const catalog = { ...shortCatalog(), view: 'workout', today: today() };
    const app = await boot({
      standalone: true, telegram: null, loadAvatar: true, loadStroll: true,
      globals: {
        URLSearchParams, AbortController, sessionStorage: storageWith(),
        requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
        cancelAnimationFrame(key) { frames.delete(key); },
      },
      fetch: async url => {
        const data = url === '/api/capabilities' ? { authMode: 'multi', features: {} }
          : url.startsWith('/api/catalog') ? { account: 'test', catalog } : null;
        return { ok: !!data, status: data ? 200 : 404, json: async () => data };
      },
    });
    landIntro(app);
    giveHostSize(app);
    flushFrames(); // The tab indicator also schedules its initial measurement.
    assert.ok(view(app).hasAttribute('data-daily-workout'));
    const host = app.doc.getElementById('shape');
    const art = host.querySelector('.dt-svg');
    assert.ok(art);
    const home = () => {
      assert.equal(host.querySelector('.dt-svg'), art);
      assert.equal(host.hasAttribute('data-vacant'), false);
      assert.equal(host.hasAttribute('data-handoff'), false);
      assert.equal(app.doc.querySelector('.orb-flight-layer'), null);
      assert.equal(app.ctx.ShapeAvatar.perchedBody(), null);
      assert.equal(frames.size, 0);
    };
    // Every re-rendered card must be a valid, visible perch for this regression.
    const create = app.doc.createElement.bind(app.doc);
    app.doc.createElement = tag => {
      const el = create(tag);
      if (tag === 'article') el._rect = { left: 12, top: 180, right: 378, bottom: 380, width: 366, height: 200 };
      return el;
    };
    if (isOpen(cardEls(app)[0])) cardEls(app)[0].querySelector('.card-head').click();
    openCard(app, 0);
    home();
    app.focus(cardEls(app)[0].querySelector('.step-input'));
    fillSet(app, 0, 0, '60', '8');
    home();
    app.focus(null);
    cardEls(app)[0].querySelector('.confirm-set-btn').click();
    assert.ok(app.ctx.ShapeStroll.active());
    assert.equal(host.getAttribute('data-handoff'), 'instant');
    assert.equal(app.doc.querySelectorAll('.orb-glider').length, 1);
    const body = app.doc.querySelector('.orb-glider');
    const route = app.ctx.ShapeStroll.exercise.lastRoute;
    const landing = route.pos(route.marks.tEnd);
    assert.equal(landing.x, 195, 'the stroll ends above the middle of the card, clear of the chevron');
    if (skip) skipLayer(app).click();
    else playToEnd(app);
    assert.equal(app.ctx.ShapeStroll.active(), false);
    assert.ok(isOpen(cardEls(app)[1]));
    assert.equal(app.doc.querySelector('.orb-glider'), body, 'same body flies home');
    assert.match(body.style.transform, /^translate3d\(173px,156px,0\)/, 'return starts at the landing point');
    assert.equal(host.getAttribute('data-handoff'), 'instant', 'no dashed ring on the way back');
    flushFrames();
    home();
    app.doc.dispatchEvent({ type: 'scroll' });
    app.timers.run(2500);
    home();
  });
}

test('reduced motion: 180ms cross-fades, Ember stays home, identical end state', async () => {
  const app = await boot({
    loadStroll: true, loadAvatar: true,
    globals: Object.assign({ matchMedia: (q) => ({ matches: /reduce/.test(q), addEventListener() {} }) }, RAF),
  });
  giveHostSize(app);
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  addSet(app, 0, 'Série 2');
  fillSet(app, 0, 1, '60', '7');
  app.timers.run(QUIET + 50);
  assert.ok(app.ctx.ShapeStroll.active());
  assert.equal(app.doc.body.querySelector('.orb-glider'), null, 'no travelling body');
  assert.equal(app.doc.body.querySelector('.stroll-sentence'), null, 'no sentence choreography');
  const fades = ghosts(app).querySelectorAll('.stroll-ghost').map((g) => g._animations[0]);
  fades.forEach((a) => assert.equal(a.options.duration, 180));
  playToEnd(app);
  assert.equal(app.ctx.ShapeStroll.active(), false);
  assert.equal(isOpen(cardEls(app)[0]), false);
  assert.ok(isOpen(cardEls(app)[1]));
});

test('data-motion="off" on <html> is honoured like prefers-reduced-motion', async () => {
  const app = await supinoUpToLastSet({ loadAvatar: true, globals: RAF });
  app.doc.documentElement.setAttribute('data-motion', 'off');
  app.timers.run(QUIET + 50);
  assert.ok(app.ctx.ShapeStroll.active());
  assert.equal(app.doc.body.querySelector('.orb-glider'), null);
  assert.equal(app.ctx.ShapeStroll.reduced(null), true);
});

test('opening another card by hand cancels a pending beat, and a running one lands cleanly', async () => {
  // Pending: the user taps another exercise before the quiet window ends.
  const app = await supinoUpToLastSet();
  cardEls(app)[2].querySelector('.card-head').click();
  app.timers.run(QUIET * 3);
  assert.equal(app.ctx.ShapeStroll.active(), false, 'never fires after the user took over');
  assert.ok(isOpen(cardEls(app)[0]), 'nothing was collapsed behind their back');
  assert.ok(isOpen(cardEls(app)[2]));

  // Running: a manual open mid-beat settles it first, then opens the card asked for.
  const b = await supinoUpToLastSet();
  b.timers.run(QUIET + 50);
  assert.ok(b.ctx.ShapeStroll.active());
  cardEls(b)[2].querySelector('.card-head').click();
  assert.equal(b.ctx.ShapeStroll.active(), false);
  assert.equal(ghosts(b), null);
  assert.equal(skipLayer(b), null);
  assert.deepEqual(cardEls(b).slice(0, 3).map(isOpen), [false, true, true]);
});

test('navigation (tab switch) during a beat cancels it without leaving overlays', async () => {
  const app = await supinoUpToLastSet();
  app.timers.run(QUIET + 50);
  assert.ok(app.ctx.ShapeStroll.active());
  app.tab('food');
  assert.equal(app.ctx.ShapeStroll.active(), false);
  assert.equal(ghosts(app), null);
  assert.equal(skipLayer(app), null);
});

test('without src/stroll.js the app still moves on to the next exercise (progressive enhancement)', async () => {
  const app = await boot();
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  addSet(app, 0, 'Série 2');
  fillSet(app, 0, 1, '60', '7');
  app.timers.run(QUIET + 50);
  assert.equal(isOpen(cardEls(app)[0]), false);
  assert.ok(isOpen(cardEls(app)[1]));
  assert.equal(app.doc.body.querySelector('.stroll-skip'), null);
});

test('workout finale: "Treino feito" after the last exercise, then "Revisar e salvar" reviews and sends', async () => {
  const app = await boot({ loadStroll: true, catalog: shortCatalog() });
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  app.timers.run(QUIET + 50);
  skipLayer(app).click();
  assert.ok(isOpen(cardEls(app)[1]));
  fillSet(app, 1, 0, '50', '10');
  app.timers.run(QUIET + 50);

  const fin = finaleEl(app);
  assert.ok(fin, 'the finale is on screen');
  assert.equal(fin.getAttribute('role'), 'dialog');
  assert.equal(fin.querySelector('.stroll-finale-title').getAttribute('aria-label'), 'Treino feito');
  assert.deepEqual(fin.querySelectorAll('.stroll-finale-stat b').map((b) => b.textContent), ['2', '2']);
  assert.equal(fin.querySelectorAll('.stroll-finale-list li').length, 2);
  assert.match(app.say(), /Treino feito! 2 exercícios completos\./);
  playToEnd(app);
  assert.equal(app.doc.activeElement, buttonIn(fin, 'Revisar e salvar'), 'nothing had focus: the dialog takes it');
  assert.equal(isOpen(cardEls(app)[1]), false, 'the last card is stamped closed under the finale');

  buttonIn(fin, 'Revisar e salvar').click();
  assert.equal(finaleEl(app), null);
  app.timers.run(400);
  assert.equal(app.review.hidden, false, 'the review opens');
  app.press();
  assert.equal(app.tg.sent.length, 1, 'the normal send path is untouched');
  const sent = JSON.parse(app.tg.sent[0]);
  assert.equal(sent.args.exercises.length, 2);
});

test('finale: "Voltar à ficha" and Escape just close it; the form keeps every set', async () => {
  const app = await boot({ loadStroll: true, catalog: shortCatalog() });
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  app.timers.run(QUIET + 50);
  skipLayer(app).click();
  fillSet(app, 1, 0, '50', '10');
  app.timers.run(QUIET + 50);
  playToEnd(app);
  buttonIn(finaleEl(app), 'Voltar à ficha').click();
  assert.equal(finaleEl(app), null);
  assert.equal(app.review.hidden, true);
  assert.deepEqual(cardEls(app).map((el) => el.querySelector('.card-summary').textContent), ['60×8', '50×10']);
  assert.equal(app.tg.MainButton.params.text, 'Revisar treino (2)');

  // Undo the last set and redo it: the finale comes back, and Escape closes it.
  openCard(app, 1);
  fillSet(app, 1, 0, '50', '');
  fillSet(app, 1, 0, '50', '10');
  app.timers.run(QUIET + 50);
  playToEnd(app);
  assert.ok(finaleEl(app));
  app.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: app.doc.body });
  assert.equal(finaleEl(app), null);
});

test('route helpers: the spline passes through its waypoints and the body ends exactly on the perch', () => {
  const at = S.makeSpline([
    { t: 0, x: 0, y: 0, s: 40, v: { x: 0, y: 0, s: 0 } },
    { t: 500, x: 100, y: 20, s: 32 },
    { t: 1000, x: 300, y: 200, s: 32, v: { x: 0, y: 0, s: 0 } },
  ]);
  assert.deepEqual(at(500), { x: 100, y: 20, s: 32 });
  assert.deepEqual(at(2000), { x: 300, y: 200, s: 32 });
  const m = S.buildMotion({
    wps: [{ t: 0, x: 10, y: 10, s: 40, v: { x: 0, y: 0, s: 0 } }, { t: 600, x: 352, y: 120, s: 32, v: { x: 0, y: 0, s: 0 } }],
    gaits: [{ t0: 100, t1: 600, n: 3, h: 10 }],
    end: 600,
  });
  assert.equal(m.wrapF.at(-1).transform, 'translate3d(330.00px,98.00px,0) scale(0.7273)');
  assert.equal(m.squashF.at(-1).transform, 'rotate(0.00deg) scale(1.000,1.000)', 'lands without lean or squash');
  assert.equal(m.gazeF.at(-1).transform, 'translate(0.00px,0.00px)');
  assert.equal(S.gaitAt([{ t0: 0, t1: 300, n: 3, h: 10 }], 0).off === 0, true);
  assert.ok(S.gaitAt([{ t0: 0, t1: 300, n: 3, h: 10 }], 50).off < -9, 'mid-hop is off the ground');
});

test('outside a browser ShapeStroll is a harmless no-op', () => {
  assert.equal(S.exercise({}), false);
  assert.equal(S.finale(null), false);
  assert.equal(S.active(), false);
  assert.equal(S.finaleOpen(), false);
  S.settle('skip');
  S.closeFinale('x');
  S.stopAmbient();
});

test('every motion token the stroll reads is defined in styles.css :root', () => {
  const css = read('styles.css');
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css)[1];
  const used = new Set([...read('src/stroll.js').matchAll(/ms\('(--[a-z-]+)'/g)].map((m) => m[1]));
  ['--ease-out', '--ease-in', '--ease-spring', '--ease-drawer', '--dur-base', '--dur-quick', '--dur-exit', '--dur-pop', '--dur-shake'].forEach((t) => used.add(t));
  assert.ok(used.size > 20);
  for (const name of used) assert.match(root, new RegExp(name + ':\\s*[^;]+;'), `${name} missing from :root`);
});

test('index.html loads stroll.js after motion.js and before app.js; Pages deploys it', () => {
  const html = read('index.html');
  const at = (src) => html.indexOf(`<script src="${src}"></script>`);
  assert.ok(at('src/motion.js') > 0);
  assert.ok(at('src/stroll.js') > at('src/motion.js'));
  assert.ok(at('src/app.js') > at('src/stroll.js'));
  const pages = fs.readFileSync(path.join(ROOT, '..', '..', '.github', 'workflows', 'pages.yml'), 'utf8');
  assert.match(pages, /apps\/miniapp\/src\/stroll\.js/);
  assert.doesNotMatch(pages, /exercise-transition-proto/, 'the prototype stays in dev/, never deployed');
});

test('a commit that throws after the body was borrowed gives it back and leaves nothing behind', async () => {
  const app = await boot({ loadStroll: true, loadAvatar: true, globals: RAF });
  landIntro(app);
  giveHostSize(app);
  const A = app.ctx.ShapeAvatar, St = app.ctx.ShapeStroll;
  const host = app.doc.getElementById('shape');
  let borrowed = 0, released = 0;
  const avatar = Object.assign({}, A, {
    borrowBody: () => { const b = A.borrowBody(); if (b) borrowed++; return b; },
    releaseBody: (...a) => { released++; return A.releaseBody(...a); },
  });
  const clean = () => {
    assert.equal(St.active(), false);
    assert.equal(ghosts(app), null, 'no ghost layer leaks');
    assert.equal(skipLayer(app), null, 'no skip layer leaks');
    assert.equal(host.getAttribute('data-handoff'), null, 'the header orb is no longer handed off');
  };

  // Throws inside commit(), right after borrowBody().
  const [c0, c1] = cardEls(app);
  assert.equal(St.exercise({ avatar, oldCard: c0, nextHead: c1, commit() { throw new Error('boom'); } }), false);
  assert.equal(borrowed, 1);
  assert.equal(released, 1, 'the borrowed body went back to the avatar');
  clean();

  // Throws later, once the ghost layer exists.
  const old = app.doc.createElement('article'), head = app.doc.createElement('article');
  view(app).appendChild(old);
  view(app).appendChild(head);
  const chip = app.doc.createElement('article');
  const card = { getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }), querySelector() { throw new Error('late'); } };
  assert.equal(St.exercise({ avatar, oldCard: old, nextHead: head, commit: () => ({ chip, card }) }), false);
  assert.equal(borrowed, 2);
  assert.equal(released, 2);
  clean();

  // The orb still works: it can be lent and given back again, and it perches as usual.
  assert.ok(A.borrowBody());
  A.releaseBody(null, null);
  const target = cardEls(app)[0];
  target._rect = { top: 300, left: 16, width: 358, height: 64, right: 374, bottom: 364 };
  assert.equal(A.perch(target, { mode: 'card' }), true);
});

test('a finale that fails while being built leaves no overlay and no inert page behind', async () => {
  const app = await boot({ loadStroll: true });
  const St = app.ctx.ShapeStroll;
  const ok = St.finale({ title: 'Treino feito', stats: [{ get value() { throw new Error('boom'); }, label: 'x' }] });
  assert.equal(ok, false);
  assert.equal(finaleEl(app), null);
  assert.equal(St.finaleOpen(), false);
  assert.deepEqual(app.doc.body.children.filter((el) => el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true'), []);
});

/** Short workout with the flying body: the finale intro plays (so it has a skip layer). */
async function finaleWithIntro(globals) {
  const app = await boot({ loadStroll: true, loadAvatar: true, catalog: shortCatalog(), globals: Object.assign({}, RAF, globals) });
  landIntro(app);
  giveHostSize(app);
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  app.timers.run(QUIET + 50);
  skipLayer(app).click();
  fillSet(app, 1, 0, '50', '10');
  app.timers.run(QUIET + 50);
  return app;
}
const escape = (app) => app.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: app.doc.body, preventDefault() {} });

test('Escape during the finale intro only skips it; a second Escape closes the finale', async () => {
  const app = await finaleWithIntro();
  const St = app.ctx.ShapeStroll;
  assert.ok(finaleEl(app));
  assert.ok(St.active(), 'the intro is playing');
  assert.ok(skipLayer(app));
  escape(app);
  assert.equal(St.active(), false, 'the intro jumped to its end state');
  assert.equal(skipLayer(app), null);
  assert.ok(finaleEl(app), 'the same Escape did not also close the finale');
  assert.equal(St.finaleOpen(), true);
  escape(app);
  assert.equal(finaleEl(app), null);
  assert.equal(St.finaleOpen(), false);
  assert.equal(app.doc.getElementById('shape').getAttribute('data-handoff'), null, 'Ember given back on close');
});

test('finale: the body follows its slot on resize/scroll (during the intro, after it, on close) and cleans up', async () => {
  const listeners = [];
  const observers = [];
  const app = await finaleWithIntro({
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    ResizeObserver: class {
      constructor(fn) { this.fn = fn; this.live = true; }
      observe(el) { if (/stroll-finale/.test(el.className) && !observers.includes(this)) observers.push(this); }
      disconnect() { this.live = false; }
    },
  });
  const St = app.ctx.ShapeStroll;
  const fire = (type) => listeners.filter((l) => l.type === type).forEach((l) => l.fn({ type }));
  const count = (type) => listeners.filter((l) => l.type === type).length;
  const hero = finaleEl(app).querySelector('.stroll-finale-hero');
  const moveHero = (left, top) => { hero._rect = { left, top, width: 96, height: 96, right: left + 96, bottom: top + 96 }; };
  const bodies = app.doc.body.querySelectorAll('.orb-glider');
  assert.equal(bodies.length, 1);
  const body = bodies[0];
  // layout box 44px: translate3d = slot centre - 22
  const at = (x, y) => new RegExp(`^translate3d\\(${x - 22}(\\.0+)?px, ?${y - 22}(\\.0+)?px`);

  moveHero(100, 200); // the slot was at 0,0 when the finale opened
  fire('resize');
  assert.ok(St.active(), 'a resize (keyboard closing) does not cut the celebration short');
  assert.equal(body.style.translate, '148.0px 248.0px', 'the flight is shifted by what the slot moved');

  moveHero(120, 150);
  skipLayer(app).click();
  assert.match(body.style.transform, at(168, 198), 'skipping lands on the current slot');
  assert.equal(body.style.translate, '');

  moveHero(300, 60);
  fire('resize');
  assert.match(body.style.transform, at(348, 108), 'rotation');
  moveHero(300, 20);
  fire('scroll');
  assert.match(body.style.transform, at(348, 68), 'scroll');
  moveHero(300, 40);
  observers.filter((o) => o.live).forEach((o) => o.fn());
  assert.match(body.style.transform, at(348, 88), 'content reflow');
  assert.equal(app.doc.body.querySelectorAll('.orb-glider').length, 1, 'still one Ember');

  let released = null;
  const release = app.ctx.ShapeAvatar.releaseBody;
  app.ctx.ShapeAvatar.releaseBody = (target, from) => { released = from; return release(target, from); };
  const resizes = count('resize');
  moveHero(10, 20);
  escape(app);
  assert.equal(finaleEl(app), null);
  assert.deepEqual({ ...released }, { x: 58, y: 68, size: 96 }, 'flies home from where the slot is now');
  assert.equal(count('resize'), resizes - 1, 'the finale resize listener is gone');
  assert.equal(observers.length, 1);
  assert.equal(observers[0].live, false, 'observer disconnected');
});

test('the page behind the finale is inert, and Telegram MainButton closes the finale into the review', async () => {
  const app = await boot({ loadStroll: true, catalog: shortCatalog() });
  openCard(app, 0);
  fillSet(app, 0, 0, '60', '8');
  app.timers.run(QUIET + 50);
  skipLayer(app).click();
  fillSet(app, 1, 0, '50', '10');
  app.timers.run(QUIET + 50);
  playToEnd(app);
  const fin = finaleEl(app);
  assert.ok(fin);
  assert.equal(fin.hasAttribute('inert'), false, 'the dialog itself stays interactive');
  assert.equal(view(app).getAttribute('inert'), '', 'Tab cannot reach the form behind aria-modal');
  assert.equal(view(app).getAttribute('aria-hidden'), 'true');
  assert.equal(app.doc.getElementById('dock').getAttribute('inert'), '');

  app.press(); // Telegram's native MainButton ("Revisar treino") stays tappable outside the page
  assert.equal(finaleEl(app), null, 'the MainButton closes the finale');
  assert.equal(view(app).hasAttribute('inert'), false, 'the form is interactive again');
  assert.equal(view(app).getAttribute('aria-hidden'), null);
  app.timers.run(400);
  assert.equal(app.review.hidden, false, 'and opens the review');
  app.press();
  assert.equal(app.tg.sent.length, 1);
});
