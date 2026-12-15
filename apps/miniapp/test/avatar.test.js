'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('../src/avatar.js');
const { FakeDocument, FakeElement, fakeTimers } = require('./app_harness');

const AVATAR_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'avatar.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function avatarEnv(opts = {}) {
  const doc = new FakeDocument();
  const timers = fakeTimers();
  let reduced = !!opts.reduced;
  const mediaListeners = [];
  const mq = {
    get matches() { return reduced; },
    addEventListener(type, fn) { if (type === 'change') mediaListeners.push(fn); },
    removeEventListener(type, fn) {
      const index = mediaListeners.indexOf(fn);
      if (type === 'change' && index >= 0) mediaListeners.splice(index, 1);
    },
  };
  let nextRaf = 1;
  const rafs = new Map();
  const ctx = {
    document: doc,
    Element: FakeElement,
    Date: { now: () => timers.now() },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    requestAnimationFrame(fn) { const id = nextRaf++; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    innerHeight: 800,
    matchMedia(query) {
      if (query.includes('prefers-reduced-motion')) return mq;
      return { matches: false, addEventListener() {} };
    },
    console,
  };
  doc.defaultView = ctx;
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(AVATAR_SRC, ctx, { filename: 'avatar.js' });

  const coach = doc.createElement('header');
  coach.className = 'coach';
  coach._rect = { left: 0, top: 0, right: 360, bottom: 72, width: 360, height: 72 };
  doc.body.appendChild(coach);

  const shape = doc.createElement('button');
  shape.className = 'shape';
  shape.id = 'shape';
  shape.setAttribute('type', 'button');
  shape.setAttribute('aria-label', opts.ariaLabel || 'Pulso: toque para uma dica');
  shape.setAttribute('aria-describedby', 'say');
  shape._rect = { left: 16, top: 20, right: 60, bottom: 64, width: 44, height: 44 };
  coach.appendChild(shape);

  const bubble = doc.createElement('div');
  bubble.className = 'bubble';
  coach.appendChild(bubble);

  const nameEl = doc.createElement('span');
  nameEl.className = 'bubble-name';
  nameEl.textContent = opts.initialName || 'Pulso';
  bubble.appendChild(nameEl);

  const sayEl = doc.createElement('p');
  sayEl.className = 'bubble-text';
  sayEl.id = 'say';
  sayEl.textContent = 'Abrindo sua ficha';
  bubble.appendChild(sayEl);

  return {
    doc,
    timers,
    rafs,
    coach,
    shape,
    bubble,
    nameEl,
    sayEl,
    Avatar: ctx.ShapeAvatar,
    mediaListeners,
    stepRaf(n = 1) {
      for (let i = 0; i < n; i++) {
        const batch = [...rafs.entries()];
        rafs.clear();
        for (const [, fn] of batch) fn();
      }
    },
    setReduced(next) {
      reduced = !!next;
      mediaListeners.slice().forEach((fn) => fn({ matches: reduced }));
    },
  };
}

function focusEnv(opts) {
  const env = avatarEnv(opts);
  const { doc, rafs } = env;
  const win = doc.defaultView;
  const canvas = doc.createElement('canvas');
  canvas.clientWidth = 48;
  win.devicePixelRatio = 4;
  const tiles = [], frames = [], observers = new Map();
  const create = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const el = create(tag);
    if (tag === 'canvas') el.getContext = () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w*h*4) }),
      putImageData: pixels => tiles.push(pixels.data),
    });
    return el;
  };
  canvas.getContext = () => ({
    setTransform() {}, clearRect() {}, save() {}, restore() {}, translate() {}, scale() {},
    createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}, drawImage() {},
    rotate() { frames.push([]); }, beginPath() {}, closePath() {}, fill() {}, stroke() {},
    moveTo(x, y) { frames.at(-1).push(x, y); }, lineTo(x, y) { frames.at(-1).push(x, y); },
  });
  for (const name of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
    win[name] = class {
      constructor(fn) { this.fn = fn; }
      observe() { observers.set(name, this.fn); }
      disconnect() { observers.delete(name); }
    };
  }
  function step(now) {
    assert.equal(rafs.size, 1);
    const [id, fn] = rafs.entries().next().value;
    rafs.delete(id);
    fn(now);
  }
  // The harness has no dataset; mirror the one attribute the renderer reads.
  function ownerOf(el) {
    Object.defineProperty(el, 'dataset', { value: { get vacant() { return el.getAttribute('data-vacant') ?? undefined; } } });
    return el;
  }
  ownerOf(env.shape);
  return { ...env, canvas, frames, tiles, observers, step, ownerOf };
}

test('focus renderer is lazy and declines unavailable canvas without starting work', () => {
  const { Avatar, canvas, tiles, rafs, observers } = focusEnv();
  for (const getContext of [undefined, () => null, () => { throw Error('disabled'); }]) {
    canvas.getContext = getContext;
    assert.equal(Avatar.mountFocus(canvas), null);
  }
  assert.equal(Avatar.mountFocus(null), null);
  assert.equal(tiles.length + rafs.size + observers.size, 0);
});

test('focus falls back to a gradient if the auxiliary canvas is blocked', () => {
  const { Avatar, doc, canvas } = focusEnv({ reduced: true });
  doc.createElement = () => ({ getContext() { throw Error('blocked'); } });
  let circles = 0;
  const context = canvas.getContext();
  context.arc = () => { circles++; };
  canvas.getContext = () => context;
  const orb = Avatar.mountFocus(canvas);
  assert.equal(circles, 1);
  orb.destroy();
});

test('a canvas with no layout does not request frames, even after a visible mount', () => {
  for (const reduced of [false, true]) {
    const { Avatar, canvas, frames, tiles, observers, rafs } = focusEnv({ reduced });
    canvas.clientWidth = 0;
    const orb = Avatar.mountFocus(canvas);
    orb.mood('thinking');
    orb.look(1, 0);
    assert.deepEqual([frames.length, tiles.length, rafs.size], [0, 0, 0]);

    const resize = observers.get('ResizeObserver');
    canvas.clientWidth = 48;
    resize();
    assert.deepEqual([frames.length, tiles.length, rafs.size], [1, 1, reduced ? 0 : 1]);
    canvas.clientWidth = 0;
    resize();
    orb.mood('rest');
    observers.get('MutationObserver')();
    assert.deepEqual([frames.length, tiles.length, rafs.size], [1, 1, 0]);
    canvas.clientWidth = 48;
    resize();
    assert.deepEqual([frames.length, tiles.length, rafs.size], [2, 1, reduced ? 0 : 1]);
    orb.destroy();
    assert.equal(rafs.size, 0);
  }
});

test('focus caches lighting, caps DPR and cadence, pauses offscreen and destroys cleanly', () => {
  const { Avatar, doc, canvas, tiles, frames, rafs, observers, step, timers, mediaListeners } = focusEnv();
  const orb = Avatar.mountFocus(canvas);
  assert.equal(canvas.width, 96);
  assert.ok(tiles[0].some(value => value > 0));
  step(0);
  step(16);
  assert.equal(frames.length, 2);
  step(33);
  assert.equal(frames.length, 3);
  assert.equal(tiles.length, 1);
  doc.hidden = true;
  doc.dispatchEvent({ type: 'visibilitychange' });
  canvas.clientWidth = 56;
  observers.get('ResizeObserver')();
  orb.mood('rest');
  assert.equal(rafs.size, 0);
  assert.equal(tiles.length, 1);
  doc.hidden = false;
  doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(canvas.width, 112);
  step(1000);
  const viewport = observers.get('IntersectionObserver');
  viewport([{ isIntersecting: false }]);
  assert.equal(rafs.size, 0);
  viewport([{ isIntersecting: true }]);
  step(1100);
  canvas.dispatchEvent({ type: 'click' });
  orb.destroy();
  orb.destroy();
  orb.look(1, 1);
  orb.mood('happy');
  timers.run(800);
  assert.equal(rafs.size + observers.size + mediaListeners.length, 0);
  assert.equal(canvas.listeners.click.length + doc.listeners.visibilitychange.length, 0);
});

for (const reason of ['vacant', 'training']) {
  for (const reduced of [false, true]) {
    test(`focus does no canvas work while covered (${reason}, reduced motion ${reduced})`, () => {
      const { Avatar, doc, canvas, shape, tiles, frames, rafs, observers, step } = focusEnv({ reduced });
      const app = doc.createElement('main');
      app.id = 'app';
      doc.body.appendChild(app);
      const set = {
        vacant: on => { if (on) shape.setAttribute('data-vacant', 'true'); else shape.removeAttribute('data-vacant'); },
        training: on => { if (on) app.setAttribute('data-training-focus', ''); else app.removeAttribute('data-training-focus'); },
      };
      const notify = () => observers.get('MutationObserver')();
      const other = reason === 'vacant' ? 'training' : 'vacant';
      const orb = Avatar.mountFocus(canvas, shape);
      assert.equal(frames.length, 1);
      orb.mood('focus');
      assert.equal(rafs.size, 1);

      // The queued frame runs before the observer reports the cover.
      set[reason](true);
      step(100);
      assert.equal(frames.length, 1, 'queued frame');
      assert.equal(rafs.size, 0, 'queued loop');
      notify();
      canvas.clientWidth = 40;
      observers.get('ResizeObserver')();
      orb.mood('rest');
      orb.look(1, 0);
      canvas.dispatchEvent({ type: 'click' });
      orb.mood('thinking');
      assert.deepEqual([frames.length, tiles.length, rafs.size, canvas.width], [1, 1, 0, 96]);

      // Handing over to the other cover must not wake it.
      set[other](true);
      notify();
      set[reason](false);
      notify();
      assert.deepEqual([frames.length, tiles.length, rafs.size], [1, 1, 0]);

      set[other](false);
      notify();
      notify();
      assert.deepEqual([canvas.width, tiles.length, rafs.size], [80, 2, 1]);
      let now = 200;
      step(now);
      if (!reduced) for (let i = 0; i < 60; i++) step(now += 33);
      assert.equal(rafs.size, reduced ? 0 : 1);
      const fresh = focusEnv({ reduced: true });
      fresh.canvas.clientWidth = 40;
      const expected = fresh.Avatar.mountFocus(fresh.canvas);
      expected.look(1, 0);
      expected.mood('thinking');
      fresh.step(0);
      // Gaze drifts with motion on, so compare loosely there.
      const want = fresh.frames.at(-1), got = frames.at(-1);
      got.forEach((value, i) => assert.ok(Math.abs(value - want[i]) < (reduced ? 1e-9 : .12), `point ${i}`));

      set[reason](true);
      notify();
      const before = frames.length;
      orb.destroy();
      set[reason](false);
      canvas.clientWidth = 48;
      shape.dispatchEvent({ type: 'click' });
      orb.mood('happy');
      assert.deepEqual([frames.length, tiles.length, rafs.size, observers.size], [before, 2, 0, 0]);
    });
  }

  test(`focus mounted while covered (${reason}) first paints when uncovered`, () => {
    const { Avatar, doc, canvas, shape, tiles, frames, rafs, observers } = focusEnv({ reduced: true });
    const app = doc.createElement('main');
    app.id = 'app';
    doc.body.appendChild(app);
    const [el, name] = reason === 'vacant' ? [shape, 'data-vacant'] : [app, 'data-training-focus'];
    el.setAttribute(name, 'true');
    const orb = Avatar.mountFocus(canvas, shape);
    assert.deepEqual([frames.length, tiles.length, rafs.size], [0, 0, 0]);
    el.removeAttribute(name);
    const uncover = observers.get('MutationObserver');
    uncover();
    assert.deepEqual([frames.length, tiles.length, rafs.size], [1, 1, 1]);
    orb.destroy();
    uncover();
    assert.deepEqual([frames.length, tiles.length, rafs.size], [1, 1, 0]);
  });
}

test('focus inside the training dialog, or without an owner, keeps drawing during training', () => {
  for (const inDialog of [true, false]) {
    const { Avatar, doc, canvas, tiles, frames, rafs, observers, step, ownerOf } = focusEnv();
    const app = doc.createElement('main');
    app.id = 'app';
    app.setAttribute('data-training-focus', '');
    doc.body.appendChild(app);
    const dialog = doc.createElement('section');
    dialog.className = 'training-focus';
    const owner = ownerOf(doc.createElement('span'));
    dialog.appendChild(owner);
    doc.body.appendChild(dialog);
    const orb = Avatar.mountFocus(canvas, inDialog ? owner : undefined);
    step(0);
    canvas.clientWidth = 40;
    observers.get('ResizeObserver')();
    orb.mood('happy');
    step(33);
    assert.deepEqual([frames.length, tiles.length, rafs.size, canvas.width], [4, 2, 1, 80]);
    orb.destroy();
  }
});

test('focus paints static expressions and bounded gaze with either motion preference', () => {
  const { Avatar, canvas, doc, frames, observers, step, rafs, setReduced } = focusEnv({ reduced: true });
  const orb = Avatar.mountFocus(canvas);
  assert.equal(rafs.size, 0);
  const poses = new Set();
  for (const mood of ['idle', 'focus', 'rest', 'happy', 'thinking']) {
    orb.mood(mood);
    step(0);
    poses.add(frames.at(-1).join());
    assert.equal(rafs.size, 0);
  }
  assert.equal(poses.size, 5);
  orb.mood('unknown');
  assert.equal(rafs.size, 0);
  orb.look(1, 0);
  step(0);
  orb.look(10, NaN);
  step(0);
  assert.deepEqual(frames.at(-1), frames.at(-2));
  assert.notDeepEqual(frames.at(-1), frames.at(-3));
  setReduced(false);
  step(100);
  assert.equal(rafs.size, 1);
  doc.documentElement.setAttribute('data-motion', 'off');
  observers.get('MutationObserver')();
  step(116);
  assert.equal(rafs.size, 0);
  doc.documentElement.removeAttribute('data-motion');
  observers.get('MutationObserver')();
  step(200);
  assert.equal(rafs.size, 1);
  orb.destroy();
});

test('focus nods once on request, then rests; ticks, mood changes and reduced motion never replay it', () => {
  // Mean eye height of each frame, against an engine that only rests.
  const run = (after, opts) => {
    const env = focusEnv(opts);
    const orb = env.Avatar.mountFocus(env.canvas);
    let now = 0;
    const heights = [];
    const advance = (count) => {
      for (let i = 0; i < count; i++) {
        env.step(now += 33);
        const ys = env.frames.at(-1).filter((_, j) => j % 2);
        heights.push(ys.reduce((a, b) => a + b, 0) / ys.length);
      }
    };
    advance(10);
    orb.mood('rest');
    after(orb, advance, env);
    advance(60);
    return { orb, heights, env, advance };
  };
  // Resting alone stays near .23; a full nod dips past .26 and comes back.
  const peaks = (ys) => ys.filter((y, i) => y > .26 && !(ys[i-1] > .26)).length;
  const rest = run(() => {});
  const nod = run((orb) => orb.nod());
  const ticked = run((orb, advance) => { orb.nod(); for (let i = 0; i < 8; i++) { advance(1); orb.mood('rest'); } });
  assert.equal(peaks(rest.heights), 0);
  assert.equal(peaks(nod.heights), 1);
  assert.deepEqual(ticked.heights.slice(0, 60), nod.heights.slice(0, 60), 'rest ticks neither cut nor repeat it');
  assert.ok(Math.abs(nod.heights.at(-1) - rest.heights.at(-1)) < .03, 'settles into rest');
  assert.equal(nod.env.timers.size ?? nod.env.timers.length, rest.env.timers.size ?? rest.env.timers.length, 'no extra timer');

  // Cut on the way down, before the dip completes: it must never get there.
  for (const mood of ['idle', 'focus', 'happy']) {
    const cut = run((orb, advance) => { orb.nod(); advance(3); orb.mood(mood); orb.mood('rest'); });
    assert.equal(peaks(cut.heights), 0, mood);
  }
  const hidden = run((orb, advance, env) => {
    orb.nod();
    advance(3);
    env.observers.get('IntersectionObserver')([{ isIntersecting: false }]);
    env.observers.get('IntersectionObserver')([{ isIntersecting: true }]);
  });
  assert.equal(peaks(hidden.heights), 0, 'coming back does not resume it');
  nod.orb.destroy();
  nod.orb.nod();
  assert.equal(nod.env.rafs.size, 0);

  const still = focusEnv({ reduced: true });
  const orb = still.Avatar.mountFocus(still.canvas);
  orb.mood('rest');
  still.step(0);
  orb.nod();
  assert.equal(still.rafs.size, 0);
  still.setReduced(false);
  still.step(33);
  assert.deepEqual(still.frames.at(-1).map((v) => v.toFixed(2)), still.frames.at(-2).map((v) => v.toFixed(2)));
  orb.destroy();
});

test('focus expressions stay inside their final shapes through rapid mood changes', () => {
  // Right eye: 65 contour points. Bend is corner height against the middle of the eye.
  const measure = (frame) => {
    const eye = frame.slice(130);
    return {
      width: eye[0] - eye[64],
      bend: (eye[1] + eye[65] - eye[33] - eye[97]) / 2,
      slant: eye[1] - eye[65],
    };
  };
  const still = focusEnv({ reduced: true });
  const fixed = still.Avatar.mountFocus(still.canvas);
  const final = {};
  for (const mood of ['idle', 'focus', 'rest', 'happy']) {
    fixed.mood(mood);
    still.step(0);
    final[mood] = measure(still.frames.at(-1));
  }
  fixed.destroy();
  const keys = ['width', 'bend', 'slant'];
  // Pitch keeps its own spring, so allow under 1% of the range for its projection.
  const limits = keys.map((key) => {
    const values = Object.values(final).map((shape) => shape[key]);
    const min = Math.min(...values), max = Math.max(...values), slack = (max - min) * 0.01;
    return { key, min: min - slack, max: max + slack, range: max - min };
  });
  for (const sequence of [['focus', 'idle'], ['rest', 'happy'], ['happy', 'focus', 'rest', 'idle']]) {
    for (const hold of [2, 4, 7, 15]) {
      const { Avatar, canvas, frames, step } = focusEnv();
      const orb = Avatar.mountFocus(canvas);
      let now = 0, previous = measure(frames.at(-1));
      const advance = (count, mood) => {
        orb.mood(mood);
        for (let i = 0; i < count; i++) {
          step(now += 33);
          const shape = measure(frames.at(-1));
          for (const { key, min, max, range } of limits) {
            const where = `${key} in ${sequence} every ${hold} frames: ${shape[key]}`;
            assert.ok(shape[key] >= min && shape[key] <= max, where);
            assert.ok(Math.abs(shape[key] - previous[key]) < range * 0.6, `jump: ${where}`);
          }
          previous = shape;
        }
      };
      for (let i = 0; i < 6; i++) advance(hold, sequence[i % sequence.length]);
      const last = sequence.at(-1);
      advance(30, last);
      for (const { key, range } of limits) {
        assert.ok(Math.abs(previous[key] - final[last][key]) < range * 0.01, `${key} settles on ${last}`);
      }
      orb.destroy();
    }
  }
});

test('the public API keeps all ShapeAvatar members and exposes Shaping identity, forms and rich states', () => {
  assert.equal(A.NAME, 'Shaping');
  assert.deepEqual(A.MOODS, ['idle', 'focused', 'happy', 'alert', 'thinking']);
  assert.deepEqual(A.STATES, ['idle', 'focused', 'happy', 'alert', 'thinking', 'listening', 'understood', 'oops', 'record', 'dozing']);
  assert.deepEqual(A.FORMS, ['base', 'treino', 'refeicao', 'agua', 'revisao', 'descanso']);
  assert.equal(A.FORM_MS, 340);
  assert.equal(A.OUT_MS, 140);
  assert.equal(A.IN_DELAY, 90);
  assert.equal(A.TICKS, 12);
  for (const k of [
    'mount', 'setMood', 'mood', 'setForm', 'form', 'setLevel', 'say', 'create',
    'setProgress', 'progress', 'pulse', 'perch', 'intro', 'glance', 'setDozing', 'dozing',
    'clampProgress', 'litTicks', 'flip', 'formFor', 'morphPlan', 'svg', 'iconSvg', 'monoSvg',
  ]) {
    assert.equal(typeof A[k], 'function', k);
  }
});

test('index.html renders Shaping in the header bubble name and #shape accessible label', () => {
  assert.match(INDEX_HTML, /<button[^>]*id="shape"[^>]*aria-label="Shaping: toque para uma dica"/);
  assert.match(INDEX_HTML, /<span class="bubble-name">Shaping<\/span>/);
  assert.doesNotMatch(INDEX_HTML, /Pulso/);
});

test('clampProgress keeps 0..1 and reads junk as 0', () => {
  assert.equal(A.clampProgress(0.5), 0.5);
  assert.equal(A.clampProgress(0), 0);
  assert.equal(A.clampProgress(1), 1);
  assert.equal(A.clampProgress(-0.2), 0);
  assert.equal(A.clampProgress(7), 1);
  assert.equal(A.clampProgress('0.25'), 0.25);
  for (const junk of [NaN, Infinity, -Infinity, null, undefined, '', '  ', 'abc', true, {}, []]) {
    assert.equal(A.clampProgress(junk), 0, String(junk));
  }
});

test('litTicks: none at 0, one as soon as there is progress, all only at 1', () => {
  assert.equal(A.litTicks(0), 0);
  assert.equal(A.litTicks(0.001), 1);
  assert.equal(A.litTicks(0.5), 6);
  assert.equal(A.litTicks(1 / 3), 4);
  assert.equal(A.litTicks(0.999), 11);
  assert.equal(A.litTicks(1), 12);
  assert.equal(A.litTicks(3), 12);
  assert.equal(A.litTicks(0.5, 4), 2);
  assert.equal(A.litTicks('junk'), 0);
});

test('flip maps one rect onto another, centre to centre', () => {
  const big = { left: 139, top: 300, width: 112, height: 112 };
  const slot = { left: 16, top: 20, width: 40, height: 40 };
  const m = A.flip(big, slot);
  assert.equal(m.x, 36 - 195);
  assert.equal(m.y, 40 - 356);
  assert.equal(m.s, 40 / 112);
  assert.deepEqual(A.flip(slot, slot), { x: 0, y: 0, s: 1 });
  assert.equal(A.flip({ left: 0, top: 0, width: 0, height: 0 }, slot).s, 1);
});

test('formFor enforces exact priority order: dozing > review/sent > resting > intro > view > base', () => {
  // 1. dozing wins over every screen, resting, intro and view
  assert.equal(A.formFor({ dozing: true, screen: 'review', resting: true, intro: true, view: 'workout' }), 'descanso');
  assert.equal(A.formFor({ dozing: true, screen: 'sent', view: 'food' }), 'descanso');
  assert.equal(A.formFor({ dozing: true, view: 'water' }), 'descanso');

  // 2. review / sent screen wins over resting, intro and view
  assert.equal(A.formFor({ dozing: false, screen: 'review', resting: true, intro: true, view: 'workout' }), 'revisao');
  assert.equal(A.formFor({ screen: 'review', view: 'food' }), 'revisao');
  assert.equal(A.formFor({ screen: 'sent', view: 'workout' }), 'revisao');

  // 3. resting wins over intro and view (when not review/sent)
  assert.equal(A.formFor({ view: 'workout', screen: 'form', resting: true }), 'descanso');
  assert.equal(A.formFor({ resting: true, intro: true, view: 'food' }), 'descanso');

  // 4. intro wins over view
  assert.equal(A.formFor({ intro: true, view: 'workout', screen: 'form' }), 'base');
  assert.equal(A.formFor({ intro: true, view: 'food' }), 'base');
  assert.equal(A.formFor({ intro: true, view: 'water' }), 'base');

  // 5. view maps workout -> treino, food -> refeicao, water -> agua
  assert.equal(A.formFor({ view: 'workout', screen: 'form' }), 'treino');
  assert.equal(A.formFor({ view: 'food', screen: 'form' }), 'refeicao');
  assert.equal(A.formFor({ view: 'water', screen: 'form' }), 'agua');

  // 6. fallback to base
  assert.equal(A.formFor(), 'base');
  assert.equal(A.formFor(null), 'base');
  assert.equal(A.formFor({ view: 'other' }), 'base');
});

test('morphPlan computes 340 ms squash on real transitions and 0 ms when unchanged or reduced', () => {
  assert.deepEqual(A.morphPlan('base', 'treino', false), { to: 'treino', ms: 340, squash: true });
  assert.deepEqual(A.morphPlan('treino', 'refeicao', false), { to: 'refeicao', ms: 340, squash: true });
  assert.deepEqual(A.morphPlan('treino', 'treino', false), { to: 'treino', ms: 0, squash: false });
  assert.deepEqual(A.morphPlan('base', 'treino', true), { to: 'treino', ms: 0, squash: false });
  assert.deepEqual(A.morphPlan('base', 'unknown', false), { to: 'base', ms: 0, squash: false });
  assert.deepEqual(A.morphPlan('treino', 'unknown', false), { to: 'base', ms: 340, squash: true });
});

test('intro, pulse, glance, setDozing and setProgress are safe before mount', () => {
  assert.equal(A.intro('x'), false);
  assert.equal(A.pulse('tick'), false);
  assert.equal(A.pulse('nope'), false);
  assert.equal(A.pulse('celebrate'), false);
  assert.doesNotThrow(() => A.glance(null));
  assert.doesNotThrow(() => A.setDozing(true));
  assert.equal(A.dozing(), false);
  assert.equal(A.mood(), null);
  assert.equal(A.form(), null);
  assert.equal(A.setProgress(2), 1);
  assert.equal(A.progress(), 1);
  assert.equal(A.setProgress(-1), 0);
  assert.equal(A.progress(), 0);
});

test('mount draws Shaping Ember Orb artwork, syncs Shaping name/label, injects style once, and wires .pl-bar + .pl-dots', () => {
  const env = avatarEnv({ ariaLabel: 'Pulso: toque para uma dica', initialName: 'Pulso' });
  const { Avatar, doc, coach, shape, nameEl, sayEl } = env;

  const mounted = Avatar.mount(shape, sayEl);
  assert.equal(mounted, shape);
  assert.equal(nameEl.textContent, 'Shaping');
  assert.equal(shape.getAttribute('aria-label'), 'Shaping: toque para uma dica');
  assert.equal(shape.hasAttribute('aria-hidden'), false, 'interactive header button must not become aria-hidden');
  assert.equal(shape.getAttribute('data-state'), 'idle');
  assert.equal(shape.getAttribute('data-form'), 'base');
  assert.ok(doc.getElementById('shape-avatar-style'));
  assert.ok(shape.querySelector('.dt-svg'));
  assert.ok(shape.querySelector('.orb-body'));
  assert.ok(shape.querySelector('.orb-ring-arc'));
  assert.equal(shape.querySelectorAll('.orb-tick').length, Avatar.TICKS);
  assert.ok(shape.querySelector('.orb-bloom'));
  assert.ok(shape.querySelector('.dt-gaze'));
  assert.ok(shape.querySelector('.dt-waves'));
  assert.ok(shape.querySelector('.dt-sparks'));
  assert.ok(shape.querySelector('.dt-zz'));
  assert.ok(shape.querySelector('.dt-oopsdrop'));
  assert.equal(shape.querySelectorAll('.dt-f').length, Avatar.STATES.length);
  assert.ok(coach.querySelector('.pl-bar'));
  assert.equal(coach.firstChild, coach.querySelector('.pl-bar'));
  assert.ok(sayEl.querySelector('.pl-dots'));

  // Re-mounting reuses style and .pl-bar cleanly without duplicating them
  Avatar.mount(shape, sayEl);
  assert.equal(doc.head.querySelectorAll('#shape-avatar-style').length, 1);
  assert.equal(coach.querySelectorAll('.pl-bar').length, 1);
});

test('setMood supports all MOODS and rich STATES, syncs .pl-bar, and create() supports all signatures', () => {
  const env = avatarEnv();
  const { Avatar, coach, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);
  const bar = coach.querySelector('.pl-bar');

  for (const s of Avatar.STATES) {
    Avatar.setMood(s);
    assert.equal(Avatar.mood(), s);
    assert.equal(shape.getAttribute('data-state'), s);
    assert.equal(bar.getAttribute('data-state'), s);
    assert.ok(shape.querySelector(`.f-${s}`), `SVG includes .f-${s}`);
  }

  Avatar.setMood('nonexistent');
  assert.equal(Avatar.mood(), 'dozing', 'unknown mood is ignored');

  // create() signatures: (mood), (mood, progress), (mood, form), (mood, progress, form), (mood, {progress, form})
  const c1 = Avatar.create('happy');
  assert.equal(c1.getAttribute('aria-hidden'), 'true');
  assert.equal(c1.getAttribute('data-state'), 'happy');
  assert.equal(c1.getAttribute('data-form'), 'base');
  assert.equal(c1.getAttribute('data-progress'), '1');

  const c2 = Avatar.create('happy', 'revisao');
  assert.equal(c2.getAttribute('data-state'), 'happy');
  assert.equal(c2.getAttribute('data-form'), 'revisao');
  assert.equal(c2.getAttribute('data-progress'), '1');

  const c3 = Avatar.create('focused', 0.4, 'treino');
  assert.equal(c3.getAttribute('data-state'), 'focused');
  assert.equal(c3.getAttribute('data-form'), 'treino');
  assert.equal(c3.getAttribute('data-progress'), '0.4');

  const c4 = Avatar.create('listening', { progress: 0.25, form: 'agua' });
  assert.equal(c4.getAttribute('data-state'), 'listening');
  assert.equal(c4.getAttribute('data-form'), 'agua');
  assert.equal(c4.getAttribute('data-progress'), '0.25');

  // Symmetrical default data-progress across create(mood), create(mood, form), and create(mood, { form })
  for (const fullMood of ['happy', 'understood', 'record']) {
    assert.equal(Avatar.create(fullMood).getAttribute('data-progress'), '1', `create(${fullMood})`);
    assert.equal(Avatar.create(fullMood, 'treino').getAttribute('data-progress'), '1', `create(${fullMood}, form)`);
    assert.equal(Avatar.create(fullMood, { form: 'revisao' }).getAttribute('data-progress'), '1', `create(${fullMood}, { form })`);
  }
  for (const zeroMood of ['idle', 'focused', 'alert', 'thinking', 'listening', 'oops', 'dozing']) {
    assert.equal(Avatar.create(zeroMood).getAttribute('data-progress'), '0', `create(${zeroMood})`);
    assert.equal(Avatar.create(zeroMood, 'treino').getAttribute('data-progress'), '0', `create(${zeroMood}, form)`);
    assert.equal(Avatar.create(zeroMood, { form: 'revisao' }).getAttribute('data-progress'), '0', `create(${zeroMood}, { form })`);
  }

  assert.match(Avatar.iconSvg('coral'), /<svg /);
  assert.match(Avatar.iconSvg('dark'), /<svg /);
  assert.match(Avatar.monoSvg(), /<mask id="dt-mono-/);
});

test('setForm morphs across all FORMS with 340 ms squash and switches instantly under reduced motion', () => {
  const env = avatarEnv();
  const { Avatar, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);
  const animEl = shape.querySelector('.dt-anim');

  for (const f of ['treino', 'refeicao', 'agua', 'revisao', 'descanso', 'base']) {
    const before = animEl._animations.length;
    const plan = Avatar.setForm(f);
    assert.equal(Avatar.form(), f);
    assert.equal(shape.getAttribute('data-form'), f);
    assert.equal(plan.to, f);
    assert.equal(plan.ms, 340);
    assert.equal(animEl._animations.length, before + 1);
    assert.equal(animEl._animations.at(-1).options.duration, 340);
  }

  // Calling setForm with the current form does not replay squash
  const sameCount = animEl._animations.length;
  const noopPlan = Avatar.setForm('base');
  assert.equal(noopPlan.ms, 0);
  assert.equal(animEl._animations.length, sameCount);

  // Under prefers-reduced-motion: reduce, form switches immediately with 0 animations
  env.setReduced(true);
  const redCount = animEl._animations.length;
  const redPlan = Avatar.setForm('treino');
  assert.equal(Avatar.form(), 'treino');
  assert.equal(redPlan.ms, 0);
  assert.equal(redPlan.squash, false);
  assert.equal(animEl._animations.length, redCount);

  // Standalone decorative avatar also supports setForm(el, form)
  const standalone = Avatar.create('idle');
  Avatar.setForm(standalone, 'refeicao');
  assert.equal(standalone.getAttribute('data-form'), 'refeicao');
});

test('setProgress, pulse (nod/tick/full/no/celebrate), say and setDozing work and respect reduced motion', () => {
  const env = avatarEnv();
  const { Avatar, timers, coach, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);
  const pose = shape.querySelector('.dt-pose');
  const barFill = coach.querySelector('.pl-bar').firstChild;

  // Progress increments trigger 'tick' then 'full' at 1
  assert.equal(Avatar.setProgress(0.25), 0.25);
  assert.equal(barFill.style.transform, 'scaleX(0.25)');
  assert.equal(pose._animations.length, 1);
  assert.equal(pose._animations.at(-1).options.duration, 260); // tick

  assert.equal(Avatar.setProgress(1), 1);
  assert.equal(barFill.style.transform, 'scaleX(1)');
  assert.equal(pose._animations.length, 2);
  assert.equal(pose._animations.at(-1).options.duration, 400); // full

  // Lowering progress does not pulse
  Avatar.setProgress(0.5);
  assert.equal(pose._animations.length, 2);

  // Pulse kinds preserve mood; celebrate sets data-reaction="celebrate" for 900 ms
  Avatar.setMood('happy');
  for (const kind of ['nod', 'tick', 'full', 'no']) {
    assert.equal(Avatar.pulse(kind), true, kind);
    assert.equal(Avatar.mood(), 'happy');
  }
  assert.equal(Avatar.pulse('celebrate'), true);
  assert.equal(shape.getAttribute('data-reaction'), 'celebrate');
  timers.run(899);
  assert.equal(shape.getAttribute('data-reaction'), 'celebrate');
  timers.run(1);
  assert.equal(shape.hasAttribute('data-reaction'), false);

  // Reduced motion and data-motion="off" suppress pulse Web Animations
  shape.setAttribute('data-motion', 'off');
  const countBeforeOff = pose._animations.length;
  assert.equal(Avatar.pulse('nod'), false);
  assert.equal(pose._animations.length, countBeforeOff);
  shape.removeAttribute('data-motion');

  // say() updates bubble text, preserves .pl-dots, and toggles .swap
  Avatar.say('Primeira fala');
  assert.equal(sayEl.textContent, 'Primeira fala');
  assert.ok(sayEl.querySelector('.pl-dots'));
  assert.equal(sayEl.classList.contains('swap'), true);

  // setDozing() toggles data-dozing without overwriting mood()
  Avatar.setDozing(true);
  assert.equal(Avatar.dozing(), true);
  assert.equal(shape.getAttribute('data-dozing'), 'true');
  assert.equal(Avatar.mood(), 'happy');
  Avatar.setDozing(false);
  assert.equal(Avatar.dozing(), false);
  assert.equal(shape.getAttribute('data-dozing'), 'false');
});

test('glance shifts .dt-gaze up to 3 SVG units toward field and stays still under reduced motion', () => {
  const env = avatarEnv();
  const { Avatar, doc, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);
  const gaze = shape.querySelector('.dt-gaze');

  const field = doc.createElement('input');
  field._rect = { left: 16, top: 220, right: 216, bottom: 260, width: 200, height: 40 };
  Avatar.glance(field);
  const m = /^translate\(([-\d.]+)px, ([-\d.]+)px\)$/.exec(gaze.style.transform);
  assert.ok(m, `unexpected transform: ${gaze.style.transform}`);
  const gx = Number(m[1]), gy = Number(m[2]);
  const dist = Math.hypot(gx, gy);
  assert.ok(dist > 2.9 && dist <= 3.05, `expected ~3px gaze shift, got ${dist}`);
  assert.ok(gy > 0, 'field below avatar shifts gaze downward');

  // Null returns eyes to centre
  Avatar.glance(null);
  assert.equal(gaze.style.transform, 'translate(0px, 0px)');

  // Under prefers-reduced-motion: reduce, glance never shifts eyes away from centre
  env.setReduced(true);
  Avatar.glance(field);
  assert.equal(gaze.style.transform, 'translate(0px, 0px)');
});

test('setLevel drives listening voice waves, respects reduced motion, and clears when leaving listening', () => {
  const env = avatarEnv();
  const { Avatar, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);
  Avatar.setMood('listening');

  const breath = shape.querySelector('.dt-breath');
  const w1 = shape.querySelector('.dt-w1');
  const w2 = shape.querySelector('.dt-w2');

  assert.equal(Avatar.setLevel(0.8), 0.8);
  assert.equal(shape.getAttribute('data-level'), '0.8');
  assert.match(breath.style.transform, /^scale\(/);
  assert.equal(w1.style.opacity, '1');
  assert.ok(Number(w2.style.opacity) > 0.7);

  // Under reduced motion, opacity responds without scale transforms
  env.setReduced(true);
  Avatar.setLevel(0.6);
  assert.equal(breath.style.transform, '');
  assert.equal(w1.style.transform, '');
  assert.equal(w2.style.transform, '');
  env.setReduced(false);

  // Switching away from listening clears data-level and inline styles automatically
  Avatar.setMood('understood');
  assert.equal(shape.hasAttribute('data-level'), false);
  assert.equal(w1.style.opacity, '');
  assert.equal(w2.style.opacity, '');
});

test('intro glides from centred overlay to header via FLIP and skips completely under reduced motion', () => {
  const env = avatarEnv();
  const { Avatar, doc, timers, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);

  assert.equal(Avatar.intro('Abrindo sua ficha'), true);
  assert.equal(shape.style.opacity, '0');
  const introLayer = doc.body.querySelector('.pl-intro');
  assert.ok(introLayer);
  const big = introLayer.querySelector('.shape');
  big._rect = { left: 139, top: 300, right: 251, bottom: 412, width: 112, height: 112 };
  assert.equal(big.getAttribute('data-state'), 'thinking');
  assert.equal(big.getAttribute('data-form'), 'base');

  Avatar.setForm('treino');
  Avatar.setMood('idle');
  Avatar.say('Upper A: registre série por série.');
  timers.run(750);
  assert.equal(big.getAttribute('data-form'), 'treino');
  assert.equal(big._animations.length, 1);
  big._animations[0].finish();
  assert.equal(doc.body.querySelector('.pl-intro'), null);
  assert.equal(shape.style.opacity, '');

  // Under reduced motion, intro() returns false and creates no overlay
  env.setReduced(true);
  assert.equal(Avatar.intro('Abrindo sua ficha'), false);
  assert.equal(doc.body.querySelector('.pl-intro'), null);
});

test('Muscle CSS animates only transform and opacity and disables all motion under prefers-reduced-motion: reduce', () => {
  const keyframes = [...A.CSS.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)];
  assert.ok(keyframes.length >= 12, 'expected Muscle keyframes in ShapeAvatar.CSS');
  for (const [block, body] of keyframes) {
    const props = [...body.matchAll(/([a-z-]+)\s*:/gi)].map((m) => m[1].toLowerCase());
    for (const prop of props) {
      assert.ok(prop === 'transform' || prop === 'opacity', `forbidden animated property "${prop}" in ${block}`);
    }
  }
  assert.match(A.CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?animation:\s*none\s*!important;[\s\S]*?transition:\s*none\s*!important;/);
  assert.match(A.CSS, /\.shape\[data-motion="off"\]/);
});

test('dev/muscle-motion-lab.html wires styles, ShapeAvatar + optional MuscleMotion, 4 FLIP slots, reactions, voice sim, and toggles with valid JS', () => {
  const labPath = path.join(__dirname, '..', 'dev', 'muscle-motion-lab.html');
  const html = fs.readFileSync(labPath, 'utf8');
  assert.match(html, /<link[^>]+href="\.\.\/styles\.css"/);
  assert.match(html, /<script\s+src="\.\.\/src\/avatar\.js"><\/script>/);
  assert.match(html, /<script\s+src="\.\.\/src\/muscle-motion\.js"><\/script>/);

  for (const slot of ['header', 'empty', 'review', 'voice']) {
    assert.match(html, new RegExp(`data-slot="${slot}"`), `missing stage slot ${slot}`);
  }
  for (const reaction of ['nod', 'tick', 'full', 'celebrate', 'pr', 'no']) {
    assert.match(html, new RegExp(`data-react="${reaction}"`), `missing reaction button ${reaction}`);
  }
  for (const id of ['voice-sine', 'voice-speech', 'voice-mic', 'voice-level', 'toggle-theme', 'toggle-reduced']) {
    assert.match(html, new RegExp(`id="${id}"`), `missing control #${id}`);
  }

  const inlineMatch = /<script>\s*([\s\S]*?)\s*<\/script>\s*<\/body>/i.exec(html);
  assert.ok(inlineMatch, 'expected inline lab controller script');
  assert.doesNotThrow(() => new vm.Script(inlineMatch[1], { filename: 'muscle-motion-lab.html' }));
});

test('integrated 12-tick progress ring syncs arc offset, tip rotation, and lit ticks with setProgress() and assets/shape.svg matches Shaping orb', () => {
  const env = avatarEnv();
  const { Avatar, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);

  const ring = shape.querySelector('.orb-ring');
  const arc = shape.querySelector('.orb-ring-arc');
  const tip = shape.querySelector('.orb-ring-tip-wrap');
  const litCount = () => shape.querySelectorAll('.orb-tick').filter((t) => t.getAttribute('data-lit') === 'true').length;

  assert.equal(ring.getAttribute('data-has-progress'), 'false');
  assert.equal(litCount(), 0);

  Avatar.setProgress(0.5);
  assert.equal(ring.getAttribute('data-has-progress'), 'true');
  assert.equal(litCount(), 6);
  assert.equal(tip.style.transform, 'rotate(180deg)');
  const halfOffset = Number(arc.getAttribute('stroke-dashoffset'));
  assert.ok(halfOffset > 140 && halfOffset < 146, `expected half circumference offset, got ${halfOffset}`);

  Avatar.setProgress(1);
  assert.equal(litCount(), 12);
  assert.equal(Number(arc.getAttribute('stroke-dashoffset')), 0);
  assert.equal(tip.style.transform, 'rotate(360deg)');

  const faviconSvg = fs.readFileSync(path.join(__dirname, '..', 'assets', 'shape.svg'), 'utf8');
  assert.match(faviconSvg, /<title>Shaping<\/title>/);
  assert.match(faviconSvg, /radialGradient id="s-base"/);
  assert.match(faviconSvg, /#fffdf9/);
});

test('perch() glides Shaping orb onto a visible card via spring rAF, mirrors state/progress, returns home, and disables under reduced motion', () => {
  const env = avatarEnv();
  const { Avatar, doc, shape, sayEl, rafs, stepRaf } = env;
  Avatar.mount(shape, sayEl);

  const card = doc.createElement('article');
  card.className = 'card';
  card._rect = { left: 16, top: 180, right: 344, bottom: 320, width: 328, height: 140 };
  doc.body.appendChild(card);

  assert.equal(Avatar.perch(card, { mode: 'card' }), true);
  assert.equal(shape.getAttribute('data-vacant'), 'true');
  const glider = doc.body.querySelector('.orb-glider');
  assert.ok(glider, 'expected floating .orb-glider in flight layer');
  assert.ok(rafs.size > 0, 'spring flight schedules rAF');

  Avatar.setMood('focused');
  Avatar.setProgress(0.75);
  assert.equal(glider.getAttribute('data-state'), 'focused');
  assert.equal(glider.getAttribute('data-progress'), '0.75');

  // Step spring frames until settled: glider stops scheduling rAF once landed
  stepRaf(80);
  assert.equal(rafs.size, 0, 'rAF loop stops cleanly once perched');
  assert.match(glider.style.transform, /^translate3d\(/);

  // Returning home glides back and tears down flight layer + vacant marker
  assert.equal(Avatar.perch(null), true);
  stepRaf(80);
  assert.equal(doc.body.querySelector('.orb-flight-layer'), null);
  assert.equal(shape.hasAttribute('data-vacant'), false);

  // Under prefers-reduced-motion: reduce, perch() is a safe no-op
  env.setReduced(true);
  assert.equal(Avatar.perch(card, { mode: 'card' }), false);
  assert.equal(doc.body.querySelector('.orb-flight-layer'), null);
  assert.equal(shape.hasAttribute('data-vacant'), false);
});

test('daily workout cards keep Shaping home without layout reads or flights, while the review stage still works', () => {
  const { Avatar, doc, shape, sayEl, rafs, stepRaf } = avatarEnv();
  Avatar.mount(shape, sayEl);
  const view = doc.createElement('main');
  view.id = 'view';
  view.setAttribute('data-daily-workout', '');
  doc.body.appendChild(view);
  const card = doc.createElement('article');
  view.appendChild(card);
  card.getBoundingClientRect = () => assert.fail('no need to measure a daily card');
  assert.equal(Avatar.perch(card), false);
  assert.equal(Avatar.perch(card, { mode: 'card' }), false);
  assert.equal(shape.hasAttribute('data-vacant'), false);
  assert.equal(doc.querySelector('.orb-flight-layer'), null);
  assert.equal(rafs.size, 0);

  const stage = Avatar.create('idle');
  stage._rect = { left: 96, top: 180, width: 72, height: 72 };
  doc.body.appendChild(stage);
  assert.equal(Avatar.perch(stage, { mode: 'stage' }), true);
  assert.equal(stage.style.opacity, '0');
  stepRaf(80);
  assert.equal(stage.style.opacity, '');
  assert.equal(shape.getAttribute('data-vacant'), 'true');
  assert.equal(doc.querySelector('.orb-flight-layer'), null);
  assert.equal(Avatar.perch(null), true);
  stepRaf(80);
  assert.equal(shape.hasAttribute('data-vacant'), false);
  assert.equal(doc.querySelector('.orb-flight-layer'), null);
  assert.equal(rafs.size, 0);
});

test('Telegram and preview still settle on the visible card after the stroll', () => {
  const { Avatar, doc, shape, sayEl, rafs, stepRaf } = avatarEnv();
  Avatar.mount(shape, sayEl);
  const view = doc.createElement('main');
  view.id = 'view';
  doc.body.appendChild(view);
  const card = doc.createElement('article');
  card._rect = { left: 16, top: 180, right: 344, bottom: 320, width: 328, height: 140 };
  view.appendChild(card);
  const body = Avatar.borrowBody();
  assert.equal(Avatar.releaseBody(card, { x: 322, y: 178, size: 32 }), true);
  stepRaf(80);
  assert.equal(Avatar.perchedBody(), body.el);
  assert.equal(shape.getAttribute('data-vacant'), 'true');
  assert.equal(shape.hasAttribute('data-handoff'), false);
  assert.equal(rafs.size, 0);
});

test('stepFlight normalizes spring physics by dt (60Hz vs 120Hz equivalence, 32ms clamp, omitted ts)', () => {
  function runFlight(timestamps) {
    const env = avatarEnv();
    const { Avatar, doc, shape, sayEl, rafs } = env;
    Avatar.mount(shape, sayEl);
    const card = doc.createElement('article');
    card.className = 'card';
    card._rect = { left: 16, top: 260, right: 344, bottom: 400, width: 328, height: 140 };
    doc.body.appendChild(card);
    assert.equal(Avatar.perch(card, { mode: 'card' }), true);
    const glider = doc.body.querySelector('.orb-glider');
    for (const ts of timestamps) {
      const batch = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of batch) fn(ts);
    }
    const m = /^translate3d\(([-\d.]+)px,([-\d.]+)px,0\)/.exec(glider.style.transform);
    assert.ok(m, `expected finite translate3d transform, got: ${glider.style.transform}`);
    const trails = doc.body.querySelectorAll('.orb-trail').map((tr) => {
      const tm = /^translate3d\(([-\d.]+)px,([-\d.]+)px,0\)/.exec(tr.style.transform || '');
      return { opacity: Number(tr.style.opacity || 0), x: tm ? Number(tm[1]) : null, y: tm ? Number(tm[2]) : null };
    });
    return { x: Number(m[1]), y: Number(m[2]), rafCount: rafs.size, trails };
  }

  // 1. Over ~100ms, 60Hz (dt=16.6667ms) and 120Hz (dt=8.3333ms) cover equivalent displacement & trail temporal span
  const ts60 = [1000, 1016.6667, 1033.3334, 1050.0001, 1066.6668, 1083.3335, 1100.0002];
  const ts120 = [];
  for (let i = 0; i <= 12; i++) ts120.push(1000 + i * 8.3333);
  const pos60 = runFlight(ts60);
  const pos120 = runFlight(ts120);
  const uneven = runFlight([1000, 1009, 1040, 1055, 1085, 1100]);
  for (const axis of ['x', 'y']) {
    assert.ok(Math.abs(pos60[axis] - uneven[axis]) < 0.05, 'jitter must not change landing path');
    assert.ok(Math.abs(pos60[axis] - pos120[axis]) < 0.05, 'same elapsed time, same displacement');
  }
  assert.ok(Math.abs(pos60.x - pos120.x) < 12, `60Hz x=${pos60.x} vs 120Hz x=${pos120.x}`);
  assert.ok(Math.abs(pos60.y - pos120.y) < 12, `60Hz y=${pos60.y} vs 120Hz y=${pos120.y}`);
  // Trail #0 and #1 should both be visible and temporally aligned (not half-span on 120Hz)
  assert.ok(pos60.trails[0].opacity > 0 && pos120.trails[0].opacity > 0, 'trail 0 visible on both 60Hz and 120Hz');
  assert.ok(Math.abs(pos60.trails[0].x - pos120.trails[0].x) < 16, `trail0 x 60Hz=${pos60.trails[0].x} vs 120Hz=${pos120.trails[0].x}`);
  assert.ok(Math.abs(pos60.trails[1].x - pos120.trails[1].x) < 20, `trail1 x 60Hz=${pos60.trails[1].x} vs 120Hz=${pos120.trails[1].x}`);

  // 2. Large dt (250ms) is clamped to 32ms
  const clamped = runFlight([1000, 1250]);
  const exact32 = runFlight([1000, 1032]);
  assert.equal(clamped.x, exact32.x, 'dt=250ms must clamp identically to dt=32ms on x');
  assert.equal(clamped.y, exact32.y, 'dt=250ms must clamp identically to dt=32ms on y');

  // 3. Omitted / undefined timestamps remain compatible with unit test rAF mocks
  const noTs = runFlight([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  assert.equal(noTs.x, pos60.x, 'omitted ts falls back to 60Hz frame duration');
  assert.equal(noTs.y, pos60.y, 'omitted ts falls back to 60Hz frame duration');
});

test('intro lands on the onboarding guide when the header is hidden', () => {
  const { Avatar, doc, timers, shape, sayEl } = avatarEnv();
  Avatar.mount(shape, sayEl);
  shape._rect = { width: 0, height: 0 };
  Avatar.intro('Abrindo sua ficha');
  const face = doc.createElement('button');
  face.className = 'guide-face';
  face._rect = { left: 20, top: 140, width: 50, height: 50 };
  doc.body.appendChild(face);
  const layer = doc.body.querySelector('.pl-intro');
  const big = layer.querySelector('.shape');
  big._rect = { left: 139, top: 300, width: 112, height: 112 };
  Avatar.say('Pronto');
  timers.run(750);
  assert.equal(layer.getAttribute('data-target'), 'guide');
  assert.equal(big._animations.length, 1);
  big._animations[0].onfinish();
  assert.equal(doc.body.querySelector('.pl-intro'), null);
});

test('intro finishes directly without FLIP animation when host rect is 0x0 (hidden .coach)', () => {
  const env = avatarEnv();
  const { Avatar, doc, timers, shape, sayEl } = env;
  Avatar.mount(shape, sayEl);
  shape._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

  assert.equal(Avatar.intro('Abrindo sua ficha'), true);
  const introLayer = doc.body.querySelector('.pl-intro');
  assert.ok(introLayer);
  const big = introLayer.querySelector('.shape');
  big._rect = { left: 139, top: 300, right: 251, bottom: 412, width: 112, height: 112 };

  Avatar.say('Pronto');
  timers.run(750);
  assert.equal(big._animations.length, 0, 'must not start FLIP animation toward (0,0) when host is 0x0');
  assert.equal(doc.body.querySelector('.pl-intro'), null, 'intro overlay must be cleaned up immediately');
  assert.equal(shape.style.opacity, '', 'host opacity must be restored');
});

