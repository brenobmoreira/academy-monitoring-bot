'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'standalone', 'muscle-view.js');
const MV = require(FILE);
const B = require('../src/body.js');

const KEYS = ['peito', 'costas', 'ombros', 'biceps', 'triceps', 'antebracos', 'abdomen', 'trapezio', 'lombar', 'quadriceps', 'posteriores', 'gluteos', 'adutores', 'panturrilhas'];
const W = 300, H = 336;

/* ---------- fakes ---------- */
function fakeCtx() {
  const calls = { fill: 0, stroke: 0, fills: [] };
  const ctx = {
    calls, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, lineJoin: 'miter',
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, ellipse() {},
    fill() { calls.fill++; calls.fills.push(this.fillStyle); }, stroke() { calls.stroke++; }
  };
  return ctx;
}

function fakeDom(opts = {}) {
  const rafQueue = [];
  const ctx = fakeCtx();
  const globalListeners = [];
  const view = {
    devicePixelRatio: 2,
    addEventListener() { globalListeners.push('window'); },
    requestAnimationFrame: opts.noRaf ? undefined : (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ getPropertyValue: (n) => (opts.tokens || {})[n] || '' }),
    matchMedia: (q) => ({ matches: !!(opts.reduced && /reduced-motion/.test(q)) || !!(opts.dark && /color-scheme/.test(q)) })
  };
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.style = {};
      this.listeners = {}; this.textContent = ''; this.className = ''; this.id = ''; this.parentNode = null;
      this.width = 300; this.height = 150; this.value = '';
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    dispatch(t, e = {}) { (this.listeners[t] || []).forEach((f) => f(Object.assign({ type: t, target: this, preventDefault() {} }, e))); }
    getContext(k) { return k === '2d' && !opts.noCtx ? ctx : null; }
    setPointerCapture() {}
    get clientWidth() { return opts.width || 0; }
    all() { return [this].concat(...this.children.map((c) => c.all())); }
  }
  const head = new El('head');
  const doc = {
    head, defaultView: view, documentElement: new El('html'),
    createElement: (t) => new El(t),
    getElementById: (id) => head.children.find((c) => c.id === id) || null,
    addEventListener() { globalListeners.push('document'); }
  };
  return { doc, view, ctx, rafQueue, globalListeners, head };
}

function withDom(dom, fn) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = dom.doc;
  try { return fn(); } finally {
    if (prev) Object.defineProperty(globalThis, 'document', prev); else delete globalThis.document;
  }
}
function flush(dom, max = 50) {
  let n = 0;
  while (dom.rafQueue.length && n++ < max) {
    const q = dom.rafQueue.splice(0);
    q.forEach((cb) => cb((dom.clock = (dom.clock || 0) + 16)));
  }
  return n;
}

const pickAt = (yaw, p) => {
  const fr = MV.frame(yaw, W, H);
  const s = MV.project(yaw, W, H, p);
  return MV.pick(fr, s[0], s[1]);
};
function visibleArea(yaw) {
  const fr = MV.frame(yaw, W, H), S = fr.S, out = {};
  fr.polys.forEach(({ f }) => {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const p = f.v[i], q = f.v[(i + 1) % 4];
      a += S[p * 2] * S[q * 2 + 1] - S[q * 2] * S[p * 2 + 1];
    }
    out[f.key] = (out[f.key] || 0) + Math.abs(a) / 2;
  });
  return out;
}

/* ---------- contract ---------- */
test('module loads without a DOM, is an IIFE global and exposes the contract', () => {
  const sandbox = { module: { exports: {} } };
  Object.defineProperty(sandbox, 'document', { get() { throw Error('DOM touched'); } });
  vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), sandbox);
  assert.equal(sandbox.ShapeMuscleView, sandbox.module.exports);
  assert.deepEqual(MV.MUSCLES, KEYS);
  assert.deepEqual(MV.MUSCLES, B.MUSCLES);
  KEYS.forEach((k) => assert.equal(MV.LABELS[k], B.LABELS[k]));
  ['create', 'update', 'describe'].forEach((k) => assert.equal(typeof MV[k], 'function'));
});

test('source stays offline and dependency-free', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  assert.doesNotMatch(src, /\brequire\(|\bimport\s|fetch\(|XMLHttpRequest|https?:\/\/|WebSocket|localStorage|setInterval/);
  assert.doesNotMatch(src, /(window|document|globalThis|root|view)\.addEventListener/);
});

test('create returns null without document, canvas or 2D context', () => {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'document');
  delete globalThis.document;
  try { assert.equal(MV.create({ peito: 3 }), null); } finally { if (prev) Object.defineProperty(globalThis, 'document', prev); }
  assert.equal(withDom(fakeDom({ noCtx: true }), () => MV.create({ peito: 3 })), null);
  const broken = fakeDom();
  broken.doc.createElement = () => { throw Error('boom'); };
  assert.equal(withDom(broken, () => MV.create({ peito: 3 })), null);
});

test('create builds an accessible element with scoped CSS and no global listeners', () => {
  const dom = fakeDom();
  const el = withDom(dom, () => MV.create(B.levels([{ group: 'Peito', sets: 4 }, { group: 'Ombros', sets: 2 }, { group: 'Tríceps', sets: 1 }])));
  assert.ok(el);
  assert.equal(el.className, 'shape-mv');
  assert.equal(el.getAttribute('role'), 'group');
  const nodes = el.all();
  const canvas = nodes.find((n) => n.tagName === 'CANVAS');
  const buttons = nodes.filter((n) => n.tagName === 'BUTTON');
  const input = nodes.find((n) => n.tagName === 'INPUT');
  assert.equal(canvas.getAttribute('role'), 'img');
  assert.match(canvas.getAttribute('aria-label'), /vista: frente\. Principal: peito\. Secundário: ombros e tríceps\./);
  assert.deepEqual(buttons.map((b) => b.textContent), ['Frente', 'Costas']);
  buttons.forEach((b) => assert.equal(b.getAttribute('type'), 'button'));
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(input.getAttribute('type'), 'range');
  assert.equal(input.getAttribute('aria-label'), 'Girar o corpo');
  assert.match(input.getAttribute('aria-valuetext'), /^Frente/);
  // style injected once, every selector scoped
  withDom(dom, () => MV.create({}));
  const styles = dom.head.children.filter((c) => c.id === 'shape-mv-style');
  assert.equal(styles.length, 1);
  const css = styles[0].textContent.replace(/@media[^{]*\{/g, '');
  css.split('}').map((r) => r.split('{')[0].trim()).filter(Boolean).forEach((sel) => {
    sel.split(',').forEach((s) => assert.match(s.trim(), /^\.shape-mv\b/, s));
  });
  assert.match(MV.CSS, /\.shape-mv-canvas\{[^}]*touch-action:pan-y/);
  assert.match(MV.CSS, /\.shape-mv-canvas\{[^}]*height:auto/);   // aspect preserved, never stretched
  assert.match(MV.CSS, /min-height:44px/);
  assert.deepEqual(dom.globalListeners, []);
});

test('paints on demand only: one frame after create, nothing continuous', () => {
  const dom = fakeDom({ width: 280 });
  const el = withDom(dom, () => MV.create({ peito: 3 }));
  assert.equal(dom.rafQueue.length, 1);
  flush(dom);
  assert.equal(dom.rafQueue.length, 0);
  const st = MV._handle(el).state();
  assert.ok(st.frame.polys.length > 1000);
  assert.ok(dom.ctx.calls.fill >= st.frame.polys.length);
  const canvas = el.all().find((n) => n.tagName === 'CANVAS');
  assert.equal(canvas.width, 560);           // 280 css px * dpr 2
  assert.equal(canvas.height, Math.round(Math.max(230, 280 * 1.12)) * 2);
});

test('buttons, slider and horizontal drag rotate; reduced motion jumps', () => {
  const dom = fakeDom();
  const el = withDom(dom, () => MV.create({ peito: 3 }));
  flush(dom);
  const h = MV._handle(el);
  const nodes = el.all();
  const [front, back] = nodes.filter((n) => n.tagName === 'BUTTON');
  const input = nodes.find((n) => n.tagName === 'INPUT');
  const canvas = nodes.find((n) => n.tagName === 'CANVAS');

  back.dispatch('click');
  assert.ok(flush(dom) > 3, 'finite tween of several frames');
  assert.equal(h.state().yaw, 180);
  assert.equal(back.getAttribute('aria-pressed'), 'true');
  assert.equal(front.getAttribute('aria-pressed'), 'false');
  assert.match(canvas.getAttribute('aria-label'), /vista: costas/);
  assert.equal(dom.rafQueue.length, 0);

  for (const end of ['-180', '180']) {
    input.value = end;
    input.dispatch('input');
    flush(dom);
    assert.equal(input.value, end, 'Home and End keep their respective ends of the range');
    assert.equal(h.state().yaw, Number(end));
    assert.equal(back.getAttribute('aria-pressed'), 'true');
    assert.ok(input.getAttribute('aria-valuetext').includes(end + '°'));
  }
  input.value = '90';
  input.dispatch('input');
  flush(dom);
  assert.equal(h.state().yaw, 90);
  assert.match(input.getAttribute('aria-valuetext'), /^Lado direito/);

  canvas.dispatch('pointerdown', { pointerId: 1, clientX: 100, clientY: 50, isPrimary: true, pointerType: 'touch' });
  canvas.dispatch('pointermove', { pointerId: 1, clientX: 140, clientY: 52 });
  canvas.dispatch('pointerup', { pointerId: 1 });
  flush(dom);
  assert.equal(h.state().yaw, 120);
  canvas.dispatch('pointermove', { pointerId: 1, clientX: 400 });
  assert.equal(h.state().yaw, 120, 'no rotation after release');

  const rdom = fakeDom({ reduced: true });
  const rel = withDom(rdom, () => MV.create({ peito: 3 }));
  flush(rdom);
  rel.all().filter((n) => n.tagName === 'BUTTON')[1].dispatch('click');
  assert.ok(flush(rdom) <= 1);
  assert.equal(MV._handle(rel).state().yaw, 180);

  const ndom = fakeDom({ noRaf: true });
  const nel = withDom(ndom, () => MV.create({ costas: 3 }));
  assert.ok(ndom.ctx.calls.fill > 1000, 'paints synchronously without rAF');
  assert.equal(MV._handle(nel).state().yaw, 164, 'back-dominant workout opens on the back');
});

test('update replaces levels and the accessible summary', () => {
  const dom = fakeDom();
  const el = withDom(dom, () => MV.create({ peito: 3 }));
  flush(dom);
  MV.update(el, { costas: 3, biceps: 1, __proto__: 3, peito: 7 });
  flush(dom);
  const canvas = el.all().find((n) => n.tagName === 'CANVAS');
  assert.match(canvas.getAttribute('aria-label'), /Principal: costas\. Secundário: bíceps\.$/);
  assert.deepEqual(MV._handle(el).state().levels, { costas: 3, biceps: 1 });
  assert.equal(MV.update(null, {}), null);
});

test('describe and view names', () => {
  assert.equal(MV.describe({}), 'Nenhum músculo marcado.');
  assert.equal(MV.describe({ peito: 3, triceps: 3, ombros: 2, biceps: 1 }), 'Principal: peito e tríceps. Secundário: ombros e bíceps.');
  assert.equal(MV.describe({ peito: '3', costas: 4 }), 'Nenhum músculo marcado.');
  assert.equal(MV.viewName(0), 'Frente');
  assert.equal(MV.viewName(-180), 'Costas');
  assert.equal(MV.viewName(200), 'Costas');
  assert.equal(MV.viewName(90), 'Lado direito');
  assert.equal(MV.viewName(-90), 'Lado esquerdo');
  assert.equal(MV.wrapDeg(540), 180);
  assert.equal(MV.wrapDeg(-190), 170);
});

/* ---------- geometry ---------- */
test('mesh is finite, symmetric and human-proportioned', () => {
  const m = MV.model();
  assert.ok(m.faces.length > 3000 && m.faces.length < 8000, String(m.faces.length));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.pos.length; i++) {
    assert.ok(Number.isFinite(m.pos[i]));
    min[i % 3] = Math.min(min[i % 3], m.pos[i]); max[i % 3] = Math.max(max[i % 3], m.pos[i]);
  }
  const height = max[1] - min[1];
  assert.ok(height > 170 && height < 180, 'height ' + height);
  assert.ok(Math.abs(max[0] + min[0]) < 0.01, 'left/right symmetric');
  // shoulder (deltoid) breadth vs height: athletic adult range
  let shoulder = 0;
  for (let i = 0; i < m.count; i++) if (Math.abs(m.pos[i * 3 + 1] - 137) < 3) shoulder = Math.max(shoulder, Math.abs(m.pos[i * 3]));
  assert.ok(shoulder * 2 / height > 0.25 && shoulder * 2 / height < 0.33, 'shoulders ' + shoulder);
  // head is roughly 1/7 of height
  const headH = 176 - 151.6;
  assert.ok(height / headH > 6.6 && height / headH < 7.8);
  m.faces.forEach((f) => {
    assert.ok(Math.abs(Math.hypot(f.n[0], f.n[1], f.n[2]) - 1) < 1e-6);
  });
});

test('every one of the 14 groups has regions on the mesh', () => {
  const counts = {};
  MV.model().faces.forEach((f) => { if (f.key) counts[f.key] = (counts[f.key] || 0) + 1; });
  KEYS.forEach((k) => assert.ok(counts[k] >= 20, k + ': ' + counts[k]));
  Object.keys(counts).forEach((k) => assert.ok(KEYS.includes(k), 'unknown region ' + k));
});

test('front shows front muscles, back shows back muscles (hidden faces removed)', () => {
  const front = visibleArea(0), back = visibleArea(180);
  ['peito', 'abdomen', 'quadriceps', 'biceps', 'adutores'].forEach((k) => {
    assert.ok((front[k] || 0) > 300, 'front ' + k + ' ' + front[k]);
    assert.ok((front[k] || 0) > (back[k] || 0) * (k === 'adutores' ? 1 : 3), 'front >> back for ' + k);   // inner thigh also peeks between the legs
  });
  ['ombros', 'antebracos'].forEach((k) => {   // wrap around the limb: seen from both sides
    assert.ok(front[k] > 300 && back[k] > 300, k);
  });
  ['costas', 'trapezio', 'lombar', 'gluteos', 'posteriores', 'triceps', 'panturrilhas'].forEach((k) => {
    assert.ok((back[k] || 0) > 300, 'back ' + k + ' ' + back[k]);
    assert.ok((back[k] || 0) > (front[k] || 0) * 3, 'back >> front for ' + k);
  });
  assert.equal(back.peito || 0, 0);
  assert.equal(front.gluteos || 0, 0);
  assert.equal(front.lombar || 0, 0);
});

test('frontmost face under a point is the right muscle (occlusion)', () => {
  const cases = [
    [0, [8, 132, 12], 'peito'], [0, [4, 110, 9.5], 'abdomen'], [0, [11, 70, 7], 'quadriceps'],
    [0, [23.7, 123.5, 4], 'biceps'], [0, [3.4, 78, 3], 'adutores'], [0, [-27.4, 100, 1], 'antebracos'],
    [180, [8, 92, -11], 'gluteos'], [180, [10, 70, -7], 'posteriores'], [180, [10.6, 38, -6], 'panturrilhas'],
    [180, [4, 101, -9], 'lombar'], [180, [4, 135, -10], 'trapezio'], [180, [13, 126, -9], 'costas'],
    [180, [23.7, 123.5, -6], 'triceps'], [90, [-21, 137.5, 0], 'ombros'], [-90, [21, 137.5, 0], 'ombros']
  ];
  cases.forEach(([yaw, p, key]) => assert.equal((pickAt(yaw, p) || {}).key, key, yaw + ' ' + p));
  // the same screen spot from the other side never shows the hidden muscle
  assert.notEqual((pickAt(0, [8, 92, -11]) || {}).key, 'gluteos');
  assert.notEqual((pickAt(180, [8, 132, 12]) || {}).key, 'peito');
  assert.equal(MV.pick(MV.frame(0, W, H), 2, 2), null);
});

test('incline bench press makes the chest the dominant orange on the front', () => {
  const levels = B.levels([{ group: 'Peito', sets: 4 }, { group: 'Ombros', sets: 2 }, { group: 'Tríceps', sets: 1 }]);
  assert.deepEqual(levels, { peito: 3, ombros: 2, triceps: 1 });
  const pal = MV.palette({ getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }) }, {}, null);
  const cols = MV.levelColors(pal, levels);
  assert.deepEqual(cols.peito.map(Math.round), pal.accent.map(Math.round));
  const warm = (c) => c[0] - c[2];
  assert.ok(warm(cols.peito) > warm(cols.ombros) && warm(cols.ombros) > warm(cols.triceps) && warm(cols.triceps) > warm(cols.costas));
  assert.deepEqual(cols.costas, pal.muscle);
  // the brightest-accent area seen from the front belongs to the chest
  const area = visibleArea(-16);
  assert.ok(area.peito > area.triceps * 3);
  const ctx = fakeCtx();
  const fr = MV.frame(0, W, H);
  MV.render(ctx, fr, pal, levels, 1);
  assert.equal(ctx.calls.fills.length, fr.polys.length + 1);   // + floor shadow
  ctx.calls.fills.slice(1).forEach((c) => assert.match(c, /^rgb\(\d+,\d+,\d+\)$/));
});

test('palette follows theme tokens, including translucent and dark ones', () => {
  const tok = (t, dark) => ({ getComputedStyle: () => ({ getPropertyValue: (n) => t[n] || '' }), matchMedia: () => ({ matches: !!dark }) });
  const light = MV.palette(tok({ '--surface': '#ffffff', '--accent': '#c84311', '--fill-strong': 'rgba(28, 25, 23, 0.1)' }), {}, null);
  assert.equal(light.dark, false);
  assert.deepEqual(light.accent.map(Math.round), [200, 67, 17]);
  assert.ok(light.muscle[0] < 240 && light.muscle[0] > 150);
  const dark = MV.palette(tok({ '--surface': '#161514', '--accent': '#ff6a2b', '--fill-strong': 'rgba(255,255,255,0.12)' }), {}, null);
  assert.equal(dark.dark, true);
  assert.ok(dark.muscle[0] > 40 && dark.muscle[0] < 120);
  const fallback = MV.palette(tok({}, true), {}, null);
  assert.equal(fallback.dark, true);
  assert.deepEqual(MV.parseColor('#abc'), [170, 187, 204, 1]);
  assert.deepEqual(MV.parseColor('rgb(1 2 3 / 50%)'), [1, 2, 3, 0.5]);
  assert.equal(MV.parseColor('nonsense'), null);
});

/* ---------- raster output and mobile interaction ---------- */
// A real RGBA buffer, without requiring a browser or third-party canvas.
function raster(yaw, levels, dark, dpr = 1) {
  const pal = MV.palette({ matchMedia: () => ({ matches: dark }) }, {}, null);
  const fr = MV.frame(yaw, W, H);
  let image, left;
  MV.render({
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData(pixels, x, y) { image = pixels; left = x; assert.equal(y, 0); }
  }, fr, pal, levels, dpr);
  assert.ok(image && left > 0 && image.width < W * dpr, 'bounded pixel buffer');
  assert.equal(image.height, H * dpr);
  function sample(point) {
    const [x, y] = MV.project(yaw, W, H, point);
    const offset = (Math.floor(y * dpr) * image.width + Math.floor(x * dpr) - left) * 4;
    return Array.from(image.data.slice(offset, offset + 4));
  }
  return { image, sample, fr };
}

test('all 14 groups are visible in the opening view after depth testing', () => {
  for (const key of KEYS) {
    const levels = { [key]: 3 };
    const { image } = raster(MV.initialYaw(levels), levels, false);
    let highlighted = 0;
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i] - image.data[i + 2] > 75) highlighted++;
    }
    assert.ok(highlighted > 300, key + ' visible pixels ' + highlighted);
  }
});

test('incline press and squat have distinct, localised highlights in either theme', () => {
  const press = B.levels([{ group: 'Peito', sets: 3 }, { group: 'Ombros', sets: 1 }, { group: 'Tríceps', sets: 1 }]);
  const squat = B.levels([{ group: 'Quadríceps', sets: 3 }, { group: 'Glúteos', sets: 1 }, { group: 'Posteriores', sets: 1 }]);
  assert.equal(MV.viewName(MV.initialYaw({ ...squat, panturrilhas: 1, lombar: 1 })), 'Frente');
  assert.equal(MV.viewName(MV.initialYaw({ costas: 3, biceps: 2, antebracos: 2 })), 'Costas');
  const warm = ([r, , b, a]) => { assert.equal(a, 255); return r - b; };
  for (const dark of [false, true]) {
    const chest = raster(0, press, dark, 2);
    const legs = raster(0, squat, dark, 2);
    for (const side of [-1, 1]) {
      const pec = [side * 8, 132, 12], quad = [side * 11, 70, 8], shoulder = [side * 22, 138, 6];
      assert.ok(warm(chest.sample(pec)) > 110);
      assert.ok(warm(chest.sample(shoulder)) > 10);
      assert.ok(warm(chest.sample(pec)) > warm(chest.sample(shoulder)) * 2);
      assert.ok(warm(chest.sample(quad)) < 10);
      assert.ok(warm(legs.sample(pec)) < 10);
      assert.ok(warm(legs.sample(quad)) > 110);
      assert.ok(warm(legs.sample([side * 11, 50, 7])) < 10, 'neutral patella');
    }
    const back = raster(180, { peito: 3, gluteos: 3 }, dark);
    assert.ok(warm(back.sample([8, 92, -11])) > 100);
    assert.ok(warm(back.sample([8, 132, -10])) < 10, 'chest hidden from behind');
  }
});

test('smooth shading, tapered quadriceps and neutral joints survive rasterisation', () => {
  const { image, fr } = raster(0, { quadriceps: 3 }, false, 2);
  const { width, data } = image;
  const reds = new Set();
  function widthAt(height) {
    const y = Math.floor(MV.project(0, W, H, [10, height, 8])[1] * 2);
    let count = 0;
    for (let x = width / 2; x < width; x++) {
      const i = 4 * (y * width + x);
      if (data[i] - data[i + 2] > 80) count++;
    }
    return count;
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] - data[i + 2] > 80) reds.add(data[i]);
  }
  assert.ok(reds.size > 75, 'continuous lighting across the thigh');
  assert.ok(widthAt(69) > widthAt(87) * 1.4, 'taper toward hip');
  assert.ok(widthAt(69) > widthAt(55) * 1.4, 'taper toward knee');
  assert.equal(widthAt(49), 0);
  const heads = new Set(fr.polys.filter(({ f }) => f.key === 'quadriceps').map(({ f }) => f.tag));
  assert.deepEqual(heads, new Set(['quadriceps.r', 'quadriceps.m', 'quadriceps.l']));
});

test('hands, thumbs, fingers and feet remain inside the mobile canvas throughout a turn', () => {
  const mesh = MV.model();
  function extent(part, axis) {
    const values = mesh.faces.filter(f => f.part === part && f.c[0] > 0)
      .flatMap(f => f.v.map(i => mesh.pos[3 * i + axis]));
    return Math.max(...values) - Math.min(...values);
  }
  assert.ok(extent('hand', 0) > 5);
  assert.ok(extent('finger', 1) > 7 && extent('finger', 0) > 5);
  assert.ok(extent('thumb', 1) > 5);
  assert.ok(extent('foot', 2) > 22);
  for (let yaw = -180; yaw < 180; yaw += 30) {
    const { S } = MV.frame(yaw, 280, 314);
    for (let i = 0; i < S.length; i += 2) {
      assert.ok(S[i] > 1 && S[i] < 279 && S[i + 1] > 1 && S[i + 1] < 313, 'clipping at ' + yaw);
    }
  }
});

test('controls precede the figure, drag coalesces frames and release restores full resolution', () => {
  const dom = fakeDom({ width: 280 });
  const el = withDom(dom, () => MV.create({ quadriceps: 3 }));
  const nodes = el.all(), canvas = nodes.find(n => n.tagName === 'CANVAS');
  for (const n of nodes.filter(n => ['BUTTON', 'INPUT'].includes(n.tagName))) {
    assert.ok(nodes.indexOf(n) < nodes.indexOf(canvas));
  }
  flush(dom);
  canvas.dispatch('pointerdown', { pointerId: 1, clientX: 10 });
  for (let i = 0; i < 10; i++) canvas.dispatch('pointermove', { pointerId: 1, clientX: 20 + i });
  assert.equal(flush(dom), 1);
  assert.equal(canvas.width, 280);
  canvas.dispatch('pointercancel', { pointerId: 1 });
  assert.equal(flush(dom), 1);
  assert.equal(canvas.width, 560);
  assert.equal(dom.rafQueue.length, 0);
});

test('a restricted canvas can still draw when pixel access fails', () => {
  const ctx = fakeCtx();
  ctx.createImageData = () => { throw Error('unavailable'); };
  ctx.putImageData = () => assert.fail('no image');
  const fr = MV.frame(25, W, H);
  MV.render(ctx, fr, MV.palette(null, null, null), { peito: 3 }, 1);
  assert.equal(ctx.calls.fill, fr.polys.length + 1);
});
