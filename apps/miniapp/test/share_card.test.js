'use strict';
/**
 * Phase 6 · PR 3 tests: Shareable Ember PNG Cards (100% client-side Canvas 1080px).
 * Covers pure builders, strict privacy guarantees, Canvas 2D rendering (1080x1920 & 1080x1350,
 * dark & light), Web Share / AbortError / download fallback, graceful no-2d-context degradation,
 * modal a11y (Escape, Tab trap, focus restore), session isolation on logout, Shaping mascot reaction,
 * and integration with app.js, phase5-ui.js, and phase6-ui.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { storageWith, SAMPLE, C } = require('./app_harness');

const ShareCard = require('../src/share-card.js');
const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const PHASE5 = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase5-ui.js'), 'utf8');
const PHASE6 = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase6-ui.js'), 'utf8');
const SHARE_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'share-card.js'), 'utf8');

const SQLITE_CAPS = {
  authMode: 'multi',
  features: {
    plan: true,
    progress: true,
    checkins: true,
    customFoods: true,
    planTemplates: true,
    leagues: true,
  },
};

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function flush(turns = 12) {
  return (async () => {
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
  })();
}

function makeMockCanvas(opts = {}) {
  const ops = [];
  const texts = [];
  const ctx2d = opts.noContext ? null : {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push({ op: 'save' }); },
    restore() { ops.push({ op: 'restore' }); },
    beginPath() { ops.push({ op: 'beginPath' }); },
    closePath() { ops.push({ op: 'closePath' }); },
    moveTo(x, y) { ops.push({ op: 'moveTo', x, y }); },
    lineTo(x, y) { ops.push({ op: 'lineTo', x, y }); },
    quadraticCurveTo(cpx, cpy, x, y) { ops.push({ op: 'quadraticCurveTo', cpx, cpy, x, y }); },
    arc(x, y, r, s, e) { ops.push({ op: 'arc', x, y, r, s, e }); },
    fill() { ops.push({ op: 'fill', fillStyle: this.fillStyle }); },
    stroke() { ops.push({ op: 'stroke', strokeStyle: this.strokeStyle, lineWidth: this.lineWidth }); },
    fillRect(x, y, w, h) { ops.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle }); },
    fillText(text, x, y) {
      texts.push(String(text));
      ops.push({ op: 'fillText', text: String(text), x, y, fillStyle: this.fillStyle, font: this.font });
    },
    measureText(text) { return { width: String(text || '').length * 14 }; },
    drawImage(image, x, y, w, h) { ops.push({ op: 'drawImage', image, x, y, w, h }); },
    createLinearGradient(x0, y0, x1, y1) {
      const stops = [];
      const g = { addColorStop(offset, color) { stops.push([offset, color]); }, stops };
      ops.push({ op: 'createLinearGradient', x0, y0, x1, y1, stops });
      return g;
    },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      const g = { addColorStop(offset, color) { stops.push([offset, color]); }, stops };
      ops.push({ op: 'createRadialGradient', x0, y0, r0, x1, y1, r1, stops });
      return g;
    },
  };

  const fakePngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const blobRequests = [];
  const canvas = {
    width: 0,
    height: 0,
    ops,
    texts,
    blobRequests,
    getContext(kind) {
      if (kind !== '2d') return null;
      return ctx2d;
    },
    toBlob(cb, mime, quality) {
      blobRequests.push({ mime, quality });
      if (opts.failToBlob) { cb(null); return; }
      cb(new Blob([fakePngBytes], { type: mime || 'image/png' }));
    },
    toDataURL() {
      return 'data:image/png;base64,' + Buffer.from(fakePngBytes).toString('base64');
    },
  };
  return canvas;
}

function bootShareApp(opts = {}) {
  const calls = [];
  const downloads = [];
  const revokedUrls = [];
  const sharedPayloads = [];
  const canvasInstances = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  let now = opts.now ?? Date.parse('2026-12-06T15:00:00Z');
  let nextTimer = 1;
  const timers = new Map();

  class FakeNode {
    constructor(doc) { this.ownerDocument = doc; this.childNodes = []; this.parentNode = null; }
    get firstChild() { return this.childNodes[0] || null; }
    get children() { return this.childNodes.filter((n) => n instanceof FakeElement); }
    appendChild(c) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.childNodes.push(c);
      return c;
    }
    insertBefore(next, ref) {
      if (!ref) return this.appendChild(next);
      if (next === ref) return next;
      if (next.parentNode) next.parentNode.removeChild(next);
      const i = this.childNodes.indexOf(ref);
      if (i < 0) return this.appendChild(next);
      next.parentNode = this;
      this.childNodes.splice(i, 0, next);
      return next;
    }
    removeChild(c) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) this.childNodes.splice(i, 1);
      c.parentNode = null;
      return c;
    }
    replaceChild(next, old) {
      const i = this.childNodes.indexOf(old);
      if (i < 0) return this.appendChild(next);
      if (next.parentNode) next.parentNode.removeChild(next);
      old.parentNode = null;
      next.parentNode = this;
      this.childNodes[i] = next;
      return old;
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) {
      this.childNodes.forEach((c) => { c.parentNode = null; });
      this.childNodes = [];
      if (v !== '' && v !== null && v !== undefined) this.appendChild(new FakeText(this.ownerDocument, String(v)));
    }
  }
  class FakeText extends FakeNode {
    constructor(doc, text) { super(doc); this.data = text; }
    get textContent() { return this.data; }
    set textContent(v) { this.data = String(v); }
  }
  function matchesSimple(el, part) {
    const attrRe = /\[([a-z0-9_-]+)(?:="([^"]*)")?\]/gi;
    const attrs = [];
    const stripped = part.replace(attrRe, (_, k, v) => { attrs.push([k, v]); return ''; });
    const m = /^([a-z0-9-]*)((?:\.[\w-]+)*)(?:#([\w-]+))?$/i.exec(stripped);
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const classes = (el.getAttribute('class') || '').split(/\s+/);
    if (m[2]) {
      for (const cls of m[2].slice(1).split('.')) if (!classes.includes(cls)) return false;
    }
    if (m[3] && el.getAttribute('id') !== m[3]) return false;
    for (const [k, v] of attrs) {
      if (v === undefined) {
        if (!el.hasAttribute(k)) return false;
      } else if (el.getAttribute(k) !== v) {
        return false;
      }
    }
    return true;
  }
  function matches(el, selector) {
    return selector.split(',').some((raw) => {
      const parts = raw.trim().split(/\s+/);
      let cur = el;
      for (let i = parts.length - 1; i >= 0; i--) {
        if (i === parts.length - 1) {
          if (!matchesSimple(cur, parts[i])) return false;
        } else {
          cur = cur.parentNode;
          while (cur && (!(cur instanceof FakeElement) || !matchesSimple(cur, parts[i]))) cur = cur.parentNode;
          if (!cur) return false;
        }
      }
      return true;
    });
  }
  class FakeElement extends FakeNode {
    constructor(doc, tag, ns) {
      super(doc);
      this.tagName = ns ? tag : tag.toUpperCase();
      this.namespaceURI = ns || null;
      this._attrs = new Map();
      this._listeners = new Map();
      this.style = { setProperty() {}, removeProperty() {} };
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.selected = false;
      this._value = '';
      this.scrollTop = 0;
      const cls = () => (this._attrs.get('class') || '').split(/\s+/).filter(Boolean);
      const setCls = (list) => { this._attrs.set('class', list.join(' ')); };
      this.classList = {
        add: (...c) => setCls([...new Set([...cls(), ...c])]),
        remove: (...c) => setCls(cls().filter((x) => !c.includes(x))),
        toggle: (c, force) => {
          const on = force === undefined ? !cls().includes(c) : !!force;
          if (on) setCls([...new Set([...cls(), c])]); else setCls(cls().filter((x) => x !== c));
          return on;
        },
        contains: (c) => cls().includes(c),
      };
      if (this.tagName === 'CANVAS') {
        const mc = makeMockCanvas({ noContext: opts.noCanvasContext, failToBlob: opts.failToBlob });
        this._mockCanvas = mc;
        this.width = 0;
        this.height = 0;
        this.getContext = (kind) => mc.getContext(kind);
        this.toBlob = (cb, mime, quality) => mc.toBlob(cb, mime, quality);
        this.toDataURL = () => mc.toDataURL();
        canvasInstances.push(this);
      }
    }
    get value() { return this._value; }
    set value(v) { this._value = String(v); }
    get className() { return this.getAttribute('class') || ''; }
    set className(v) { this.setAttribute('class', String(v)); }
    get id() { return this.getAttribute('id') || ''; }
    set id(v) { this.setAttribute('id', String(v)); }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
      if (k === 'disabled') this.disabled = true;
      if (k === 'value') this._value = String(v);
    }
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
    hasAttribute(k) { return this._attrs.has(k); }
    removeAttribute(k) {
      this._attrs.delete(k);
      if (k === 'disabled') this.disabled = false;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(ev) {
      const event = Object.assign({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }, ev);
      const list = (this._listeners.get(ev.type) || []).slice();
      for (const fn of list) fn.call(this, event);
    }
    click() {
      if (this.disabled) return;
      if (this.tagName === 'A' && this.hasAttribute('download')) {
        downloads.push({ download: this.getAttribute('download'), href: this.getAttribute('href') });
        return;
      }
      this.dispatchEvent({ type: 'click' });
    }
    focus() { this.ownerDocument.activeElement = this; }
    blur() {}
    scrollIntoView() {}
    set innerHTML(v) {
      this.textContent = '';
      if (typeof v === 'string' && v.trim().startsWith('<svg')) {
        this.appendChild(new FakeElement(this.ownerDocument, 'svg'));
      }
    }
    replaceChildren(...nodes) {
      this.childNodes.forEach((c) => { c.parentNode = null; });
      this.childNodes = [];
      for (const n of nodes) {
        if (n === null || n === undefined) continue;
        this.appendChild(typeof n === 'string' ? new FakeText(this.ownerDocument, n) : n);
      }
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c instanceof FakeElement) {
            if (matches(c, selector)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  class FakeDocument extends FakeElement {
    constructor() {
      super(null, '#document');
      this.ownerDocument = this;
      this.activeElement = null;
      this.documentElement = this.appendChild(new FakeElement(this, 'html'));
      this.head = this.documentElement.appendChild(new FakeElement(this, 'head'));
      this.body = this.documentElement.appendChild(new FakeElement(this, 'body'));
    }
    createElement(tag) { return new FakeElement(this, tag); }
    createElementNS(ns, tag) { return new FakeElement(this, tag, ns); }
    createTextNode(text) { return new FakeText(this, String(text)); }
    getElementById(id) { return this.querySelectorAll(`#${id}`)[0] || null; }
  }

  const doc = new FakeDocument();
  const el = (tag, attrs, parent) => {
    const e = doc.createElement(tag);
    Object.keys(attrs).forEach((k) => e.setAttribute(k, attrs[k]));
    (parent || doc.body).appendChild(e);
    return e;
  };
  el('meta', { name: 'shape-mode', content: 'standalone' }, doc.head);
  el('p', { id: 'preview-banner' }).hidden = true;
  const coach = el('header', { class: 'coach' });
  el('button', { id: 'shape', class: 'shape', type: 'button' }, coach);
  const bubble = el('div', { class: 'bubble' }, coach);
  el('span', { class: 'bubble-name' }, bubble).textContent = 'Shaping';
  el('p', { class: 'bubble-text', id: 'say' }, bubble);
  const nav = el('nav', { class: 'tabs' });
  el('button', { class: 'tab', id: 'tab-workout', 'data-view': 'workout' }, nav);
  el('button', { class: 'tab', id: 'tab-food', 'data-view': 'food' }, nav);
  el('div', { id: 'dates' });
  el('main', { id: 'view' });
  el('section', { id: 'review' }).hidden = true;
  const dock = el('div', { id: 'dock' });
  dock.hidden = true;
  el('button', { id: 'dock-secondary' }, dock).hidden = true;
  el('button', { id: 'dock-primary' }, dock);
  el('div', { id: 'sheet-backdrop' }).hidden = true;
  el('div', { id: 'sheet' }).hidden = true;

  const navigatorObj = { onLine: true };
  if (opts.webShare) {
    navigatorObj.canShare = (data) => !!(data && Array.isArray(data.files) && data.files.length > 0);
    navigatorObj.share = async (data) => {
      if (opts.webShareAbort) {
        const err = new Error('User cancelled');
        err.name = 'AbortError';
        throw err;
      }
      if (opts.webShareError) throw new Error('Share failed');
      sharedPayloads.push(data);
    };
  }

  let nextObjUrl = 1;
  const urlApi = {
    createObjectURL(blob) { return `blob:shape-test/${nextObjUrl++}?size=${blob.size}`; },
    revokeObjectURL(u) { revokedUrls.push(u); },
  };

  const fetchImpl = async (url, init) => {
    calls.push({ url, method: (init && init.method) || 'GET', body: init && init.body });
    return opts.fetch(url, init);
  };

  const ctx = {
    document: doc,
    Element: FakeElement,
    URLSearchParams,
    URL: urlApi,
    Blob,
    File,
    Uint8Array,
    Buffer,
    AbortController,
    location: { hash: '', search: '' },
    localStorage: storage,
    sessionStorage,
    navigator: navigatorObj,
    fetch: fetchImpl,
    XMLHttpRequest: function XMLHttpRequest() { calls.push({ url: 'xhr' }); },
    createImageBitmap: opts.createImageBitmap,
    Image: opts.Image,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { at: now + (ms || 0), fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    scrollTo() {},
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    confirm: () => true,
    console,
    ShapeCore: C,
    __shapeNow: () => now,
    addEventListener() {},
  };
  doc.defaultView = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(PHASE5, ctx, { filename: 'phase5-ui.js' });
  vm.runInContext(PHASE6, ctx, { filename: 'phase6-ui.js' });
  vm.runInContext(SHARE_SRC, ctx, { filename: 'share-card.js' });
  vm.runInContext(APP, ctx, { filename: 'app.js' });

  return {
    doc,
    ctx,
    calls,
    downloads,
    revokedUrls,
    sharedPayloads,
    canvasInstances,
    view: doc.getElementById('view'),
    review: doc.getElementById('review'),
    say: () => doc.getElementById('say').textContent,
    tick(ms) {
      now += ms;
      for (const [id, t] of [...timers.entries()]) {
        if (t.at <= now) { timers.delete(id); t.fn(); }
      }
    },
  };
}

// -----------------------------------------------------------------------------
// 1. Pure builders & strict privacy tests
// -----------------------------------------------------------------------------

test('buildWorkoutCardModel formats title, muscles, tabular metrics and strips private metrics', () => {
  const model = ShareCard.buildWorkoutCardModel({
    session: 'Upper A',
    date: '2026-12-06',
    muscleGroups: ['Peito', 'Costas', 'Peito', 'Ombros'],
    exercises: [
      { name: 'Supino Reto', muscleGroup: 'Peito', work: [{ kg: 100, reps: 8 }, { kg: 102.5, reps: 6 }] },
      { name: 'Remada Curvada', muscleGroup: 'Costas', work: [{ kg: 80, reps: 10 }] },
    ],
    prCount: 2,
    streakDays: 12,
    handle: 'luan',
    // Sensitive fields that MUST NEVER appear anywhere in the card model
    weightKg: 78.4,
    bodyWeight: 78.4,
    waistCm: 82.5,
    bodyFat: 14.2,
    kcal: 2450,
    protein: 165,
    highlight: 'Peso 78.4 kg e 2450 kcal hoje',
  });

  assert.equal(model.kind, 'workout');
  assert.equal(model.eyebrowLeft, 'SHAPE · SHAPING');
  assert.equal(model.eyebrowRight, '06 DEZ 2026');
  assert.equal(model.title, 'Upper A feito.');
  assert.equal(model.subtitle, 'Peito · Costas · Ombros');
  assert.deepEqual(model.metrics, [
    { label: 'SÉRIES VÁLIDAS', value: '3', accent: true },
    { label: 'NOVOS RECORDES', value: '2 PRs', accent: false },
    { label: 'SEQUÊNCIA', value: '12d', accent: false },
  ]);
  assert.equal(model.footerLeft, '@luan');
  assert.equal(model.footerRight, 'Shape');

  const serialized = JSON.stringify(model);
  for (const forbidden of ['78.4', '78,4', '82.5', '14.2', '2450', '165', '100', '102.5', 'kcal', 'kg', 'cm']) {
    assert.ok(!serialized.toLowerCase().includes(forbidden.toLowerCase()),
      `Workout card model leaked forbidden private data "${forbidden}": ${serialized}`);
  }
});

test('buildWorkoutCardModel falls back cleanly when prCount=0 and no streakDays', () => {
  const model = ShareCard.buildWorkoutCardModel({
    session: 'Lower B',
    date: '2026-12-06',
    validSets: 14,
    exercisesCount: 5,
    complete: true,
    displayName: 'Luan Lourenço',
  });
  assert.equal(model.subtitle, 'Treino registrado');
  assert.deepEqual(model.metrics, [
    { label: 'SÉRIES VÁLIDAS', value: '14', accent: true },
    { label: 'EXERCÍCIOS', value: '5', accent: false },
    { label: 'CONCLUÍDO', value: '100%', accent: false },
  ]);
  assert.equal(model.highlight, 'Mais um tijolo na constância.');
  assert.equal(model.footerLeft, 'Luan Lourenço');
});

test('buildStreakCardModel supports League mode (#1 leader and non-leader) without private data', () => {
  const leader = ShareCard.buildStreakCardModel({
    source: 'league',
    leagueName: 'Turma da Manhã',
    month: '2026-12',
    rank: 1,
    points: 420,
    workoutsCount: 16,
    handle: 'luan',
    weightKg: 79.1,
    kcal: 2200,
  });
  assert.equal(leader.title, 'Líder da liga.');
  assert.equal(leader.subtitle, 'Turma da Manhã · Dezembro 2026');
  assert.equal(leader.eyebrowRight, 'DEZEMBRO 2026');
  assert.deepEqual(leader.metrics, [
    { label: 'POSIÇÃO', value: '#1', accent: true },
    { label: 'PONTOS', value: '420', accent: false },
    { label: 'TREINOS', value: '16', accent: false },
  ]);
  assert.ok(!JSON.stringify(leader).includes('79.1'));
  assert.ok(!JSON.stringify(leader).includes('2200'));

  const runnerUp = ShareCard.buildStreakCardModel({
    source: 'league',
    leagueName: 'Clube 6h',
    month: '2026-11',
    rank: 2,
    points: 310,
    activeDays: 19,
    pointsToNext: 35,
    handle: 'ana',
  });
  assert.equal(runnerUp.title, '#2 na Liga.');
  assert.equal(runnerUp.metrics[2].label, 'DIAS ATIVOS');
  assert.equal(runnerUp.metrics[2].value, '19d');
  assert.match(runnerUp.highlight, /35 pts/);
});

test('buildStreakCardModel supports Progress mode and strips weightSeries, measuresSeries, kcal and bestKg', () => {
  const model = ShareCard.buildStreakCardModel({
    source: 'progress',
    weeks: 8,
    date: '2026-12-06',
    streak: { currentDays: 9, bestDays: 14, activeToday: true },
    heatmap: [
      { date: '2026-12-01', level: 3 },
      { date: '2026-12-02', level: 0 },
      { date: '2026-12-03', level: 2 },
    ],
    weeklyConsistency: [
      { weekStart: '2026-11-30', workouts: 4, kcalAvg: 2380, proteinAvg: 155, waterAvgL: 3.1 },
      { weekStart: '2026-11-23', workouts: 5, kcalAvg: 2410, proteinAvg: 160, waterAvgL: 2.9 },
    ],
    weightSeries: [
      { date: '2026-11-23', weightKg: 81.2 },
      { date: '2026-12-06', weightKg: 79.8 },
    ],
    measuresSeries: [
      { date: '2026-11-23', waistCm: 86.5 },
      { date: '2026-12-06', waistCm: 84.0 },
    ],
    prs: [
      { exercise: 'Supino Reto', bestKg: 110, bestReps: 5, bestE1rm: 128.3 },
      { exercise: 'Agachamento', bestKg: 140, bestReps: 5, bestE1rm: 163.3 },
    ],
    handle: 'luan',
  });

  assert.equal(model.source, 'progress');
  assert.equal(model.title, '9 treinos no ciclo.');
  assert.deepEqual(model.metrics, [
    { label: 'TREINOS', value: '9', accent: true },
    { label: 'ATIVOS', value: '2d', accent: false },
    { label: 'PRs', value: '2', accent: false },
  ]);

  const serialized = JSON.stringify(model);
  for (const forbidden of ['81.2', '79.8', '86.5', '84.0', '2380', '2410', '155', '160', '110', '128.3', '140', '163.3', 'kg', 'cm', 'kcal']) {
    assert.ok(!serialized.toLowerCase().includes(forbidden.toLowerCase()),
      `Progress card model leaked forbidden private data "${forbidden}": ${serialized}`);
  }
});

// -----------------------------------------------------------------------------
// 2. Canvas 2D rendering tests (story/feed, dark/light, Shaping mascot, no-2d fallback)
// -----------------------------------------------------------------------------

test('renderCardToCanvas draws 1080x1920 and 1080x1350 in dark & light themes with Shaping mascot', () => {
  const model = ShareCard.buildWorkoutCardModel({
    session: 'Push A',
    date: '2026-12-06',
    muscleGroups: ['Peito', 'Tríceps'],
    validSets: 16,
    prCount: 1,
    streakDays: 7,
    handle: 'luan',
    weightKg: 80.5,
  });

  const storyCanvas = makeMockCanvas();
  const rStory = ShareCard.renderCardToCanvas(storyCanvas, model, { format: 'story', theme: 'dark' });
  assert.equal(rStory.ok, true);
  assert.equal(storyCanvas.width, 1080);
  assert.equal(storyCanvas.height, 1920);
  // Background dark Ember
  assert.equal(storyCanvas.ops.find((o) => o.op === 'fillRect').fillStyle, '#0B0A09');
  // Radial gradients: top-right glow + Shaping orb
  const gradients = storyCanvas.ops.filter((o) => o.op === 'createRadialGradient');
  assert.ok(gradients.length >= 2, 'expected radial glow + Shaping orb gradient');
  // Arcs for Shaping ring, progress arc, orb, eyes, smile
  const arcs = storyCanvas.ops.filter((o) => o.op === 'arc');
  assert.ok(arcs.length >= 6, 'expected Shaping mascot arcs');
  // Rendered texts include title, metrics, footer, and NEVER private data
  const joinedText = storyCanvas.texts.join(' | ');
  assert.match(joinedText, /SHAPE · SHAPING/);
  assert.match(joinedText, /06 DEZ 2026/);
  assert.match(joinedText, /Push A feito\./);
  assert.match(joinedText, /16/);
  assert.match(joinedText, /1 PR/);
  assert.match(joinedText, /@luan/);
  assert.ok(storyCanvas.texts.includes('Shape'), 'footer brand is "Shape"');
  assert.doesNotMatch(joinedText, /shape\.app/);
  assert.ok(!joinedText.includes('80.5'), 'rendered canvas text must never leak weightKg');

  const feedCanvas = makeMockCanvas();
  const rFeed = ShareCard.renderCardToCanvas(feedCanvas, model, { format: 'feed', theme: 'light' });
  assert.equal(rFeed.ok, true);
  assert.equal(feedCanvas.width, 1080);
  assert.equal(feedCanvas.height, 1350);
  assert.equal(feedCanvas.ops.find((o) => o.op === 'fillRect').fillStyle, '#F6F3EE');
});

test('renderCardToCanvas degrades gracefully when getContext("2d") returns null', () => {
  const brokenCanvas = makeMockCanvas({ noContext: true });
  const res = ShareCard.renderCardToCanvas(brokenCanvas, ShareCard.buildWorkoutCardModel({ session: 'Treino A' }));
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_2d_context');
});

// -----------------------------------------------------------------------------
// 3. Export tests: Web Share, AbortError silent cancel, download fallback, toBlob fallback
// -----------------------------------------------------------------------------

test('canvasToPngBlob falls back to toDataURL when toBlob returns null', async () => {
  const canvas = makeMockCanvas({ failToBlob: true });
  const blob = await ShareCard.canvasToPngBlob(canvas);
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, 'image/png');
  assert.ok(blob.size > 0);
});

test('shareOrDownloadPng uses Web Share API when supported, handles AbortError silently, and falls back to download', async () => {
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

  // 1) Web Share success
  const shared = [];
  const resShared = await ShareCard.shareOrDownloadPng(blob, 'shape-treino.png', {
    title: 'Upper A feito.',
    navigator: {
      canShare: (d) => Array.isArray(d.files) && d.files.length === 1,
      share: async (d) => { shared.push(d); },
    },
  });
  assert.equal(resShared.status, 'shared');
  assert.equal(shared.length, 1);
  assert.equal(shared[0].files[0].name, 'shape-treino.png');

  // 2) Web Share AbortError -> silent cancel (no download triggered)
  const resCancel = await ShareCard.shareOrDownloadPng(blob, 'shape-treino.png', {
    navigator: {
      canShare: () => true,
      share: async () => {
        const e = new Error('Cancelled');
        e.name = 'AbortError';
        throw e;
      },
    },
  });
  assert.equal(resCancel.status, 'cancelled');

  // 3) Fallback to <a download> + createObjectURL + revokeObjectURL
  const env = bootShareApp({
    fetch: async () => jsonRes(404, {}),
  });
  const resDl = await env.ctx.ShapeShareCard.shareOrDownloadPng(blob, 'shape-card', {
    navigator: {},
  });
  await flush(4);
  assert.equal(resDl.status, 'downloaded');
  assert.equal(resDl.filename, 'shape-card.png');
  assert.equal(env.downloads.length, 1);
  assert.equal(env.downloads[0].download, 'shape-card.png');
  assert.equal(env.revokedUrls.length, 1);
  assert.equal(env.revokedUrls[0], env.downloads[0].href);
});

// -----------------------------------------------------------------------------
// 4. End-to-end UI integration: app.js, phase5-ui.js, phase6-ui.js, a11y, logout, XSS
// -----------------------------------------------------------------------------

test('Integration: Workout review & saved result share card, toggle format/theme, Escape & focus restore, Shaping reaction', async () => {
  const env = bootShareApp({
    webShare: true,
    fetch: async (url, init) => {
      if (url.endsWith('/capabilities')) return jsonRes(200, SQLITE_CAPS);
      if (url.endsWith('/catalog')) return jsonRes(200, { account: 'luan', catalog: Object.assign({}, SAMPLE, { today: '2026-12-06' }) });
      if (url.endsWith('/profile')) return jsonRes(404, { error: 'not_found' });
      if (url.endsWith('/workouts') && init && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      return jsonRes(200, {});
    },
  });
  await flush(20);

  // Fill one valid set on the first workout card (kg + reps) and go to review
  const stepInputs = env.view.querySelectorAll('input.step-input');
  assert.ok(stepInputs.length >= 2, 'expected workout set inputs');
  stepInputs[0].value = '80';
  stepInputs[0].dispatchEvent({ type: 'input' });
  stepInputs[1].value = '10';
  stepInputs[1].dispatchEvent({ type: 'input' });

  // Open review via dock-primary
  const dockPrimary = env.doc.getElementById('dock-primary');
  dockPrimary.click();
  env.tick(400);
  await flush(10);

  const reviewShareBtn = env.review.querySelector('#btn-share-workout-card');
  assert.ok(reviewShareBtn, 'expected #btn-share-workout-card in standalone workout review');
  reviewShareBtn.focus();
  reviewShareBtn.click();
  await flush(6);

  const modal = env.doc.getElementById('share-card-modal');
  assert.ok(modal, 'expected share card modal to open');
  assert.equal(modal.getAttribute('role'), 'dialog');
  assert.equal(modal.getAttribute('aria-modal'), 'true');
  assert.equal(env.ctx.ShapeShareCard.isOpen(), true);

  // Check initial canvas dimensions (Stories 9:16 -> 1080x1920)
  const canvasEl = env.doc.getElementById('sc-canvas');
  assert.equal(canvasEl.width, 1080);
  assert.equal(canvasEl.height, 1920);

  // Toggle format to Feed 4:5 -> 1080x1350
  env.doc.getElementById('sc-fmt-feed').click();
  assert.equal(canvasEl.width, 1080);
  assert.equal(canvasEl.height, 1350);
  assert.equal(env.doc.getElementById('sc-fmt-feed').getAttribute('aria-pressed'), 'true');

  // Toggle theme to Stone Claro
  env.doc.getElementById('sc-theme-light').click();
  assert.equal(env.doc.getElementById('sc-theme-light').getAttribute('aria-pressed'), 'true');
  const lastBgFill = canvasEl._mockCanvas.ops.filter((o) => o.op === 'fillRect' && o.w === 1080 && o.h === 1350);
  assert.ok(lastBgFill.some((o) => o.fillStyle === '#F6F3EE'), 'expected Stone Claro background');

  // Share PNG -> Web Share + Shaping celebrates
  await flush(4); // the button enables once the redrawn card is encoded
  env.doc.getElementById('sc-share-primary').click();
  await flush(10);
  assert.equal(env.sharedPayloads.length, 1);
  assert.equal(env.doc.getElementById('sc-status').textContent, 'Card compartilhado!');
  assert.match(env.say(), /Card pronto/);

  // Close with Escape -> restores focus to trigger button
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(env.doc.getElementById('share-card-modal'), null);
  assert.equal(env.ctx.ShapeShareCard.isOpen(), false);
  assert.equal(env.doc.activeElement, reviewShareBtn, 'expected focus restored to trigger element');

  // Now submit workout -> verify #btn-share-workout-card also appears on saved result screen
  env.doc.getElementById('dock-primary').click();
  await flush(20);
  const savedShareBtn = env.view.querySelector('#btn-share-workout-card');
  assert.ok(savedShareBtn, 'expected #btn-share-workout-card after workout saved');
  savedShareBtn.click();
  await flush(6);
  assert.ok(env.doc.getElementById('share-card-modal'), 'modal opens from saved workout screen');
});

test('Integration: Progress screen share button (#p5-share-progress-card) never leaks body weight/waist', async () => {
  const env = bootShareApp({
    fetch: async (url) => {
      if (url.endsWith('/capabilities')) return jsonRes(200, SQLITE_CAPS);
      if (url.endsWith('/catalog')) return jsonRes(200, { account: 'luan', catalog: Object.assign({}, SAMPLE, { today: '2026-12-06' }) });
      if (url.endsWith('/profile')) return jsonRes(404, { error: 'not_found' });
      if (url.includes('/progress')) {
        return jsonRes(200, {
          streak: { currentDays: 6, bestDays: 10, activeToday: true },
          heatmap: [{ date: '2026-12-06', level: 3 }, { date: '2026-12-05', level: 2 }],
          weeklyConsistency: [{ weekStart: '2026-11-30', workouts: 4, kcalAvg: 2550, proteinAvg: 170, waterAvgL: 3 }],
          weightSeries: [{ date: '2026-11-30', weightKg: 82.7 }, { date: '2026-12-06', weightKg: 81.9 }],
          measuresSeries: [{ date: '2026-11-30', waistCm: 88.4 }, { date: '2026-12-06', waistCm: 87.2 }],
          prs: [{ exercise: 'Supino', bestKg: 105, bestReps: 6, bestE1rm: 126 }],
        });
      }
      return jsonRes(200, {});
    },
  });
  await flush(20);

  // Open Progress screen via session controls button
  const progBtn = env.doc.querySelectorAll('button').find((b) => b.textContent.trim() === 'Progresso');
  assert.ok(progBtn, 'expected Progresso navigation button');
  progBtn.click();
  await flush(20);

  const shareBtn = env.view.querySelector('#p5-share-progress-card');
  assert.ok(shareBtn, 'expected #p5-share-progress-card in Progress header');
  shareBtn.click();
  await flush(6);

  const canvasEl = env.doc.getElementById('sc-canvas');
  assert.ok(canvasEl, 'expected canvas in share modal');
  const rendered = canvasEl._mockCanvas.texts.join(' | ');
  assert.match(rendered, /4 treinos no ciclo\./);
  for (const secret of ['82.7', '81.9', '88.4', '87.2', '2550', '170', '105', '126']) {
    assert.ok(!rendered.includes(secret), `Progress share card leaked secret "${secret}"`);
  }
});

test('Integration: League detail share button (#p6-share-league-card), XSS safety and auto-close on logout', async () => {
  const xssName = '<img src=x onerror=alert(1)> Liga';
  const env = bootShareApp({
    fetch: async (url) => {
      if (url.endsWith('/capabilities')) return jsonRes(200, SQLITE_CAPS);
      if (url.endsWith('/catalog')) return jsonRes(200, { account: 'luan', catalog: Object.assign({}, SAMPLE, { today: '2026-12-06' }) });
      if (url.endsWith('/profile')) return jsonRes(404, { error: 'not_found' });
      if (url.endsWith('/leagues')) {
        return jsonRes(200, {
          leagues: [{ id: 'lg-1', name: xssName, memberCount: 2, myRank: 1, myPoints: 250 }],
        });
      }
      if (url.includes('/leagues/lg-1')) {
        return jsonRes(200, {
          league: { id: 'lg-1', name: xssName, role: 'owner', inviteCode: 'ABCD1234' },
          season: { month: '2026-12', endDate: '2026-12-31' },
          leaderboard: [
            { slug: 'luan', displayName: '<b>Luan</b>', rank: 1, totalPoints: 250, workoutsCount: 10, prCount: 2, isMe: true },
            { slug: 'bia', displayName: 'Bia', rank: 2, totalPoints: 180, workoutsCount: 7, prCount: 1, isMe: false },
          ],
        });
      }
      if (url.endsWith('/logout')) return jsonRes(200, { ok: true });
      return jsonRes(200, {});
    },
  });
  await flush(20);

  // Open Leagues -> open detail
  const leaguesBtn = env.doc.getElementById('btn-leagues') || env.doc.querySelectorAll('button').find((b) => b.textContent.trim() === 'Ligas');
  assert.ok(leaguesBtn, 'expected Ligas navigation button');
  leaguesBtn.click();
  await flush(20);

  const leagueRow = env.view.querySelector('.p6-league-row-btn');
  assert.ok(leagueRow, 'expected league row');
  leagueRow.click();
  await flush(20);

  const shareLeagueBtn = env.view.querySelector('#p6-share-league-card');
  assert.ok(shareLeagueBtn, 'expected #p6-share-league-card in League detail footer');
  shareLeagueBtn.click();
  await flush(6);

  const modal = env.doc.getElementById('share-card-modal');
  assert.ok(modal, 'expected modal open from League detail');
  // Strict XSS check: no <img> or <b> tags injected in modal DOM
  assert.equal(modal.querySelectorAll('img').length, 0, 'XSS <img> must never be created in modal');
  assert.equal(modal.querySelectorAll('b').length, 0, 'XSS <b> must never be created in modal');

  const canvasEl = env.doc.getElementById('sc-canvas');
  const rendered = canvasEl._mockCanvas.texts.join(' | ');
  assert.match(rendered, /Líder da liga\./);
  assert.match(rendered, /250/);
  assert.match(rendered, /DEZEMBRO 2026/);

  // Logout MUST close the share modal immediately (session isolation)
  const logoutBtn = env.doc.querySelectorAll('button').find((b) => b.textContent.trim() === 'Sair');
  assert.ok(logoutBtn, 'expected Sair button');
  logoutBtn.click();
  await flush(16);
  assert.equal(env.ctx.ShapeShareCard.isOpen(), false, 'share modal must close on logout');
  assert.equal(env.doc.getElementById('share-card-modal'), null, 'share modal DOM must be removed on logout');
});

test('Graceful degradation in modal when canvas 2D context is unavailable', () => {
  const env = bootShareApp({
    noCanvasContext: true,
    fetch: async () => jsonRes(404, {}),
  });
  const model = env.ctx.ShapeShareCard.buildWorkoutCardModel({ session: 'Treino A', validSets: 10 });
  env.ctx.ShapeShareCard.openShareModal(model);
  const fallback = env.doc.getElementById('sc-fallback-msg');
  const primary = env.doc.getElementById('sc-share-primary');
  assert.equal(fallback.hidden, false, 'fallback message should be visible without 2d context');
  assert.equal(primary.disabled, true, 'export button should be disabled without 2d context');
  env.ctx.ShapeShareCard.closeShareModal();
});

test('Strict privacy blocks free-text league/session/handle/filename/share metadata leaks', async () => {
  const leagueModel = ShareCard.buildStreakCardModel({
    source: 'league',
    leagueName: 'BF 20% | proteína 150 g',
    month: '2026-12',
    rank: 1,
    points: 300,
    workoutsCount: 12,
    handle: 'luan_80kg',
    displayName: 'Peso 78',
  });
  assert.equal(leagueModel.subtitle, 'Liga mensal · Dezembro 2026');
  assert.equal(leagueModel.footerLeft, '@shape');
  assert.equal(leagueModel.filename, 'shape-liga-2026-12.png');
  assert.equal(leagueModel.shareTitle, 'Shape · Card da liga');
  const leagueCanvas = makeMockCanvas();
  const lr = ShareCard.renderCardToCanvas(leagueCanvas, leagueModel);
  assert.equal(lr.ok, true);
  const leagueRendered = leagueCanvas.texts.join(' | ');
  for (const leaked of ['BF', '20%', 'proteína', '150', '80kg', '78']) {
    assert.ok(!leagueRendered.toLowerCase().includes(leaked.toLowerCase()),
      `League PNG leaked "${leaked}": ${leagueRendered}`);
  }

  const workoutModel = ShareCard.buildWorkoutCardModel({
    session: 'Supino 80 kg',
    validSets: 12,
    exercisesCount: 4,
    handle: 'kcal2200',
  });
  assert.equal(workoutModel.title, 'Treino feito.');
  assert.equal(workoutModel.footerLeft, '@shape');
  assert.equal(workoutModel.filename, 'shape-treino-card.png');
  assert.equal(workoutModel.shareTitle, 'Shape · Card de treino');

  const shared = [];
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  await ShareCard.shareOrDownloadPng(blob, 'supino-80-kg.png', {
    title: 'Supino 80 kg',
    text: 'BF 20% | proteína 150 g',
    navigator: {
      canShare: () => true,
      share: async (d) => { shared.push(d); },
    },
  });
  assert.equal(shared.length, 1);
  assert.equal(shared[0].files[0].name, 'shape-card.png');
  assert.equal(shared[0].title, 'Shape');
  assert.equal(shared[0].text, undefined);

  // Fullwidth & compatibility Unicode variants (NFKC folding)
  const fwWorkout = ShareCard.buildWorkoutCardModel({
    session: 'Supino ８０ｋｇ',
    validSets: 10,
    exercisesCount: 3,
    handle: '@atleta_８０ｋｇ',
  });
  assert.equal(fwWorkout.title, 'Treino feito.');
  assert.equal(fwWorkout.footerLeft, '@shape');
  const fwCanvas = makeMockCanvas();
  assert.equal(ShareCard.renderCardToCanvas(fwCanvas, fwWorkout).ok, true);
  const fwRendered = fwCanvas.texts.join(' | ');
  assert.ok(!fwRendered.includes('８０'), `Canvas leaked fullwidth load: ${fwRendered}`);
  assert.ok(!fwRendered.includes('ｋｇ'), `Canvas leaked fullwidth unit: ${fwRendered}`);

  const fwLeague = ShareCard.buildStreakCardModel({
    source: 'league',
    leagueName: 'ＢＦ ２０％ · 2200 ㎉',
    month: '2026-12',
    rank: 2,
    points: 180,
    workoutsCount: 6,
    handle: 'luan',
  });
  assert.equal(fwLeague.subtitle, 'Liga mensal · Dezembro 2026');

  const fwShared = [];
  await ShareCard.shareOrDownloadPng(blob, 'supino-８０ｋｇ.png', {
    title: 'Supino ８０ｋｇ',
    text: '@atleta_８０ｋｇ',
    navigator: {
      canShare: () => true,
      share: async (d) => { fwShared.push(d); },
    },
  });
  assert.equal(fwShared.length, 1);
  assert.equal(fwShared[0].files[0].name, 'shape-card.png');
  assert.equal(fwShared[0].title, 'Shape');
  assert.equal(fwShared[0].text, undefined);
});

test('Stale Web Share rejection after modal close or logout never triggers fallback download', async () => {
  let rejectShare;
  const env = bootShareApp({
    fetch: async () => jsonRes(404, {}),
  });
  const pendingNav = {
    canShare: () => true,
    share: () => new Promise((_, reject) => { rejectShare = reject; }),
  };
  const model = env.ctx.ShapeShareCard.buildWorkoutCardModel({
    session: 'Push A',
    date: '2026-12-06',
    validSets: 12,
    exercisesCount: 4,
    handle: 'luan',
  });
  await flush(20); // app boot closes any modal while it locks the session
  env.ctx.ShapeShareCard.openShareModal(model, { navigator: pendingNav });
  await flush(4); // the share button enables once the image is encoded
  env.doc.getElementById('sc-share-primary').click();
  await flush(6);
  assert.equal(typeof rejectShare, 'function', 'expected pending navigator.share call');

  // Close modal / reset session before Web Share rejects
  env.ctx.ShapeShareCard.reset();
  rejectShare(new Error('Network/share failure after close'));
  await flush(10);

  assert.equal(env.downloads.length, 0, 'fallback download must NOT fire after modal closed/reset');
  assert.equal(env.revokedUrls.length, 0, 'no object URL should be created for stale export');
});

test('Invalid, empty, or malformed models (metrics: [null], 0-set workout) are rejected safely before opening modal', () => {
  const emptyWorkout = ShareCard.buildWorkoutCardModel({});
  assert.equal(emptyWorkout.exportable, false);
  assert.ok(!JSON.stringify(emptyWorkout).includes('100%'), '0-set workout must not claim 100% complete');

  const canvas = makeMockCanvas();
  assert.equal(ShareCard.renderCardToCanvas(canvas, null).ok, false);
  assert.equal(ShareCard.renderCardToCanvas(canvas, emptyWorkout).ok, false);
  assert.equal(ShareCard.renderCardToCanvas(canvas, { title: 'Teste', metrics: [null] }).ok, false);

  // Mixed array with null + valid metric safely skips null without throwing
  const partialRes = ShareCard.renderCardToCanvas(canvas, {
    title: 'Treino feito.',
    metrics: [null, { label: 'SÉRIES VÁLIDAS', value: '8', accent: true }],
  });
  assert.equal(partialRes.ok, true);

  // openShareModal rejects invalid/incomplete models BEFORE attaching DOM or breaking focus
  const env = bootShareApp({ fetch: async () => jsonRes(404, {}) });
  assert.equal(env.ctx.ShapeShareCard.openShareModal(null), null);
  assert.equal(env.ctx.ShapeShareCard.openShareModal(emptyWorkout), null);
  assert.equal(env.ctx.ShapeShareCard.openShareModal({ title: 'Teste', metrics: [null] }), null);
  assert.equal(env.doc.getElementById('share-card-modal'), null, 'no modal attached for invalid model');
  assert.equal(env.ctx.ShapeShareCard.isOpen(), false);
});

// -----------------------------------------------------------------------------
// 5. PR 3B · Ember Share Card 2.0: local photo background
// -----------------------------------------------------------------------------

const PHOTO_MODEL_INPUT = {
  session: 'Push A',
  date: '2026-12-06',
  muscleGroups: ['Peito', 'Tríceps'],
  validSets: 16,
  prCount: 1,
  streakDays: 7,
  handle: 'luan',
};

function opsDigest(ops) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(ops)).digest('hex');
}

function makeBitmap(width, height) {
  const bmp = { width, height, closed: 0, close() { bmp.closed += 1; } };
  return bmp;
}

async function bootPhotoModal(opts = {}) {
  const bitmaps = [];
  const sizes = (opts.sizes || []).slice();
  const env = bootShareApp(Object.assign({
    fetch: async () => jsonRes(404, {}),
    createImageBitmap: async () => {
      const [w, h] = sizes.shift() || [2000, 1500];
      const bmp = makeBitmap(w, h);
      bitmaps.push(bmp);
      return bmp;
    },
  }, opts));
  const SC = env.ctx.ShapeShareCard;
  await flush(20); // app boot closes any modal while it locks the session
  const model = opts.model || SC.buildWorkoutCardModel(PHOTO_MODEL_INPUT);
  SC.openShareModal(model, opts.modalOpts);
  const byId = (id) => env.doc.getElementById(id);
  const canvas = byId('sc-canvas');
  const mc = canvas._mockCanvas;
  return {
    env,
    SC,
    bitmaps,
    byId,
    canvas,
    mc,
    async pick(file) {
      const input = byId('sc-photo-input');
      input.files = [file || new File([new Uint8Array([1, 2, 3])], 'foto.heic', { type: 'image/heic' })];
      input.dispatchEvent({ type: 'change' });
      await flush(8);
    },
    lastDraw: () => mc.ops.filter((o) => o.op === 'drawImage').pop(),
  };
}

test('Without photo the drawing sequence is identical to the previous release (only the footer brand changed)', () => {
  const model = ShareCard.buildWorkoutCardModel(PHOTO_MODEL_INPUT);
  const story = makeMockCanvas();
  ShareCard.renderCardToCanvas(story, model, { format: 'story', theme: 'dark' });
  assert.equal(opsDigest(story.ops), 'c89ee06795ebbbd91843718db1cce251f746f66aec75cb3d8e63bde60bde567d');
  const feed = makeMockCanvas();
  ShareCard.renderCardToCanvas(feed, model, { format: 'feed', theme: 'light', photo: null });
  assert.equal(opsDigest(feed.ops), 'b72e67a8f30148672352ef658b3ddfe15bf10810469647b38c099cad5192d7fd');
});

test('With photo: layers are photo -> #0B0A09 scrim -> texts -> Shaping -> "Shape" footer, in dark photo palette', () => {
  for (const [format, height] of [['story', 1920], ['feed', 1350]]) {
    const bitmap = makeBitmap(2000, 1500);
    const canvas = makeMockCanvas();
    const res = ShareCard.renderCardToCanvas(canvas, ShareCard.buildWorkoutCardModel(PHOTO_MODEL_INPUT), {
      format, theme: 'light', photo: { background: bitmap },
    });
    assert.equal(res.ok, true);
    assert.equal(res.theme, 'dark', 'light theme is unavailable with a photo');

    const ops = canvas.ops;
    const iPhoto = ops.findIndex((o) => o.op === 'drawImage');
    const iScrim = ops.findIndex((o) => o.op === 'createLinearGradient');
    const iScrimFill = ops.findIndex((o, i) => i > iScrim && o.op === 'fillRect' && o.w === 1080 && o.h === height);
    const textIdx = ops.map((o, i) => (o.op === 'fillText' ? i : -1)).filter((i) => i >= 0);
    const iMascot = ops.findIndex((o) => o.op === 'arc');
    const iBrand = ops.findIndex((o) => o.op === 'fillText' && o.text === 'Shape');
    const bodyTexts = textIdx.filter((i) => i < iMascot);
    const footerTexts = textIdx.filter((i) => i > iMascot);

    assert.ok(iPhoto >= 0 && iPhoto < iScrim && iScrimFill > iScrim, 'photo then scrim');
    assert.ok(bodyTexts.length >= 8 && bodyTexts[0] > iScrimFill, 'texts above the scrim');
    assert.deepEqual(footerTexts.map((i) => ops[i].text), ['@luan', 'Shape'], 'only the footer comes after Shaping');
    assert.equal(iBrand, textIdx[textIdx.length - 1]);

    // cover framing: fills the whole card, centred by default
    const draw = ops[iPhoto];
    assert.equal(draw.image, bitmap);
    assert.ok(draw.w >= 1080 && draw.h >= height - 0.001);
    assert.ok(Math.abs(draw.x - (1080 - draw.w) / 2) < 0.001);
    assert.ok(Math.abs(draw.y - (height - draw.h) / 2) < 0.001);

    // scrim alpha >= 0.72 on every pixel row that carries text; the open middle never below 0.25
    const stops = ops[iScrim].stops.map(([at, color]) => {
      const m = /^rgba\(11, 10, 9, ([0-9.]+)\)$/.exec(color);
      assert.ok(m, 'scrim must be #0B0A09, got ' + color);
      return [at * height, Number(m[1])];
    });
    const alphaAt = (y) => {
      for (let k = 1; k < stops.length; k++) {
        const [y0, a0] = stops[k - 1];
        const [y1, a1] = stops[k];
        if (y >= y0 && y <= y1) return y1 === y0 ? a1 : a0 + (a1 - a0) * ((y - y0) / (y1 - y0));
      }
      return 0;
    };
    for (const i of textIdx) {
      const o = ops[i];
      const size = Number(/(\d+)px/.exec(o.font)[1]);
      for (const y of [o.y - size, o.y, o.y + size * 0.25]) {
        assert.ok(alphaAt(y) >= 0.72 - 1e-9, format + ' "' + o.text + '" sits on alpha ' + alphaAt(y).toFixed(2));
      }
    }
    assert.ok(Math.min(...stops.map((p) => p[1])) >= 0.25);
    assert.ok(stops.some((p) => p[1] <= 0.25), 'the text-free middle opens up');

    const allowed = ['#FAF7F5', '#E7E0DA', '#FDBA74'];
    for (const i of textIdx) assert.ok(allowed.includes(ops[i].fillStyle), 'text colour ' + ops[i].fillStyle);
    const used = JSON.stringify(ops.map((o) => [o.fillStyle, o.strokeStyle]));
    assert.doesNotMatch(used, /#F97316|#A39A93/i, 'colours that fail over a photo must not be used');
  }
});

test('Photo palette passes WCAG (>= 4.5:1) over a pure white photo under #0B0A09 at alpha 0.72', () => {
  const P = ShareCard.PHOTO_PALETTE;
  assert.deepEqual(
    [P.scrim, P.scrimTextAlpha, P.text, P.secondary, P.accent],
    ['#0B0A09', 0.72, '#FAF7F5', '#E7E0DA', '#FDBA74'],
  );
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = (c) => {
    const [r, g, b] = c.map((v) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const worst = rgb(P.scrim).map((v) => v * P.scrimTextAlpha + 255 * (1 - P.scrimTextAlpha));
  const ratio = (hex) => (lum(rgb(hex)) + 0.05) / (lum(worst) + 0.05);
  assert.ok(ratio(P.text) >= 7.7, 'title/numbers ' + ratio(P.text).toFixed(2));
  assert.ok(ratio(P.secondary) >= 6.29, 'secondary ' + ratio(P.secondary).toFixed(2));
  assert.ok(ratio(P.accent) >= 4.87, 'accent ' + ratio(P.accent).toFixed(2));
});

test('PR variant says "Novo recorde · <exercise>" and the privacy guard still blocks any load', () => {
  const pr = ShareCard.buildWorkoutCardModel({ validSets: 12, prExercise: 'Supino Reto', session: 'Push A' });
  assert.equal(pr.title, 'Novo recorde · Supino Reto');
  assert.deepEqual(pr.metrics[1], { label: 'NOVOS RECORDES', value: '1 PR', accent: false });
  assert.equal(ShareCard.buildWorkoutCardModel({ validSets: 3, prExercise: 'Leg Press 45°' }).title,
    'Novo recorde · Leg Press 45°');

  for (const bad of ['Supino Reto 100 kg', 'Supino 100', 'Supino ８０ｋｇ', 'Supino 90% 1RM']) {
    const model = ShareCard.buildWorkoutCardModel({ validSets: 12, prExercise: bad });
    assert.equal(model.title, 'Novo recorde.', bad);
    const canvas = makeMockCanvas();
    ShareCard.renderCardToCanvas(canvas, model, { photo: { background: makeBitmap(800, 800) } });
    assert.doesNotMatch(canvas.texts.join(' | '), /kg|ｋｇ|Supino|90%/i);
  }
  // A hand-built model cannot smuggle a load through the renderer either
  const forged = Object.assign({}, pr, { title: 'Novo recorde · Supino 100 kg' });
  assert.equal(ShareCard.renderCardToCanvas(makeMockCanvas(), forged).ok, false);
  assert.equal(ShareCard.buildWorkoutCardModel({ prExercise: 'Supino Reto' }).exportable, false);
});

test('Modal photo flow: add/swap/remove closes bitmaps, locks the light theme, exports JPEG 0.9 and never touches the network', async () => {
  const ui = await bootPhotoModal({ webShare: true, modalOpts: { theme: 'light' } });
  const { env, byId, mc } = ui;
  await flush(8);
  const callsBefore = env.calls.length;
  const input = byId('sc-photo-input');
  assert.equal(input.getAttribute('type'), 'file');
  assert.equal(input.getAttribute('accept'), 'image/*');
  assert.equal(byId('sc-photo-add').textContent, 'Adicionar foto');
  assert.equal(byId('sc-photo-remove').hidden, true);

  await ui.pick();
  assert.equal(ui.lastDraw().image, ui.bitmaps[0]);
  assert.equal(byId('sc-photo-add').textContent, 'Trocar');
  assert.equal(byId('sc-photo-remove').hidden, false);
  assert.equal(byId('sc-theme-light').disabled, true);
  assert.equal(byId('sc-theme-light').getAttribute('aria-pressed'), 'false');
  assert.equal(byId('sc-theme-dark').getAttribute('aria-pressed'), 'true');
  assert.equal(byId('sc-theme-note').hidden, false);
  assert.deepEqual(mc.blobRequests.pop(), { mime: 'image/jpeg', quality: 0.9 });

  // Blob is pre-generated: navigator.share fires synchronously inside the tap (iOS gesture window)
  byId('sc-share-primary').click();
  assert.equal(env.sharedPayloads.length, 1);
  assert.equal(env.sharedPayloads[0].files[0].name, 'shape-treino-2026-12-06.jpg');
  assert.equal(env.sharedPayloads[0].files[0].type, 'image/jpeg');
  await flush(8);
  byId('sc-download-btn').click();
  await flush(8);
  assert.equal(env.downloads[0].download, 'shape-treino-2026-12-06.jpg');

  await ui.pick();
  assert.equal(ui.bitmaps[0].closed, 1, 'previous bitmap closed on swap');
  assert.equal(ui.bitmaps[1].closed, 0);

  byId('sc-photo-remove').click();
  await flush(8);
  assert.equal(ui.bitmaps[1].closed, 1, 'bitmap closed on remove');
  assert.equal(byId('sc-photo-add').textContent, 'Adicionar foto');
  assert.equal(byId('sc-theme-light').disabled, false);
  assert.equal(byId('sc-theme-light').getAttribute('aria-pressed'), 'true', 'theme choice restored');
  assert.equal(byId('sc-theme-note').hidden, true);
  assert.deepEqual(mc.blobRequests.pop(), { mime: 'image/png', quality: undefined });
  byId('sc-share-primary').click();
  assert.equal(env.sharedPayloads[1].files[0].name, 'shape-treino-2026-12-06.png');
  assert.equal(env.sharedPayloads[1].files[0].type, 'image/png');

  await ui.pick();
  ui.SC.closeShareModal();
  assert.equal(ui.bitmaps[2].closed, 1, 'bitmap closed with the modal');
  assert.equal(env.calls.length, callsBefore, 'the photo flow must not use fetch/XHR');
  assert.doesNotMatch(SHARE_SRC, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket/);
  assert.doesNotMatch(SHARE_SRC, /innerHTML/);
});

test('A photo that finishes decoding after the modal closed is released immediately', async () => {
  let finish;
  const bmp = makeBitmap(900, 900);
  const ui = await bootPhotoModal({ createImageBitmap: () => new Promise((resolve) => { finish = () => resolve(bmp); }) });
  await ui.pick();
  ui.SC.reset();
  finish();
  await flush(8);
  assert.equal(bmp.closed, 1);
});

test('Large photos are reduced to 2160px on the long side and the full-size bitmap is closed', async () => {
  const ui = await bootPhotoModal({ sizes: [[6000, 4000]] });
  await ui.pick();
  const source = ui.lastDraw().image;
  assert.equal(source.width, 2160);
  assert.equal(source.height, 1440);
  assert.equal(ui.bitmaps[0].closed, 1);
  ui.SC.closeShareModal();
  assert.equal(source.width, 0, 'downscaled canvas memory is released on close');
});

test('Without createImageBitmap the photo decodes through a local object URL, which is revoked', async () => {
  class FakeImage {
    set src(v) {
      this.naturalWidth = 1200;
      this.naturalHeight = 1600;
      setImmediate(() => this.onload());
      this.url = v;
    }
  }
  const ui = await bootPhotoModal({ createImageBitmap: undefined, Image: FakeImage });
  await ui.pick();
  await flush(4);
  assert.match(ui.lastDraw().image.url, /^blob:/);
  assert.deepEqual(ui.env.revokedUrls, [ui.lastDraw().image.url]);
});

test('An unreadable photo keeps the previous card and reports it', async () => {
  const ui = await bootPhotoModal({ createImageBitmap: async () => { throw new Error('bad'); } });
  await ui.pick();
  assert.equal(ui.lastDraw(), undefined);
  assert.equal(ui.byId('sc-status').textContent, 'Não consegui abrir essa foto.');
  assert.equal(ui.byId('sc-share-primary').disabled, false);
  assert.equal(ui.byId('sc-theme-light').disabled, false);
});

test('Framing: keyboard slider and pointer drag move the photo along the overflowing axis', async () => {
  const ui = await bootPhotoModal({ sizes: [[2000, 1500]] });
  const { byId, canvas } = ui;
  assert.equal(byId('sc-photo-frame').hidden, true);
  await ui.pick();
  const slider = byId('sc-photo-slider');
  assert.equal(byId('sc-photo-frame').hidden, false);
  assert.equal(slider.getAttribute('type'), 'range', 'native range input: arrows/Home/End work');
  assert.equal(slider.getAttribute('aria-label'), 'Posição horizontal da foto');
  assert.equal(slider.value, '50');

  slider.value = '0';
  slider.dispatchEvent({ type: 'input' });
  assert.equal(ui.lastDraw().x, 0);
  slider.value = '100';
  slider.dispatchEvent({ type: 'input' });
  slider.dispatchEvent({ type: 'change' });
  assert.ok(Math.abs(ui.lastDraw().x - (1080 - ui.lastDraw().w)) < 0.001);

  // Drag: finger moves right -> photo follows (preview is 270 CSS px wide for 1080 canvas px)
  canvas.clientWidth = 270;
  const before = ui.lastDraw().x;
  canvas.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 100, clientY: 100 });
  canvas.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 150, clientY: 160 });
  assert.ok(Math.abs(ui.lastDraw().x - (before + 200)) < 0.001);
  assert.equal(ui.lastDraw().y, 0, 'no zoom: the fitted axis never moves');
  canvas.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 5000, clientY: 100 });
  assert.equal(ui.lastDraw().x, 0, 'clamped: no empty edge');
  canvas.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  assert.equal(slider.value, '0');
  const count = ui.mc.ops.length;
  canvas.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 0, clientY: 0 });
  assert.equal(ui.mc.ops.length, count, 'no redraw after release');
});

test('Streak and league cards also accept a photo', async () => {
  for (const input of [{ source: 'league', rank: 1, points: 300 }, { source: 'progress', workoutsCount: 9 }]) {
    const ui = await bootPhotoModal({ model: ShareCard.buildStreakCardModel(input) });
    await ui.pick();
    assert.equal(ui.lastDraw().image, ui.bitmaps[0]);
    ui.SC.reset();
    assert.equal(ui.bitmaps[0].closed, 1);
  }
});

test('PR exercise names: load shorthands are blocked, "Peso Morto" is a legitimate name', () => {
  const build = (prExercise) => ShareCard.buildWorkoutCardModel({ validSets: 8, prExercise });
  for (const bad of ['Supino 80x5', 'Supino 100kilos', 'Supino (80k)', 'Supino 80 K', 'Supino 5x80',
    'Supino cem kilos', 'Peso Morto 140', 'Peso 8', 'Peso Morto 8 reps']) {
    assert.equal(build(bad).title, 'Novo recorde.', bad);
    const forged = Object.assign(build('Supino Reto'), { title: 'Novo recorde · ' + bad });
    assert.equal(ShareCard.renderCardToCanvas(makeMockCanvas(), forged).ok, false, 'forged ' + bad);
  }
  for (const good of ['Peso Morto', 'Peso Morto Romeno', 'Leg Press 45°', 'Supino Reto']) {
    const model = build(good);
    assert.equal(model.title, 'Novo recorde · ' + good);
    const canvas = makeMockCanvas();
    assert.equal(ShareCard.renderCardToCanvas(canvas, model).ok, true, good);
    assert.ok(canvas.texts.join(' ').includes(good.split(' ')[0]));
  }
  // The "peso" allowance is exercise-name only: other free text stays blocked
  assert.equal(ShareCard.buildWorkoutCardModel({ validSets: 8, session: 'Meu peso' }).title, 'Treino feito.');
  assert.equal(ShareCard.buildWorkoutCardModel({ validSets: 8, session: 'Supino 80x5' }).title, 'Treino feito.');
  assert.equal(ShareCard.buildWorkoutCardModel({ validSets: 8, session: 'Treino 5x5' }).title, 'Treino 5x5 feito.');
});

test('Share buttons stay disabled until the image is encoded, and come back if encoding fails', async () => {
  const ui = await bootPhotoModal({ webShare: true });
  const { env, byId, canvas } = ui;
  const primary = byId('sc-share-primary');
  const download = byId('sc-download-btn');
  await flush(6);
  assert.equal(primary.disabled, false);

  let finish;
  canvas.toBlob = (cb) => { finish = cb; };
  byId('sc-fmt-feed').click();
  assert.equal(primary.disabled, true, 'disabled while encoding');
  assert.equal(download.disabled, true);
  primary.click();
  assert.equal(env.sharedPayloads.length, 0);
  finish(new Blob([new Uint8Array([1])], { type: 'image/png' }));
  await flush(4);
  assert.equal(primary.disabled, false);
  primary.click();
  assert.equal(env.sharedPayloads.length, 1, 'shares synchronously inside the tap');
  await flush(6);

  canvas.toBlob = (cb) => cb(null);
  canvas.toDataURL = () => { throw new Error('tainted'); };
  byId('sc-fmt-story').click();
  await flush(6);
  assert.equal(primary.disabled, false, 're-enabled after failure so the user can retry');
  assert.equal(download.disabled, false);
  primary.click();
  await flush(6);
  assert.equal(byId('sc-status').textContent, 'Não foi possível exportar o card agora.');
  assert.equal(primary.disabled, false);
});

test('Slider without a "change" event still re-enables sharing on release', async () => {
  const ui = await bootPhotoModal();
  await ui.pick();
  const slider = ui.byId('sc-photo-slider');
  const primary = ui.byId('sc-share-primary');
  for (const release of ['pointerup', 'blur']) {
    slider.value = '70';
    slider.dispatchEvent({ type: 'input' });
    assert.equal(primary.disabled, true);
    slider.dispatchEvent({ type: release });
    await flush(4);
    assert.equal(primary.disabled, false, release);
  }
});

test('Initial focus reaches the share button once the image is ready', async () => {
  const env = bootShareApp({ fetch: async () => jsonRes(404, {}) });
  await flush(20);
  const SC = env.ctx.ShapeShareCard;
  SC.openShareModal(SC.buildWorkoutCardModel(PHOTO_MODEL_INPUT));
  await flush(4);
  assert.equal(env.doc.activeElement, env.doc.getElementById('sc-share-primary'));
});
