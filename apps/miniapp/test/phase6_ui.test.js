'use strict';
/** Phase 6 UI tests: 1-tap Plan Templates, Private Monthly Leagues, feature gating, sessionGen races & XSS. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, C, slide } = require('./app_harness');

const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const PHASE5 = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase5-ui.js'), 'utf8');
const SLIDE = fs.readFileSync(path.join(__dirname, '..', 'src', 'slide-confirm.js'), 'utf8');
const SEGPILL = fs.readFileSync(path.join(__dirname, '..', 'src', 'seg-pill.js'), 'utf8');
const PHASE6 = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase6-ui.js'), 'utf8');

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

const SHEET_CAPS = {
  authMode: 'single',
  features: {
    plan: false,
    progress: false,
    checkins: false,
    customFoods: false,
    planTemplates: false,
    leagues: false,
  },
};

const SAMPLE_TEMPLATES = [
  {
    id: 'upper_lower_4x',
    name: 'Upper / Lower (4x/sem)',
    level: 'Intermediário',
    daysPerWeek: 4,
    description: 'Equilíbrio entre força e hipertrofia.',
    sessions: [
      {
        name: 'Upper A',
        exercises: [
          { name: 'Supino Reto Barra', muscleGroup: 'Peito', setsTarget: 4, repsMin: 6, repsMax: 8, rirTarget: 1, restSeconds: 150 },
        ],
      },
      {
        name: 'Lower A',
        exercises: [
          { name: 'Agachamento Livre', muscleGroup: 'Quadríceps', setsTarget: 4, repsMin: 6, repsMax: 8, rirTarget: 2, restSeconds: 180 },
        ],
      },
    ],
  },
  {
    id: 'fullbody_3x',
    name: 'Full Body (3x/sem)',
    level: 'Iniciante',
    daysPerWeek: 3,
    description: 'Corpo inteiro três vezes por semana.',
    sessions: [
      {
        name: 'Full Body A',
        exercises: [
          { name: 'Leg Press 45', muscleGroup: 'Quadríceps', setsTarget: 3, repsMin: 10, repsMax: 12, rirTarget: 1, restSeconds: 120 },
        ],
      },
    ],
  },
];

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

function baseCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, overrides);
}

const findBtn = (root, text) => root.querySelectorAll('button').find((b) => b.textContent.trim() === text);

async function bootPhase6(opts = {}) {
  const calls = [];
  const copiedTexts = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  let now = opts.now ?? Date.parse('2026-04-15T15:00:00Z');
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
    const attrRe = /\[([a-z0-9_-]+)="([^"]*)"\]/gi;
    const attrs = [];
    const stripped = part.replace(attrRe, (_, k, v) => { attrs.push([k, v]); return ''; });
    const m = /^([a-z0-9-]*)((?:\.[\w-]+)*)(?:#([\w-]+))?$/i.exec(stripped);
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const classes = (el.getAttribute('class') || '').split(/\s+/);
    if (m[2] && !m[2].split('.').filter(Boolean).every((c) => classes.includes(c))) return false;
    if (m[3] && el.getAttribute('id') !== m[3]) return false;
    for (const [k, v] of attrs) {
      if (el.getAttribute(k) !== v) return false;
    }
    return true;
  }
  function matches(el, selector) {
    if (selector.includes(',')) return selector.split(',').some((s) => matches(el, s.trim()));
    const parts = selector.trim().split(/\s+/);
    if (!matchesSimple(el, parts[parts.length - 1])) return false;
    let i = parts.length - 2;
    for (let p = el.parentNode; p && i >= 0; p = p.parentNode) {
      if (p instanceof FakeElement && matchesSimple(p, parts[i])) i--;
    }
    return i < 0;
  }
  class FakeElement extends FakeNode {
    constructor(doc, tag, ns) {
      super(doc);
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns || null;
      this.attrs = {};
      this.listeners = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.hidden = false;
      this.value = '';
      this.disabled = false;
      this.checked = false;
      this.selected = false;
      const cls = () => (this.attrs.class || '').split(/\s+/).filter(Boolean);
      const set = (list) => { this.attrs.class = list.join(' '); };
      this.classList = {
        add: (...c) => set([...new Set([...cls(), ...c])]),
        remove: (...c) => set(cls().filter((x) => !c.includes(x))),
        toggle: (c, force) => {
          const on = force === undefined ? !cls().includes(c) : !!force;
          if (on) set([...new Set([...cls(), c])]); else set(cls().filter((x) => x !== c));
          return on;
        },
        contains: (c) => cls().includes(c),
      };
    }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; if (k === 'disabled') this.disabled = true; }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    set innerHTML(v) {
      this.textContent = '';
      if (typeof v === 'string' && v.trim().startsWith('<svg')) {
        this.appendChild(new FakeElement(this.ownerDocument, 'svg'));
      }
    }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    dispatchEvent(ev) {
      ev.currentTarget = this;
      if (ev.type === 'click' && typeof this.onclick === 'function') this.onclick.call(this, ev);
      if (ev.type === 'submit' && typeof this.onsubmit === 'function') this.onsubmit.call(this, ev);
      (this.listeners[ev.type] || []).slice().forEach((fn) => fn.call(this, ev));
      if (ev.bubbles && this.parentNode) this.parentNode.dispatchEvent(ev);
      return true;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', bubbles: true, target: this, preventDefault() {}, stopPropagation() { this.bubbles = false; } });
    }
    input(val) {
      this.value = String(val);
      this.dispatchEvent({ type: 'input', bubbles: true, target: this });
    }
    change(val) {
      if (val !== undefined) this.value = String(val);
      this.dispatchEvent({ type: 'change', bubbles: true, target: this });
    }
    submit() { this.dispatchEvent({ type: 'submit', bubbles: true, target: this, preventDefault() {} }); }
    focus() { this.ownerDocument.activeElement = this; }
    blur() {}
    scrollIntoView() {}
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => n.children.forEach((c) => { if (matches(c, selector)) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    replaceChildren(...nodes) {
      this.textContent = '';
      nodes.forEach((n) => this.appendChild(typeof n === 'string' ? new FakeText(this.ownerDocument, n) : n));
    }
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

  const fetchImpl = async (url, init) => {
    calls.push({
      url,
      method: (init && init.method) || 'GET',
      body: init && init.body,
      headers: (init && init.headers) || {},
    });
    return opts.fetch(url, init);
  };

  let confirmCalled = false;
  const windowListeners = {};
  const navigatorObj = { onLine: opts.online !== false };
  if (opts.clipboard !== false) {
    navigatorObj.clipboard = {
      writeText: async (text) => {
        if (typeof opts.clipboardWrite === 'function') {
          return opts.clipboardWrite(text, copiedTexts);
        }
        if (opts.clipboardReject) throw new Error('denied');
        copiedTexts.push(text);
      },
    };
  }

  const ctx = {
    document: doc,
    Element: FakeElement,
    URLSearchParams,
    AbortController,
    location: { hash: '', search: '' },
    localStorage: storage,
    sessionStorage,
    navigator: navigatorObj,
    fetch: fetchImpl,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { at: now + (ms || 0), fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    scrollTo() {},
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    confirm: () => { confirmCalled = true; return true; },
    console,
    ShapeCore: C,
    __shapeNow: () => now,
    addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
  };
  doc.defaultView = ctx;
  ctx.window = ctx;
  if (opts.shareCard) ctx.ShapeShareCard = opts.shareCard;
  vm.createContext(ctx);
  vm.runInContext(SLIDE, ctx, { filename: 'slide-confirm.js' });
  vm.runInContext(SEGPILL, ctx, { filename: 'seg-pill.js' });
  vm.runInContext(PHASE5, ctx, { filename: 'phase5-ui.js' });
  vm.runInContext(PHASE6, ctx, { filename: 'phase6-ui.js' });
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(16);

  return {
    doc,
    ctx,
    calls,
    copiedTexts,
    view: doc.getElementById('view'),
    say: () => doc.getElementById('say').textContent,
    confirmCalled: () => confirmCalled,
    announcer: () => doc.getElementById('sr-announcer'),
    runTimers: (ms) => {
      now += ms;
      for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now) { timers.delete(id); t.fn(); }
      }
    },
    setOnline: async (value) => {
      navigatorObj.onLine = value;
      (windowListeners[value ? 'online' : 'offline'] || []).forEach((fn) => fn({}));
      await flush();
    },
  };
}

test('1. Feature gating: Ligas and Fichas prontas hidden in Telegram and sheet mode, visible in sqlite', async () => {
  // Telegram Mini App mode
  const tg = await boot();
  assert.equal(tg.doc.getElementById('btn-leagues'), null);
  assert.equal(tg.doc.getElementById('btn-pick-template'), null);

  // Standalone sheet mode
  const sheet = await bootPhase6({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog({ sessions: [], plan: [], next: '', today: '2026-04-15' }) });
      if (url === '/api/capabilities') return jsonRes(200, SHEET_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(sheet.doc.getElementById('btn-leagues'), null);
  assert.equal(sheet.doc.getElementById('btn-pick-template'), null);

  // Standalone sqlite mode
  const sqlite = await bootPhase6({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog({ sessions: [], plan: [], next: '', today: '2026-04-15' }) });
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      throw new Error('unexpected ' + url);
    },
  });
  assert.ok(sqlite.doc.getElementById('btn-leagues'), 'Ligas chip visible in standalone sqlite');
  assert.ok(sqlite.doc.getElementById('btn-pick-template'), 'Escolher ficha pronta CTA visible on empty plan');
  assert.ok(sqlite.doc.getElementById('btn-build-plan'), 'Montar minha ficha CTA preserved on empty plan');
});

test('leaving templates and choosing to build starts just the exercise picker', async () => {
  const p = await bootPhase6({
    fetch: async (url, init) => {
      assert.equal(init.method, 'GET');
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan',
        catalog: baseCatalog({ sessions: [], plan: [], next: '' }) });
      if (url === '/api/plan') return jsonRes(200, {
        plan: { id: null, name: 'Minha Ficha', sessions: [] }, exercisesCatalog: [], muscleGroups: [],
      });
      if (url === '/api/plan/templates') return jsonRes(200, { templates: SAMPLE_TEMPLATES });
      return jsonRes(404, {});
    },
  });
  p.doc.getElementById('btn-pick-template').click();
  await flush();
  assert.ok(p.doc.getElementById('p6-templates-panel'));
  p.view.querySelector('.p5-back-btn').click();
  await flush();
  p.doc.getElementById('btn-build-plan').click();
  await flush();
  assert.ok(!p.doc.getElementById('p6-templates-panel'));
  assert.equal(p.doc.getElementById('btn-plan-templates').getAttribute('aria-expanded'), 'false');
  assert.ok(p.view.querySelector('.p5-picker-search'));
  assert.equal(p.view.querySelectorAll('.p5-session-card').length, 1);
});

test('2. 1-Tap Plan Templates: empty-state direct apply, non-empty 2-step confirm, and PUT /api/plan save', async () => {
  let savedPlanBody = null;
  let planMode = 'empty';

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') {
        const cat = savedPlanBody
          ? baseCatalog({ sessions: ['Full Body A'], next: 'Full Body A', plan: [{ s: 'Full Body A', e: 'Leg Press 45', g: 'Quadríceps', p: '3x10-12' }] })
          : baseCatalog({ sessions: [], plan: [], next: '' });
        return jsonRes(200, { account: 'luan', catalog: cat });
      }
      if (url === '/api/plan' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          plan: { id: 1, name: 'Minha Ficha', sessions: planMode === 'empty' ? [] : [{ name: 'Treino A', exercises: [] }] },
          exercisesCatalog: [],
          muscleGroups: ['Peito', 'Quadríceps'],
        });
      }
      if (url === '/api/plan/templates') {
        return jsonRes(200, { templates: SAMPLE_TEMPLATES });
      }
      if (url === '/api/plan' && init.method === 'PUT') {
        savedPlanBody = JSON.parse(init.body);
        return jsonRes(200, { status: 'saved', plan: savedPlanBody });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Open from empty-state CTA ("Escolher ficha pronta")
  p.doc.getElementById('btn-pick-template').click();
  await flush();
  assert.ok(p.doc.getElementById('p6-templates-panel'), 'templates panel opens directly');
  assert.match(p.view.textContent, /Upper \/ Lower \(4x\/sem\)/);
  assert.match(p.view.textContent, /4x\/sem/);

  // Expand first template and apply directly (plan is empty -> no confirm required)
  const tplToggles = p.view.querySelectorAll('.p6-tpl-toggle');
  assert.equal(tplToggles.length, 2);
  tplToggles[0].click();
  assert.match(p.view.textContent, /Upper A · Lower A/);
  findBtn(p.view, 'Usar esta ficha').click();

  assert.equal(p.confirmCalled(), false, 'never uses window.confirm');
  assert.equal(p.doc.getElementById('p6-templates-panel'), null, 'panel closes after applying');
  assert.match(p.view.textContent, /Ficha pronta carregada/);
  assert.equal(p.view.querySelectorAll('.p5-session-card').length, 2);

  // Re-open templates from editor header ("Fichas prontas") when plan already has sessions -> requires inline 2-step confirm
  p.doc.getElementById('btn-plan-templates').click();
  const toggles2 = p.view.querySelectorAll('.p6-tpl-toggle');
  toggles2[1].click();
  findBtn(p.view, 'Usar esta ficha').click();
  assert.match(p.view.textContent, /Substituir ficha em edição\?/);
  const replaceBox = p.view.querySelector('.p6-inline-confirm');
  assert.equal(replaceBox.getAttribute('role'), 'group', 'a prompt is a group, not an alert re-announced on redraw');
  assert.equal(replaceBox.getAttribute('aria-label'), 'Substituir ficha em edição?');
  assert.equal(p.confirmCalled(), false, 'inline confirm instead of window.confirm');
  findBtn(p.view, 'Confirmar').click();

  assert.equal(p.view.querySelectorAll('.p5-session-card').length, 1);
  assert.equal(p.doc.getElementById('p5-plan-name').value, 'Full Body (3x/sem)');

  // Save via PUT /api/plan
  p.doc.getElementById('p5-save-plan').click();
  await flush();
  assert.ok(savedPlanBody, 'PUT /api/plan sent');
  assert.match(savedPlanBody.id, /^[0-9a-f]{32}$/);
  assert.equal(savedPlanBody.name, 'Full Body (3x/sem)');
  assert.equal(savedPlanBody.sessions[0].name, 'Full Body A');
  assert.equal(savedPlanBody.sessions[0].exercises[0].name, 'Leg Press 45');
});

test('3. Monthly Leagues full flow: empty-state, create, copy code, join errors, breakdown, month switch, rotate, leave & delete', async () => {
  let leaguesList = [];
  let inviteCode = 'ABCD1234';
  let joinAttempt = 0;

  function makeDetail(month = '2026-04', allZero = false, manyMembers = false) {
    const lb = allZero
      ? [
        { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 0, breakdown: { workouts: 0, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 0, activeDays: 0, prCount: 0 },
      ]
      : manyMembers
        ? [
          { rank: 1, displayName: 'Ana Clara', slug: 'ana', isMe: false, role: 'member', totalPoints: 500, breakdown: { workouts: 300, nutrition: 100, water: 50, streaks: 30, prs: 20 }, workoutsCount: 12, activeDays: 20, prCount: 1 },
          { rank: 2, displayName: 'Breno', slug: 'breno', isMe: false, role: 'member', totalPoints: 450, breakdown: { workouts: 250, nutrition: 100, water: 50, streaks: 30, prs: 20 }, workoutsCount: 10, activeDays: 18, prCount: 1 },
          { rank: 3, displayName: 'Carlos', slug: 'carlos', isMe: false, role: 'member', totalPoints: 420, breakdown: { workouts: 220, nutrition: 100, water: 50, streaks: 30, prs: 20 }, workoutsCount: 9, activeDays: 17, prCount: 1 },
          { rank: 4, displayName: 'Duda', slug: 'duda', isMe: false, role: 'member', totalPoints: 390, breakdown: { workouts: 200, nutrition: 90, water: 50, streaks: 30, prs: 20 }, workoutsCount: 8, activeDays: 15, prCount: 1 },
          { rank: 5, displayName: 'Enzo', slug: 'enzo', isMe: false, role: 'member', totalPoints: 360, breakdown: { workouts: 180, nutrition: 80, water: 50, streaks: 30, prs: 20 }, workoutsCount: 7, activeDays: 14, prCount: 1 },
          { rank: 6, displayName: 'Fabi', slug: 'fabi', isMe: false, role: 'member', totalPoints: 330, breakdown: { workouts: 160, nutrition: 70, water: 50, streaks: 30, prs: 20 }, workoutsCount: 6, activeDays: 12, prCount: 1 },
          { rank: 7, displayName: 'Luan Almeida', slug: 'luan', isMe: true, role: 'owner', totalPoints: 300, breakdown: { workouts: 150, nutrition: 60, water: 40, streaks: 30, prs: 20 }, workoutsCount: 6, activeDays: 11, prCount: 1 },
        ]
        : [
          { rank: 1, displayName: 'Luan Almeida', slug: 'luan', isMe: true, role: 'owner', totalPoints: month === '2026-03' ? 210 : 385, breakdown: { workouts: 200, nutrition: 80, water: 45, streaks: 40, prs: 20 }, workoutsCount: 8, activeDays: 15, prCount: 1 },
          { rank: 2, displayName: 'Breno', slug: 'breno', isMe: false, role: 'member', totalPoints: month === '2026-03' ? 240 : 335, breakdown: { workouts: 180, nutrition: 75, water: 40, streaks: 20, prs: 20 }, workoutsCount: 7, activeDays: 12, prCount: 1 },
        ];
    return {
      league: { id: 'lg-1', name: 'Turma Shape', inviteCode, role: 'owner', memberCount: lb.length, createdAt: 1700000000 },
      season: { month, startDate: month + '-01', endDate: month === '2026-03' ? '2026-03-31' : '2026-04-30', rules: {} },
      leaderboard: lb,
    };
  }

  let detailMode = 'normal';
  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        return jsonRes(200, { leagues: leaguesList });
      }
      if (url === '/api/leagues' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.equal(body.name, 'Turma Shape');
        leaguesList = [{ id: 'lg-1', name: 'Turma Shape', inviteCode, role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 385, leaderPoints: 385 }];
        return jsonRes(201, { league: { id: 'lg-1', name: 'Turma Shape', inviteCode, role: 'owner', memberCount: 1 } });
      }
      if (url === '/api/leagues/join' && init.method === 'POST') {
        joinAttempt++;
        const body = JSON.parse(init.body);
        if (body.inviteCode === 'INVALID1') return jsonRes(404, { code: 'not_found' });
        if (body.inviteCode === 'RATELIM1') return jsonRes(429, { code: 'attempt_limit' });
        if (body.inviteCode === 'FULLLEAG') return jsonRes(409, { code: 'league_full' });
        return jsonRes(200, { league: { id: 'lg-1', name: 'Turma Shape', inviteCode, role: 'owner', memberCount: 2 }, alreadyMember: true });
      }
      if (url === '/api/leagues/lg-1' && (!init || init.method === 'GET')) {
        return jsonRes(200, makeDetail('2026-04', detailMode === 'zero', detailMode === 'many'));
      }
      if (url === '/api/leagues/lg-1?month=2026-03') {
        return jsonRes(200, makeDetail('2026-03', false, false));
      }
      if (url === '/api/leagues/lg-1?month=2026-04') {
        return jsonRes(200, makeDetail('2026-04', false, false));
      }
      if (url === '/api/leagues/lg-1/rotate-code' && init.method === 'POST') {
        inviteCode = 'WXYZ9876';
        return jsonRes(200, { ok: true, inviteCode });
      }
      if (url === '/api/leagues/lg-1/leave' && init.method === 'POST') {
        leaguesList = [];
        return jsonRes(200, { ok: true, leagueDeleted: false });
      }
      if (url === '/api/leagues/lg-1' && init.method === 'DELETE') {
        leaguesList = [];
        return jsonRes(200, { ok: true, deleted: true });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // 1. Open Leagues -> empty state
  p.doc.getElementById('btn-leagues').click();
  await flush();
  assert.match(p.view.textContent, /Você ainda não participa de nenhuma liga/);
  assert.doesNotMatch(p.view.textContent, /48\s*h|PRs/);
  assert.ok(p.doc.getElementById('p6-open-create'));
  assert.ok(p.doc.getElementById('p6-open-join'));

  // 2. Join error handling: 404, 409 full, 429 rate-limited, then alreadyMember
  p.doc.getElementById('p6-open-join').click();
  p.doc.getElementById('p6-join-code').input('inva-lid1');
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.match(p.view.textContent, /Código de convite inválido/);

  p.doc.getElementById('p6-join-code').input('FULLLEAG');
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.match(p.view.textContent, /limite de membros/);

  p.doc.getElementById('p6-join-code').input('RATELIM1');
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.match(p.view.textContent, /Muitas tentativas/);

  p.doc.getElementById('p6-join-code').input('abcd-1234');
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.match(p.view.textContent, /Você já faz parte desta liga\./);
  assert.equal(p.view.querySelector('.p6-hero-rank').textContent, '1º');
  assert.equal(p.view.querySelector('.p6-hero-pts').textContent, '385 pts');
  assert.equal(p.view.querySelector('.p6-hero-context').textContent, '50 pts à frente de Breno.');
  assert.match(p.view.textContent, /Peso, calorias e cargas ficam privados/);

  // 3. Copy invite code
  p.doc.getElementById('p6-copy-code').click();
  await flush();
  assert.deepEqual(p.copiedTexts, ['ABCD1234']);
  assert.match(p.view.textContent, /✓ Código copiado/);

  // 4. Tap member to expand breakdown
  const lbRows = p.view.querySelectorAll('.p6-lb-row');
  assert.equal(lbRows.length, 2);
  lbRows[0].click();
  assert.equal(p.view.querySelector('.p6-lb-breakdown').textContent,
    '8 treinos (+200) · Alimentação (+80) · Água (+45) · Sequências (+40) · 1 recorde (+20) · 15 dias ativos');

  // 5. Switch to previous month (?month=2026-03) and back
  p.doc.getElementById('p6-month-prev').click();
  await flush();
  assert.ok(p.calls.some((c) => c.url === '/api/leagues/lg-1?month=2026-03'));
  assert.match(p.view.textContent, /1 a 31 de março de 2026 · ENCERRADA/);

  p.doc.getElementById('p6-month-current').click();
  await flush();
  assert.ok(p.calls.some((c) => c.url === '/api/leagues/lg-1?month=2026-04'));

  // 6. Owner rotates invite code (open Opções -> 2-step inline confirm)
  assert.equal(p.doc.getElementById('p6-rotate-code'), null, 'secondary actions hidden before opening Opções');
  assert.equal(p.doc.getElementById('p6-league-options').getAttribute('aria-expanded'), 'false');
  p.doc.getElementById('p6-league-options').click();
  assert.equal(p.doc.getElementById('p6-league-options').getAttribute('aria-expanded'), 'true');
  p.doc.getElementById('p6-rotate-code').click();
  assert.equal(p.confirmCalled(), false);
  slide(p.doc.getElementById('p6-confirm-rotate'));
  await flush();
  assert.match(p.doc.getElementById('p6-copy-code').textContent, /WXYZ9876/);

  // 7. Leave league (open Opções -> 2-step inline confirm) -> returns to list
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-leave-league').click();
  assert.equal(p.confirmCalled(), false);
  slide(p.doc.getElementById('p6-confirm-leave'));
  await flush();
  assert.match(p.view.textContent, /Você saiu da liga\./);

  // 8. Create league from empty state -> opens detail directly (test many-member strip + delete)
  detailMode = 'many';
  p.doc.getElementById('p6-open-create').click();
  p.doc.getElementById('p6-create-name').input('Turma Shape');
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.equal(p.view.querySelector('.p6-hero-rank').textContent, '7º');
  assert.match(p.view.querySelector('.p6-me-strip').textContent, /Você · 7º/);
  assert.match(p.view.textContent, /300 pts/);

  // Delete league (owner, open Opções -> 2-step inline confirm)
  assert.equal(p.doc.getElementById('p6-delete-league'), null, 'optionsOpen resets when opening another league');
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-delete-league').click();
  assert.equal(p.confirmCalled(), false);
  assert.equal(p.doc.activeElement, p.doc.getElementById('p6-confirm-delete'));
  findBtn(p.view.querySelector('.p6-inline-confirm'), 'Cancelar').click();
  assert.equal(p.doc.activeElement, p.doc.getElementById('p6-delete-league'));
  assert.equal(p.doc.getElementById('p6-confirm-delete'), null);
  assert.ok(!p.calls.some(c => c.method === 'DELETE' && c.url === '/api/leagues/lg-1'));
  p.doc.getElementById('p6-delete-league').click();
  slide(p.doc.getElementById('p6-confirm-delete'));
  await flush();
  assert.match(p.view.textContent, /Liga excluída\./);
  assert.equal(joinAttempt, 4);
});

async function openMonthlyGroups({ groups, detail, previous, cards = [] }) {
  const p = await bootPhase6({
    shareCard: {
      buildStreakCardModel(input) { return input; },
      openShareModal(model) { cards.push(model); },
    },
    fetch: async (url) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog({ today: '2027-01-10' }) });
      if (url === '/api/leagues') return jsonRes(200, { leagues: groups });
      if (url === '/api/leagues/turma' || url === '/api/leagues/turma?month=2027-01') return jsonRes(200, detail);
      if (url === '/api/leagues/turma?month=2026-12') return jsonRes(200, previous);
      throw new Error('unexpected ' + url);
    },
  });
  p.doc.getElementById('btn-leagues').click();
  await flush();
  return p;
}

test('Ligas: posição informada em empate, período da API e virada de ano', async () => {
  const league = { id: 'turma', name: 'Turma das sete', memberCount: 3, role: 'member' };
  const leaderboard = [
    { rank: 1, displayName: 'Lia', slug: 'lia', isMe: false, totalPoints: 70 },
    { rank: 1, displayName: 'Rui', slug: 'rui', isMe: true, totalPoints: 70, workoutsCount: 2 },
    { rank: 3, displayName: 'Bia', slug: 'bia', isMe: false, totalPoints: 70 },
  ];
  const p = await openMonthlyGroups({
    groups: [{ ...league, month: '2027-01', myRank: 1, myPoints: 70 }],
    detail: { league, season: { month: '2027-01', startDate: '2027-01-01', endDate: '2027-01-31' }, leaderboard },
    previous: {
      league, season: { month: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31' },
      leaderboard: leaderboard.map(m => ({ ...m, rank: 1, totalPoints: 0, workoutsCount: 0 })),
    },
  });
  assert.equal(p.view.querySelector('.p6-league-sub').textContent, 'JANEIRO 2027 · 3 membros');
  p.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.equal(p.view.querySelector('h1').textContent, league.name);
  assert.equal(p.view.querySelector('.p6-season-window').textContent, '1 a 31 de janeiro de 2027 · FALTAM 21 DIAS');
  assert.match(p.view.textContent, /Turma das sete.*janeiro de 2027.*Sua posição1º70 pts.*Classificação/);
  assert.deepEqual(p.view.querySelectorAll('.p6-lb-rank').map(el => el.textContent), ['1º', '1º', '3º']);
  assert.match(p.view.querySelector('.p6-lb-row.is-me').textContent, /RuiVocê/);
  assert.equal(p.view.querySelector('.p6-hero-context').textContent, 'Mesma pontuação de Lia.');
  assert.equal(p.say(), 'Empate em 1º lugar com 70 pts.');
  assert.doesNotMatch(p.view.textContent + p.say(), /48\s*h|atrás|à frente|pra passar/);
  p.view.querySelectorAll('.p6-lb-row')[1].click();
  assert.equal(p.doc.activeElement.getAttribute('aria-expanded'), 'true');
  assert.equal(p.doc.getElementById(p.doc.activeElement.getAttribute('aria-controls')).textContent, '2 treinos');

  p.doc.getElementById('p6-month-prev').click();
  assert.equal(p.view.querySelector('.p6-hero'), null);
  assert.equal(p.view.querySelector('.p6-season-window'), null);
  await flush();
  assert.equal(p.doc.activeElement, p.doc.getElementById('p6-month-prev'));
  assert.equal(p.doc.activeElement.getAttribute('aria-pressed'), 'true');
  assert.match(p.view.textContent, /1 a 31 de dezembro de 2026 · ENCERRADA/);
  assert.equal(p.view.querySelector('.p6-hero-pts').textContent, '0 pts');
  assert.equal(p.doc.getElementById('p6-go-workout'), null);
  assert.equal(p.view.querySelector('.p6-lb-breakdown'), null);
  p.doc.getElementById('p6-month-current').click();
  await flush();
  assert.equal(p.view.querySelector('.p6-hero-pts').textContent, '70 pts');
  assert.equal(p.doc.getElementById('p6-month-current').getAttribute('aria-pressed'), 'true');
});

test('Ligas: sem posição, mês ou placar, nenhum zero, convite ou cartão inventado', async () => {
  const league = { id: 'turma', name: 'Turma' };
  for (const leaderboard of [
    undefined, [],
    [{ rank: 1, displayName: 'Lia', slug: 'luan', isMe: false, totalPoints: 85 }],
    [{ rank: null, displayName: 'Lia', isMe: true, totalPoints: null, breakdown: { nutrition: 5 } }],
  ]) {
    const p = await openMonthlyGroups({ groups: [{ ...league, myRank: null, myPoints: 0 }], detail: { league, leaderboard } });
    assert.match(p.view.textContent, /Período indisponível/);
    assert.doesNotMatch(p.view.textContent, /0 membros|0 pts/);
    p.view.querySelector('.p6-league-row-btn').click();
    await flush();
    assert.equal(p.view.querySelector('.p6-season-window').textContent, 'Período indisponível');
    assert.equal(p.view.querySelector('.p6-hero-rank').textContent, '—');
    assert.match(p.view.textContent, /Sua posição está indisponível/);
    assert.doesNotMatch(p.view.textContent + p.say(), /0 pts|Nenhum ponto|undefined|null|NaN|EM ANDAMENTO|2027/);
    for (const id of ['p6-share-league-card', 'p6-copy-code', 'p6-go-workout', 'p6-month-prev']) {
      assert.equal(p.doc.getElementById(id), null);
    }
    if (!leaderboard?.length) assert.match(p.view.textContent, /Classificação indisponível/);
    if (leaderboard?.[0]?.breakdown) {
      p.view.querySelector('.p6-lb-row').click();
      assert.equal(p.view.querySelector('.p6-lb-breakdown').textContent, 'Alimentação (+5)');
    }
  }
  const failed = await openMonthlyGroups({ groups: null });
  assert.match(failed.view.textContent, /Não foi possível carregar/);
  assert.equal(failed.view.querySelector('.p6-empty'), null);

  const partial = await openMonthlyGroups({
    groups: [league],
    detail: {
      league, season: { month: '2027-02', startDate: '2027-02-01', endDate: '2027-02-30' },
      leaderboard: [{ isMe: true, rank: 4, totalPoints: null, workoutsCount: 2 }],
    },
  });
  partial.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.equal(partial.view.querySelector('.p6-season-window').textContent, 'FEVEREIRO 2027');
  assert.equal(partial.view.querySelector('.p6-hero-rank').textContent, '4º');
  assert.match(partial.view.textContent, /Sua pontuação está indisponível/);
  assert.equal(partial.doc.getElementById('p6-share-league-card'), null);
  assert.doesNotMatch(partial.view.textContent, /0 pts|FALTAM|Nenhum ponto/);
});

test('Ligas: privacidade antes de participar, copiar convite ou abrir o cartão', async () => {
  const cards = [];
  const league = { id: 'turma', name: 'Turma', inviteCode: 'TURM1234', role: 'member' };
  const p = await openMonthlyGroups({
    cards, groups: [{ ...league, month: '2027-01', myRank: 2, myPoints: 1 }],
    detail: {
      league, season: { month: '2027-01' },
      leaderboard: [
        { rank: 1, displayName: 'Lia', slug: 'lia', isMe: false, totalPoints: 25 },
        { rank: 2, displayName: 'Rui', slug: 'rui', isMe: true, totalPoints: 1, workoutsCount: 0 },
      ],
    },
  });
  assert.doesNotMatch(p.view.textContent, /TURM1234/);
  for (const mode of ['join', 'create']) {
    p.doc.getElementById('p6-open-' + mode).click();
    const form = p.view.querySelector('.p6-inline-form');
    const submit = p.doc.getElementById('p6-submit-' + mode);
    const privacy = p.doc.getElementById(submit.getAttribute('aria-describedby'));
    assert.match(privacy.textContent, /nome, usuário, posição, pontos por categoria/);
    assert.match(privacy.textContent, /Peso, calorias e cargas ficam privados/);
    assert.ok(form.textContent.indexOf(privacy.textContent) < form.textContent.indexOf(submit.textContent));
    assert.equal(p.doc.activeElement, form.querySelector('input'));
    findBtn(form, 'Cancelar').click();
    assert.equal(p.doc.activeElement, p.doc.getElementById('p6-open-' + mode));
  }
  p.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.equal(p.view.querySelector('.p6-season-window').textContent, 'JANEIRO 2027');
  const copy = p.doc.getElementById('p6-copy-code');
  const share = p.doc.getElementById('p6-share-league-card');
  assert.match(p.doc.getElementById(copy.getAttribute('aria-describedby')).textContent, /Quem tiver o código pode entrar/);
  assert.match(p.doc.getElementById(share.getAttribute('aria-describedby')).textContent, /usuário, a liga, o mês, sua posição, pontos e treinos/);
  assert.match(p.view.textContent, /O que o grupo vê\?.*Quem tiver o código.*O cartão mostra.*Copiar convite.*Ver cartão/);
  assert.deepEqual(p.copiedTexts, []);
  assert.deepEqual(cards, []);
  assert.ok(p.calls.filter(c => c.url.startsWith('/api/leagues')).every(c => c.method === 'GET'));
  share.click();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].rank, 2);
  assert.equal(cards[0].month, '2027-01');
  assert.equal(cards[0].points, 1);
  assert.equal(cards[0].workoutsCount, 0);
  assert.doesNotMatch(JSON.stringify(cards), /TURM1234|Lia|pódio/);
  assert.deepEqual(p.copiedTexts, []);
});

test('4. Session races (sessionGen), logout isolation & XSS safety', async () => {
  const xss = '<img src=x onerror=alert(1)>';
  let currentAccount = 'luan';
  let resolveSlowLeagues;

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: currentAccount, catalog: baseCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'POST') {
        currentAccount = JSON.parse(init.body).user;
        return jsonRes(200, { ok: true });
      }
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        if (!resolveSlowLeagues && currentAccount === 'luan') {
          return new Promise((resolve) => { resolveSlowLeagues = resolve; });
        }
        return jsonRes(200, {
          leagues: [
            { id: 'lg-xss', name: xss, inviteCode: 'XSS12345', role: 'owner', memberCount: 1, month: '2026-04', myRank: 1, myPoints: 100, leaderPoints: 100 },
          ],
        });
      }
      if (url === '/api/leagues/lg-xss') {
        return jsonRes(200, {
          league: { id: 'lg-xss', name: xss, inviteCode: 'XSS12345', role: 'owner', memberCount: 1, createdAt: 1700000000 },
          season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
          leaderboard: [
            { rank: 1, displayName: xss, slug: 'xss-u', isMe: true, role: 'owner', totalPoints: 100, breakdown: { workouts: 100, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
          ],
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Start slow GET /api/leagues on session 1 of luan
  p.doc.getElementById('btn-leagues').click();
  await flush();
  assert.ok(resolveSlowLeagues, 'slow GET /api/leagues in flight');

  // Logout and relogin on SAME account ('luan') -> sessionGen incremented!
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.getElementById('standalone-user').input('luan');
  p.doc.getElementById('standalone-code').input('luan-code');
  p.view.querySelector('.standalone-login').submit();
  await flush();

  // Open leagues on session 2 -> loads XSS fixture
  p.doc.getElementById('btn-leagues').click();
  await flush();

  // Now delayed 401 from session 1 resolves -> MUST be ignored and NOT lock session 2
  resolveSlowLeagues(jsonRes(401, { error: 'unauthorized' }));
  await flush();
  assert.equal(p.view.querySelector('.standalone-login'), null, 'delayed 401 from previous session must not lock relogged session');

  // XSS payloads in league list and detail rendered strictly as text
  assert.equal(p.view.querySelectorAll('img').length, 0, 'no img injected in leagues list');
  assert.ok(p.view.textContent.includes(xss));
  p.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.equal(p.view.querySelectorAll('img').length, 0, 'no img injected in league detail');
  assert.ok(p.view.textContent.includes(xss));
});

test('5. 403 forbidden on rotate-code and DELETE shows permission error without locking session', async () => {
  const detail = {
    league: { id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
    season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
    leaderboard: [
      { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 200, breakdown: { workouts: 200, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
    ],
  };

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          leagues: [{ id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 200, leaderPoints: 200 }],
        });
      }
      if (url === '/api/leagues/lg-1' && (!init || init.method === 'GET')) {
        return jsonRes(200, detail);
      }
      if (url === '/api/leagues/lg-1/rotate-code' && init.method === 'POST') {
        return jsonRes(403, { code: 'forbidden', error: 'forbidden' });
      }
      if (url === '/api/leagues/lg-1' && init.method === 'DELETE') {
        return jsonRes(403, { code: 'forbidden', error: 'forbidden' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('btn-leagues').click();
  await flush();
  p.view.querySelector('.p6-league-row-btn').click();
  await flush();

  // 403 forbidden on rotate-code -> shows error in league detail, keeps session active
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-rotate-code').click();
  slide(p.doc.getElementById('p6-confirm-rotate'));
  await flush();
  assert.equal(p.view.querySelector('.standalone-login'), null, '403 forbidden on rotate-code must not lock session');
  assert.match(p.view.textContent, /Apenas o criador da liga pode fazer esta ação\./);
  assert.ok(p.doc.getElementById('p6-copy-code'), 'remains on league detail screen');

  // 403 forbidden on DELETE -> shows error in league detail, keeps session active
  p.doc.getElementById('p6-delete-league').click();
  slide(p.doc.getElementById('p6-confirm-delete'));
  await flush();
  assert.equal(p.view.querySelector('.standalone-login'), null, '403 forbidden on DELETE must not lock session');
  assert.match(p.view.textContent, /Apenas o criador da liga pode fazer esta ação\./);
  assert.ok(p.doc.getElementById('p6-copy-code'), 'remains on league detail screen');
});

test('6. Race between mutation on league A and navigation to league B does not corrupt league B', async () => {
  let resolveRotateA;
  let resolveLeaveA;
  let resolveDeleteA;
  let listState = [
    { id: 'lg-a', name: 'Liga A', inviteCode: 'AAAA1111', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 200, leaderPoints: 200 },
    { id: 'lg-b', name: 'Liga B', inviteCode: 'BBBB2222', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 150, leaderPoints: 150 },
  ];

  function detailFor(id, name, code) {
    return {
      league: { id, name, inviteCode: code, role: 'owner', memberCount: 2, createdAt: 1700000000 },
      season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
      leaderboard: [
        { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 200, breakdown: { workouts: 200, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
      ],
    };
  }

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        return jsonRes(200, { leagues: listState });
      }
      if (url === '/api/leagues/lg-a' && (!init || init.method === 'GET')) {
        return jsonRes(200, detailFor('lg-a', 'Liga A', 'AAAA1111'));
      }
      if (url === '/api/leagues/lg-b' && (!init || init.method === 'GET')) {
        return jsonRes(200, detailFor('lg-b', 'Liga B', 'BBBB2222'));
      }
      if (url === '/api/leagues/lg-a/rotate-code' && init.method === 'POST') {
        return new Promise((resolve) => { resolveRotateA = resolve; });
      }
      if (url === '/api/leagues/lg-a/leave' && init.method === 'POST') {
        return new Promise((resolve) => { resolveLeaveA = resolve; });
      }
      if (url === '/api/leagues/lg-a' && init.method === 'DELETE') {
        return new Promise((resolve) => { resolveDeleteA = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Open Leagues -> open Liga A -> trigger rotate-code (stays in flight)
  p.doc.getElementById('btn-leagues').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[0].click();
  await flush();
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-rotate-code').click();
  slide(p.doc.getElementById('p6-confirm-rotate'));
  await flush();
  assert.ok(resolveRotateA, 'rotate-code on Liga A in flight');

  // Navigate back to list and open Liga B BEFORE Liga A responds
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[1].click();
  await flush();
  assert.match(p.view.textContent, /Liga B/);
  assert.match(p.doc.getElementById('p6-copy-code').textContent, /BBBB2222/);

  // Delayed rotate-code response for Liga A resolves -> MUST NOT mutate Liga B's code
  resolveRotateA(jsonRes(200, { ok: true, inviteCode: 'NEWCODEA' }));
  await flush();
  assert.match(p.view.textContent, /Liga B/);
  assert.match(p.doc.getElementById('p6-copy-code').textContent, /BBBB2222/);
  assert.doesNotMatch(p.view.textContent, /NEWCODEA/);

  // Now open Liga A -> trigger leave (in flight) -> navigate to Liga B -> resolve leave A
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[0].click();
  await flush();
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-leave-league').click();
  slide(p.doc.getElementById('p6-confirm-leave'));
  await flush();
  assert.ok(resolveLeaveA, 'leave on Liga A in flight');

  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[1].click();
  await flush();
  assert.match(p.view.textContent, /Liga B/);

  // Resolve leave on Liga A -> MUST NOT close Liga B detail
  resolveLeaveA(jsonRes(200, { ok: true, leagueDeleted: false }));
  await flush();
  assert.match(p.view.textContent, /Liga B/);
  assert.ok(p.doc.getElementById('p6-copy-code'), 'still showing Liga B detail');

  // Repeat for DELETE on Liga A while user navigates to Liga B
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[0].click();
  await flush();
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-delete-league').click();
  slide(p.doc.getElementById('p6-confirm-delete'));
  await flush();
  assert.ok(resolveDeleteA, 'DELETE on Liga A in flight');

  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[1].click();
  await flush();
  assert.match(p.view.textContent, /Liga B/);

  listState = [listState[1]];
  resolveDeleteA(jsonRes(200, { ok: true, deleted: true }));
  await flush();
  assert.match(p.view.textContent, /Liga B/);
  assert.ok(p.doc.getElementById('p6-copy-code'), 'DELETE on Liga A must not close Liga B detail');
});

test('7. Plan template application is blocked while PUT /api/plan is saving', async () => {
  let resolveSavePlan;

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/plan' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          plan: {
            id: 1,
            name: 'Ficha Atual',
            sessions: [
              { name: 'Treino A', exercises: [{ name: 'Supino', muscleGroup: 'Peito', setsTarget: 3, repsMin: 8, repsMax: 12, restSeconds: 90 }] },
            ],
          },
          exercisesCatalog: [],
          muscleGroups: ['Peito', 'Quadríceps'],
        });
      }
      if (url === '/api/plan/templates') {
        return jsonRes(200, { templates: SAMPLE_TEMPLATES });
      }
      if (url === '/api/plan' && init.method === 'PUT') {
        return new Promise((resolve) => { resolveSavePlan = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Open plan editor and open templates panel + expand a template
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  p.doc.getElementById('btn-plan-templates').click();
  await flush();
  p.view.querySelectorAll('.p6-tpl-toggle')[0].click();
  findBtn(p.view, 'Usar esta ficha').click();
  assert.match(p.view.textContent, /Substituir ficha em edição\?/);

  // Start PUT /api/plan (stays in flight -> planState.saving === true)
  p.doc.getElementById('p5-save-plan').click();
  await flush();
  assert.ok(resolveSavePlan, 'PUT /api/plan is in flight');

  // Confirm button in templates panel MUST be disabled and clicking does not apply or close panel
  const confirmBtn = findBtn(p.view, 'Confirmar');
  assert.ok(confirmBtn, 'confirm button still visible');
  assert.equal(confirmBtn.disabled, true, 'confirm button disabled while plan is saving');
  confirmBtn.click();
  assert.ok(p.doc.getElementById('p6-templates-panel'), 'templates panel remains open while saving');
  assert.equal(p.doc.getElementById('p5-plan-name').value, 'Ficha Atual', 'plan draft not overwritten while saving');

  // Finish saving cleanly
  resolveSavePlan(jsonRes(200, { status: 'saved', plan: { name: 'Ficha Atual', sessions: [] } }));
  await flush();
});

test('8. Season countdown uses account timezone / S.catalog.today instead of fixed America/Sao_Paulo', async () => {
  // 2026-12-31T01:30:00Z is still 2026-12-30 in America/Sao_Paulo (UTC-3),
  // but already 2026-12-31 in Europe/Lisbon (UTC+0) -> must show ÚLTIMO DIA, not FALTA 1 DIA.
  const makeFetch = (catalogOverrides) => async (url, init) => {
    if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
    if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog(catalogOverrides) });
    if (url === '/api/leagues' && (!init || init.method === 'GET')) {
      return jsonRes(200, {
        leagues: [{ id: 'lg-tz', name: 'Liga Lisboa', inviteCode: 'LISB1234', role: 'owner', memberCount: 1, month: '2026-12', myRank: 1, myPoints: 100, leaderPoints: 100 }],
      });
    }
    if (url === '/api/leagues/lg-tz') {
      return jsonRes(200, {
        league: { id: 'lg-tz', name: 'Liga Lisboa', inviteCode: 'LISB1234', role: 'owner', memberCount: 1, createdAt: 1700000000 },
        season: { month: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31', rules: {} },
        leaderboard: [
          { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 100, breakdown: { workouts: 100, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 2, activeDays: 2, prCount: 0 },
        ],
      });
    }
    throw new Error('unexpected ' + url);
  };

  // Case A: account tz = Europe/Lisbon (no catalog.today -> uses Intl.DateTimeFormat with account tz)
  const pTz = await bootPhase6({
    now: Date.parse('2026-12-31T01:30:00Z'),
    fetch: makeFetch({ tz: 'Europe/Lisbon', today: '' }),
  });
  pTz.doc.getElementById('btn-leagues').click();
  await flush();
  pTz.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.match(pTz.view.textContent, /1 a 31 de dezembro de 2026 · ÚLTIMO DIA/);
  assert.doesNotMatch(pTz.view.textContent, /FALTA 1 DIA/);

  // Case B: explicit S.catalog.today = '2026-12-31'
  const pToday = await bootPhase6({
    now: Date.parse('2026-12-31T01:30:00Z'),
    fetch: makeFetch({ tz: 'America/Sao_Paulo', today: '2026-12-31' }),
  });
  pToday.doc.getElementById('btn-leagues').click();
  await flush();
  pToday.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.match(pToday.view.textContent, /1 a 31 de dezembro de 2026 · ÚLTIMO DIA/);
  assert.doesNotMatch(pToday.view.textContent, /FALTA 1 DIA/);

  const overnight = await bootPhase6({
    now: Date.parse('2026-12-31T02:58:00Z'),
    fetch: makeFetch({ tz: 'America/Sao_Paulo', today: '2026-12-30' }),
  });
  overnight.runTimers(3 * 60 * 1000);
  overnight.doc.getElementById('btn-leagues').click();
  await flush();
  overnight.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.match(overnight.view.textContent, /ÚLTIMO DIA/);
});

test('9. 404 on leave, rotate-code, and DELETE clears stale detail, reloads list, and shows notice', async () => {
  for (const scenario of [
    { name: 'leave', triggerId: 'p6-leave-league', confirmId: 'p6-confirm-leave' },
    { name: 'rotate-code', triggerId: 'p6-rotate-code', confirmId: 'p6-confirm-rotate' },
    { name: 'DELETE', triggerId: 'p6-delete-league', confirmId: 'p6-confirm-delete' },
  ]) {
    let listLoads = 0;
    let leagueExists = true;
    const p = await bootPhase6({
      fetch: async (url, init) => {
        if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
        if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
        if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
        if (url === '/api/leagues' && (!init || init.method === 'GET')) {
          listLoads++;
          return jsonRes(200, {
            leagues: leagueExists
              ? [{ id: 'lg-gone', name: 'Liga Removida', inviteCode: 'GONE1234', role: 'owner', memberCount: 1, month: '2026-04', myRank: 1, myPoints: 50, leaderPoints: 50 }]
              : [],
          });
        }
        if (url === '/api/leagues/lg-gone' && (!init || init.method === 'GET')) {
          return jsonRes(200, {
            league: { id: 'lg-gone', name: 'Liga Removida', inviteCode: 'GONE1234', role: 'owner', memberCount: 1, createdAt: 1700000000 },
            season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
            leaderboard: [
              { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 50, breakdown: { workouts: 50, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 1, activeDays: 1, prCount: 0 },
            ],
          });
        }
        if (
          (url === '/api/leagues/lg-gone/leave' && init.method === 'POST')
          || (url === '/api/leagues/lg-gone/rotate-code' && init.method === 'POST')
          || (url === '/api/leagues/lg-gone' && init.method === 'DELETE')
        ) {
          leagueExists = false;
          return jsonRes(404, { code: 'not_found', error: 'not_found' });
        }
        throw new Error('unexpected ' + url);
      },
    });

    p.doc.getElementById('btn-leagues').click();
    await flush();
    assert.equal(listLoads, 1, `${scenario.name}: initial list load`);
    p.view.querySelector('.p6-league-row-btn').click();
    await flush();

    p.doc.getElementById('p6-league-options').click();
    p.doc.getElementById(scenario.triggerId).click();
    slide(p.doc.getElementById(scenario.confirmId));
    await flush();

    assert.equal(listLoads, 2, `${scenario.name}: reloads GET /api/leagues after 404`);
    assert.equal(p.doc.getElementById('p6-copy-code'), null, `${scenario.name}: stale detail cleared`);
    assert.match(p.view.textContent, /Esta liga não está mais disponível\./, `${scenario.name}: shows unavailability notice`);
  }
});

test('10. Reopening league A while rotate-code or 404/delete is in flight updates or exits reopened detail', async () => {
  // Part A: rotate-code on league A -> back to list -> reopen A before response -> code refreshes to NEWCODEA
  let codeA = 'AAAA1111';
  let resolveRotate;
  const pRot = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          leagues: [
            { id: 'lg-a', name: 'Liga A', inviteCode: codeA, role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 100, leaderPoints: 100 },
          ],
        });
      }
      if (url === '/api/leagues/lg-a' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          league: { id: 'lg-a', name: 'Liga A', inviteCode: codeA, role: 'owner', memberCount: 2, createdAt: 1700000000 },
          season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
          leaderboard: [
            { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 100, breakdown: { workouts: 100, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 3, activeDays: 3, prCount: 0 },
          ],
        });
      }
      if (url === '/api/leagues/lg-a/rotate-code' && init.method === 'POST') {
        return new Promise((r) => {
          resolveRotate = () => {
            codeA = 'NEWCODEA';
            r(jsonRes(200, { ok: true, inviteCode: 'NEWCODEA' }));
          };
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  pRot.doc.getElementById('btn-leagues').click();
  await flush();
  pRot.view.querySelector('.p6-league-row-btn').click();
  await flush();
  pRot.doc.getElementById('p6-league-options').click();
  pRot.doc.getElementById('p6-rotate-code').click();
  slide(pRot.doc.getElementById('p6-confirm-rotate'));
  await flush();
  // Navigate back to list and reopen league A before rotate-code resolves
  findBtn(pRot.view, 'Voltar').click();
  await flush();
  pRot.view.querySelector('.p6-league-row-btn').click();
  await flush();
  assert.match(pRot.doc.getElementById('p6-copy-code').textContent, /AAAA1111/);
  resolveRotate();
  await flush();
  assert.match(pRot.doc.getElementById('p6-copy-code').textContent, /NEWCODEA/, 'reopened detail A shows rotated invite code');

  // Part B: 404 on rotate-code after reopening A -> exits reopened detail to list with unavailability notice
  let exists = true;
  let resolveGone;
  const pGone = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          leagues: exists
            ? [{ id: 'lg-a', name: 'Liga A', inviteCode: 'AAAA1111', role: 'owner', memberCount: 1, month: '2026-04', myRank: 1, myPoints: 50, leaderPoints: 50 }]
            : [],
        });
      }
      if (url === '/api/leagues/lg-a' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          league: { id: 'lg-a', name: 'Liga A', inviteCode: 'AAAA1111', role: 'owner', memberCount: 1, createdAt: 1700000000 },
          season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
          leaderboard: [
            { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 50, breakdown: { workouts: 50, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 1, activeDays: 1, prCount: 0 },
          ],
        });
      }
      if (url === '/api/leagues/lg-a/rotate-code' && init.method === 'POST') {
        return new Promise((r) => {
          resolveGone = () => {
            exists = false;
            r(jsonRes(404, { code: 'not_found', error: 'not_found' }));
          };
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  pGone.doc.getElementById('btn-leagues').click();
  await flush();
  pGone.view.querySelector('.p6-league-row-btn').click();
  await flush();
  pGone.doc.getElementById('p6-league-options').click();
  pGone.doc.getElementById('p6-rotate-code').click();
  slide(pGone.doc.getElementById('p6-confirm-rotate'));
  await flush();
  findBtn(pGone.view, 'Voltar').click();
  await flush();
  pGone.view.querySelector('.p6-league-row-btn').click();
  await flush();
  resolveGone();
  await flush();
  assert.equal(pGone.doc.getElementById('p6-copy-code'), null, 'reopened detail cleared after 404');
  assert.match(pGone.view.textContent, /Esta liga não está mais disponível\./);
});

test('11. Footer Opções menu, secondary league actions and Shaping contextual lines', async () => {
  const details = {
    'lg-lead': {
      '2026-04': {
        league: { id: 'lg-lead', name: 'Liga Líder', inviteCode: 'LEAD1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
        season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
        leaderboard: [
          { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 240, breakdown: { workouts: 200, nutrition: 40, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
          { rank: 2, displayName: 'Breno', slug: 'breno', isMe: false, role: 'member', totalPoints: 180, breakdown: { workouts: 180, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 3, activeDays: 3, prCount: 0 },
        ],
      },
      '2026-03': {
        league: { id: 'lg-lead', name: 'Liga Líder', inviteCode: 'LEAD1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
        season: { month: '2026-03', startDate: '2026-03-01', endDate: '2026-03-31', rules: {} },
        leaderboard: [
          { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 300, breakdown: { workouts: 300, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 6, activeDays: 6, prCount: 0 },
          { rank: 2, displayName: 'Breno', slug: 'breno', isMe: false, role: 'member', totalPoints: 250, breakdown: { workouts: 250, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 5, activeDays: 5, prCount: 0 },
        ],
      },
    },
    'lg-chase': {
      '2026-04': {
        league: { id: 'lg-chase', name: 'Liga Perseguição', inviteCode: 'CHAS1234', role: 'member', memberCount: 3, createdAt: 1700000000 },
        season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
        leaderboard: [
          { rank: 1, displayName: 'Ana', slug: 'ana', isMe: false, role: 'owner', totalPoints: 400, breakdown: { workouts: 400, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 8, activeDays: 8, prCount: 0 },
          { rank: 2, displayName: 'Fabi', slug: 'fabi', isMe: false, role: 'member', totalPoints: 330, breakdown: { workouts: 330, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 6, activeDays: 6, prCount: 0 },
          { rank: 3, displayName: 'Luan', slug: 'luan', isMe: true, role: 'member', totalPoints: 300, breakdown: { workouts: 300, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 6, activeDays: 6, prCount: 0 },
        ],
      },
      '2026-03': {
        league: { id: 'lg-chase', name: 'Liga Perseguição', inviteCode: 'CHAS1234', role: 'member', memberCount: 3, createdAt: 1700000000 },
        season: { month: '2026-03', startDate: '2026-03-01', endDate: '2026-03-31', rules: {} },
        leaderboard: [
          { rank: 1, displayName: 'Ana', slug: 'ana', isMe: false, role: 'owner', totalPoints: 350, breakdown: { workouts: 350, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 7, activeDays: 7, prCount: 0 },
          { rank: 2, displayName: 'Luan', slug: 'luan', isMe: true, role: 'member', totalPoints: 280, breakdown: { workouts: 280, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 5, activeDays: 5, prCount: 0 },
        ],
      },
    },
    'lg-zero': {
      '2026-04': {
        league: { id: 'lg-zero', name: 'Liga Zerada', inviteCode: 'ZERO1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
        season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
        leaderboard: [
          { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 0, breakdown: { workouts: 0, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 0, activeDays: 0, prCount: 0 },
          { rank: 2, displayName: 'Breno', slug: 'breno', isMe: false, role: 'member', totalPoints: 0, breakdown: { workouts: 0, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 0, activeDays: 0, prCount: 0 },
        ],
      },
    },
  };

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog({ sessions: [], plan: [], next: '', today: '2026-04-15' }) });
      if (url === '/api/plan' && (!init || init.method === 'GET')) {
        return jsonRes(200, { plan: { id: 1, name: 'Minha Ficha', sessions: [] }, exercisesCatalog: [], muscleGroups: ['Peito'] });
      }
      if (url === '/api/plan/templates') return jsonRes(200, { templates: SAMPLE_TEMPLATES });
      if (url === '/api/leagues' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          leagues: [
            { id: 'lg-lead', name: 'Liga Líder', inviteCode: 'LEAD1234', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 240, leaderPoints: 240 },
            { id: 'lg-chase', name: 'Liga Perseguição', inviteCode: 'CHAS1234', role: 'member', memberCount: 3, month: '2026-04', myRank: 3, myPoints: 300, leaderPoints: 400 },
            { id: 'lg-zero', name: 'Liga Zerada', inviteCode: 'ZERO1234', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 0, leaderPoints: 0 },
          ],
        });
      }
      const m = /^\/api\/leagues\/([^?]+)(?:\?month=(\d{4}-\d{2}))?$/.exec(url);
      if (m && details[m[1]]) {
        const month = m[2] || '2026-04';
        return jsonRes(200, details[m[1]][month]);
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Existing groups come before both secondary actions.
  p.doc.getElementById('btn-leagues').click();
  await flush();
  const createBtn = p.doc.getElementById('p6-open-create');
  const joinBtn = p.doc.getElementById('p6-open-join');
  assert.ok(createBtn.classList.contains('btn-text'));
  assert.ok(joinBtn.classList.contains('btn-text'));
  assert.ok(p.view.textContent.indexOf('Liga Zerada') < p.view.textContent.indexOf('Entrar com código'));
  assert.ok(p.view.textContent.indexOf('Liga Zerada') < p.view.textContent.indexOf('Criar liga'));
  assert.equal(p.view.querySelectorAll('.p6-league-rank')[1].textContent, 'Você · 3º · 300 pts');

  // 1. Current season, 1st place -> Shaping proud line + Opções toggles owner actions
  p.view.querySelectorAll('.p6-league-row-btn')[0].click();
  await flush();
  assert.equal(p.say(), 'Você está em 1º lugar com 240 pts!');
  assert.ok(p.doc.getElementById('p6-copy-code'), 'Convidar visible');
  assert.equal(p.doc.getElementById('p6-leave-league'), null, 'Sair hidden by default');
  assert.equal(p.doc.getElementById('p6-rotate-code'), null, 'Novo código hidden by default');
  assert.equal(p.doc.getElementById('p6-delete-league'), null, 'Excluir hidden by default');
  const optBtnInitial = p.doc.getElementById('p6-league-options');
  optBtnInitial.focus();
  optBtnInitial.click();
  const optBtnAfterOpen = p.doc.getElementById('p6-league-options');
  assert.equal(p.doc.activeElement, optBtnAfterOpen, 'focus restored to Opções button on open');
  assert.notEqual(optBtnAfterOpen, optBtnInitial, 'newly rendered Opções button holds focus');
  assert.equal(optBtnAfterOpen.getAttribute('aria-expanded'), 'true');
  assert.ok(p.doc.getElementById('p6-leave-league'), 'Sair revealed');
  assert.ok(p.doc.getElementById('p6-rotate-code'), 'Novo código revealed for owner');
  assert.ok(p.doc.getElementById('p6-delete-league'), 'Excluir revealed for owner');
  optBtnAfterOpen.click();
  const optBtnAfterClose = p.doc.getElementById('p6-league-options');
  assert.equal(p.doc.activeElement, optBtnAfterClose, 'focus restored to Opções button on close');
  assert.equal(optBtnAfterClose.getAttribute('aria-expanded'), 'false');
  assert.equal(p.doc.getElementById('p6-leave-league'), null, 'Sair hidden again on close');
  optBtnAfterClose.click();
  assert.equal(p.doc.activeElement, p.doc.getElementById('p6-league-options'), 'focus restored on reopen');

  // Copy invite code -> Shaping celebrates
  p.doc.getElementById('p6-copy-code').click();
  await flush();
  assert.equal(p.say(), 'Código copiado! Chama a turma pra temporada.');

  // Closed season in 1st place
  p.doc.getElementById('p6-month-prev').click();
  await flush();
  assert.equal(p.say(), 'Você terminou o mês em 1º lugar, com 300 pts.');

  // 2. Behind leader (member role) -> Shaping encouraging line + Opções resets & shows only Sair
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[1].click();
  await flush();
  assert.equal(p.say(), 'Você está em 3º lugar com 300 pts.');
  assert.equal(p.doc.getElementById('p6-leave-league'), null, 'optionsOpen reset on switching league');
  p.doc.getElementById('p6-league-options').click();
  assert.ok(p.doc.getElementById('p6-leave-league'), 'Sair visible for member');
  assert.equal(p.doc.getElementById('p6-rotate-code'), null, 'Novo código hidden for member');
  assert.equal(p.doc.getElementById('p6-delete-league'), null, 'Excluir hidden for member');

  // Closed season not in 1st place
  p.doc.getElementById('p6-month-prev').click();
  await flush();
  assert.equal(p.say(), 'Você terminou o mês em 2º lugar, com 280 pts.');

  // 3. Current season all-zero -> Shaping opening line
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.view.querySelectorAll('.p6-league-row-btn')[2].click();
  await flush();
  assert.equal(p.say(), 'Você está em 1º lugar com 0 pts.');
  assert.ok(p.doc.getElementById('p6-go-workout'));

  // 4. Applying a 1-tap plan template -> Shaping announces template loaded
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.doc.getElementById('tab-workout').click();
  await flush();
  p.doc.getElementById('btn-pick-template').click();
  await flush();
  p.view.querySelectorAll('.p6-tpl-toggle')[0].click();
  findBtn(p.view, 'Usar esta ficha').click();
  assert.equal(p.say(), 'Ficha pronta carregada! Agora é só revisar e salvar.');
});

const AI_CONNECT_CAPS = {
  authMode: 'multi',
  features: {
    plan: true,
    progress: true,
    checkins: true,
    customFoods: true,
    planTemplates: true,
    leagues: true,
    aiConnect: true,
  },
};

const SAMPLE_PROFILE = {
  today: '2026-04-10',
  profile: { name: 'Luan', heightCm: 178, weightKg: 80.5 },
  objective: { analysisType: 'recomposicao', name: 'Recomposição corporal' },
  routine: { strengthPerWeek: 4, cardioPerWeek: 2 },
  goals: { kcal: 2400, protein: 180, waterL: 3.0 },
  onboarding: { needsOnboarding: false, completed: true, dismissed: false, missingFields: [] },
};

test('8. AI Connect (MCP): feature gating (hidden in Sheet mode, visible in SQLite)', async () => {
  // Sheet mode -> aiConnect: false
  const pSheet = await bootPhase6({
    fetch: async (url) => {
      if (url === '/api/capabilities') return jsonRes(200, Object.assign({}, SHEET_CAPS, { features: Object.assign({}, SHEET_CAPS.features, { aiConnect: false }) }));
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      return jsonRes(404, { error: 'not_found' });
    },
  });
  pSheet.doc.getElementById('btn-profile').click();
  await flush();
  assert.equal(pSheet.doc.getElementById('p6-ai-connect-section'), null, 'AI Connect hidden in Sheet mode');
  assert.equal(pSheet.calls.some((c) => c.url === '/api/tokens'), false, 'never fetches /api/tokens when gated off');

  // SQLite mode -> aiConnect: true
  const pSqlite = await bootPhase6({
    fetch: async (url) => {
      if (url === '/api/capabilities') return jsonRes(200, AI_CONNECT_CAPS);
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/tokens') return jsonRes(200, { tokens: [], mcpPath: '/mcp', maxActive: 10 });
      return jsonRes(404, { error: 'not_found' });
    },
  });
  pSqlite.doc.getElementById('btn-profile').click();
  await flush();
  assert.ok(pSqlite.doc.getElementById('p6-ai-connect-section'), 'AI Connect visible in SQLite mode');
  assert.match(pSqlite.view.textContent, /Conectar minha IA \(MCP\)/);
  assert.match(pSqlite.view.textContent, /Nenhuma chave ativa ainda\./);
});

test('9. AI Connect (MCP): create, one-time secret, copy, dismiss, 2-step revoke, 409 limit & Shaping', async () => {
  let tokens = [
    {
      id: 'tok-existing-1',
      name: 'ChatGPT Desktop',
      tokenPrefix: 'shp_pat_abcd1234',
      scope: 'read',
      createdAt: 1712700000,
      lastUsedAt: 1712703600,
      expiresAt: null,
    },
  ];
  let failLimit = false;

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, AI_CONNECT_CAPS);
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/tokens' && (!init || init.method === 'GET')) {
        return jsonRes(200, { tokens: tokens.slice(), mcpPath: '/mcp', maxActive: 10 });
      }
      if (url === '/api/tokens' && init.method === 'POST') {
        if (failLimit) {
          return jsonRes(409, { status: 'rejected', code: 'limit_reached' });
        }
        const body = JSON.parse(init.body);
        const created = {
          id: 'tok-new-2',
          name: body.name,
          tokenPrefix: 'shp_pat_zzzz9999',
          scope: body.scope,
          createdAt: 1712710000,
          lastUsedAt: null,
          expiresAt: null,
        };
        tokens = [created].concat(tokens);
        return jsonRes(201, { token: 'shp_pat_zzzz9999_full_secret_once', tokenInfo: created });
      }
      if (url === '/api/tokens/tok-existing-1' && init.method === 'DELETE') {
        tokens = tokens.filter((t) => t.id !== 'tok-existing-1');
        return jsonRes(200, { revoked: true, id: 'tok-existing-1' });
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });

  p.doc.getElementById('btn-profile').click();
  await flush();

  // Existing token rendered
  assert.match(p.view.textContent, /ChatGPT Desktop/);
  assert.match(p.view.textContent, /shp_pat_abcd1234…/);
  assert.match(p.view.textContent, /1\/10 ativas/);

  // Copy endpoint URL
  p.doc.getElementById('p6-ai-copy-url').click();
  await flush();
  assert.ok(p.copiedTexts.some((t) => t.endsWith('/mcp')), 'endpoint URL copied');

  // Open create form, select read_write, submit
  p.doc.getElementById('p6-ai-new-btn').click();
  p.doc.getElementById('p6-ai-name').input('Claude Code');
  p.doc.getElementById('p6-ai-scope-write').click();
  p.doc.getElementById('p6-ai-form').submit();
  await flush();

  // One-time secret shown + Shaping reacts
  assert.equal(p.doc.getElementById('p6-ai-secret-value').textContent, 'shp_pat_zzzz9999_full_secret_once');
  assert.equal(p.say(), 'Chave gerada! Copie agora — ela só aparece uma vez.');

  // Copy key & copy MCP config
  p.doc.getElementById('p6-ai-copy-secret').click();
  await flush();
  assert.ok(p.copiedTexts.includes('shp_pat_zzzz9999_full_secret_once'));

  p.doc.getElementById('p6-ai-copy-config').click();
  await flush();
  const cfgText = p.copiedTexts[p.copiedTexts.length - 1];
  const cfg = JSON.parse(cfgText);
  assert.equal(cfg.mcpServers.shape.headers.Authorization, 'Bearer shp_pat_zzzz9999_full_secret_once');

  // Dismiss one-time secret ("Já salvei") clears it from DOM
  p.doc.getElementById('p6-ai-dismiss-secret').click();
  assert.equal(p.doc.getElementById('p6-ai-secret-box'), null);
  assert.equal(p.view.textContent.includes('shp_pat_zzzz9999_full_secret_once'), false);

  // 2-step revoke: Revogar -> Cancelar -> Revogar -> Confirmar
  p.doc.getElementById('p6-ai-revoke-btn-tok-existing-1').click();
  assert.ok(p.doc.getElementById('p6-ai-revoke-confirm-tok-existing-1'));
  p.doc.getElementById('p6-ai-revoke-cancel-tok-existing-1').click();
  assert.equal(p.doc.getElementById('p6-ai-revoke-confirm-tok-existing-1'), null);

  p.doc.getElementById('p6-ai-revoke-btn-tok-existing-1').click();
  slide(p.doc.getElementById('p6-ai-revoke-confirm-tok-existing-1'));
  await flush();
  assert.equal(p.view.textContent.includes('ChatGPT Desktop'), false);
  assert.equal(p.say(), 'Chave revogada. O acesso dessa IA foi encerrado.');

  // 409 limit_reached shows friendly inline error
  failLimit = true;
  p.doc.getElementById('p6-ai-new-btn').click();
  p.doc.getElementById('p6-ai-name').input('Overflow Key');
  p.doc.getElementById('p6-ai-form').submit();
  await flush();
  assert.match(p.view.textContent, /Limite de 10 chaves ativas atingido/);
});

test('10. AI Connect (MCP): sessionGen race, leaving profile/logout clears secret & XSS safety', async () => {
  const xss = '<img src=x onerror=alert(1)>';
  let currentAccount = 'luan';
  let resolveSlowTokens;

  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, AI_CONNECT_CAPS);
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: currentAccount, catalog: baseCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'POST') {
        currentAccount = JSON.parse(init.body).user;
        return jsonRes(200, { ok: true });
      }
      if (url === '/api/tokens' && (!init || init.method === 'GET')) {
        if (currentAccount === 'luan') {
          return new Promise((resolve) => { resolveSlowTokens = resolve; });
        }
        return jsonRes(200, {
          tokens: [{
            id: 'tok-breno',
            name: xss,
            tokenPrefix: 'shp_pat_xss12345',
            scope: 'read',
            createdAt: 1712700000,
            lastUsedAt: null,
            expiresAt: null,
          }],
          mcpPath: '/mcp',
          maxActive: 10,
        });
      }
      if (url === '/api/tokens' && init.method === 'POST') {
        return jsonRes(201, {
          token: 'shp_pat_ephemeral_secret_abc',
          tokenInfo: {
            id: 'tok-ephem',
            name: 'Temp',
            tokenPrefix: 'shp_pat_ephemera',
            scope: 'read',
            createdAt: 1712700000,
            lastUsedAt: null,
            expiresAt: null,
          },
        });
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });

  // Start slow GET /api/tokens as Luan
  p.doc.getElementById('btn-profile').click();
  await flush(3);

  // Logout & login as Breno before Luan's slow response resolves
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.querySelector('input[type="text"]').input('breno');
  p.doc.querySelector('input[type="password"]').input('secret');
  p.doc.querySelector('form').submit();
  await flush();

  // Open Profile as Breno
  p.doc.getElementById('btn-profile').click();
  await flush();

  // Now resolve Luan's stale response -> must be ignored!
  resolveSlowTokens(jsonRes(200, {
    tokens: [{ id: 'tok-stale-luan', name: 'STALE LUAN KEY', tokenPrefix: 'shp_pat_stale000', scope: 'read', createdAt: 1, lastUsedAt: null, expiresAt: null }],
    mcpPath: '/mcp',
    maxActive: 10,
  }));
  await flush();
  assert.equal(p.view.textContent.includes('STALE LUAN KEY'), false, 'stale sessionGen response ignored');

  // XSS rendered purely as textContent (no <img> element created)
  assert.equal(p.view.querySelectorAll('img').length, 0, 'XSS payload must not inject HTML');
  assert.ok(p.view.textContent.includes(xss), 'XSS string safely escaped as text');

  // Generate secret, then leave Profile ("Voltar") -> secret wiped from memory
  p.doc.getElementById('p6-ai-new-btn').click();
  p.doc.getElementById('p6-ai-name').input('Temp');
  p.doc.getElementById('p6-ai-form').submit();
  await flush();
  assert.equal(p.doc.getElementById('p6-ai-secret-value').textContent, 'shp_pat_ephemeral_secret_abc');

  findBtn(p.view, 'Voltar').click();
  await flush();
  p.doc.getElementById('btn-profile').click();
  await flush();
  assert.equal(p.doc.getElementById('p6-ai-secret-box'), null, 'one-time secret cleared upon leaving Profile');
  assert.equal(p.view.textContent.includes('shp_pat_ephemeral_secret_abc'), false);
});

test('11. AI Connect (MCP): late POST /api/tokens after leaving Profile never reveals secret', async () => {
  let resolvePost;
  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, AI_CONNECT_CAPS);
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/tokens' && (!init || init.method === 'GET')) {
        return jsonRes(200, { tokens: [], mcpPath: '/mcp', maxActive: 10 });
      }
      if (url === '/api/tokens' && init.method === 'POST') {
        return new Promise((resolve) => { resolvePost = resolve; });
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });

  // Enter Profile and submit token creation
  p.doc.getElementById('btn-profile').click();
  await flush();
  p.doc.getElementById('p6-ai-new-btn').click();
  p.doc.getElementById('p6-ai-name').input('Late Key');
  p.doc.getElementById('p6-ai-form').submit();
  await flush(3);

  // Leave Profile BEFORE POST /api/tokens resolves
  findBtn(p.view, 'Voltar').click();
  await flush();

  // Resolve POST /api/tokens late while outside Profile
  resolvePost(jsonRes(201, {
    token: 'shp_pat_late_secret_must_never_appear',
    tokenInfo: {
      id: 'tok-late-1',
      name: 'Late Key',
      tokenPrefix: 'shp_pat_late1234',
      scope: 'read',
      createdAt: 1712720000,
      lastUsedAt: null,
      expiresAt: null,
    },
  }));
  await flush();

  // Return to Profile: token is listed, notice is shown, secret is NEVER exposed
  p.doc.getElementById('btn-profile').click();
  await flush();
  assert.equal(p.doc.getElementById('p6-ai-secret-box'), null, 'secret box must not render for late POST');
  assert.equal(p.view.textContent.includes('shp_pat_late_secret_must_never_appear'), false, 'raw secret never leaked');
  assert.match(p.view.textContent, /Late Key/, 'created token still reflected in list');
  assert.match(p.view.textContent, /Uma chave foi criada após você sair da tela/, 'controlled notice shown');
});

test('12. AI Connect (MCP): clipboard keeps button focused without rerender & blocks cross-account leak', async () => {
  let currentAccount = 'luan';
  let pendingClipResolve = null;

  const p = await bootPhase6({
    clipboardWrite: (text, copiedTexts) => new Promise((resolve) => {
      pendingClipResolve = () => {
        copiedTexts.push(text);
        resolve();
      };
    }),
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, AI_CONNECT_CAPS);
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: currentAccount, catalog: baseCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'POST') {
        currentAccount = JSON.parse(init.body).user;
        return jsonRes(200, { ok: true });
      }
      if (url === '/api/tokens' && (!init || init.method === 'GET')) {
        return jsonRes(200, { tokens: [], mcpPath: '/mcp', maxActive: 10 });
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });

  // Open Profile as Luan, focus Copy URL button, click it
  p.doc.getElementById('btn-profile').click();
  await flush();
  const copyUrlBtn = p.doc.getElementById('p6-ai-copy-url');
  copyUrlBtn.focus();
  copyUrlBtn.click();
  assert.ok(pendingClipResolve, 'clipboard promise initiated');

  // Resolve clipboard -> status updates in place, button node is NOT unmounted and stays focused
  pendingClipResolve();
  pendingClipResolve = null;
  await flush();
  assert.strictEqual(p.doc.getElementById('p6-ai-copy-url'), copyUrlBtn, 'button not unmounted');
  assert.strictEqual(p.doc.activeElement, copyUrlBtn, 'focus preserved on copy button');
  const statusEl = p.doc.getElementById('p6-ai-copy-status');
  assert.ok(statusEl);
  assert.equal(statusEl.textContent, 'URL do endpoint MCP copiada.');
  assert.equal(statusEl.hidden, false);

  // Trigger another slow clipboard copy as Luan, then logout & login as Breno before it resolves
  copyUrlBtn.click();
  const staleLuanClipResolve = pendingClipResolve;
  pendingClipResolve = null;

  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.querySelector('input[type="text"]').input('breno');
  p.doc.querySelector('input[type="password"]').input('secret');
  p.doc.querySelector('form').submit();
  await flush();
  p.doc.getElementById('btn-profile').click();
  await flush();

  // Now resolve Luan's stale clipboard promise -> must NOT touch Breno's #p6-ai-copy-status
  staleLuanClipResolve();
  await flush();
  const brenoStatus = p.doc.getElementById('p6-ai-copy-status');
  assert.ok(brenoStatus);
  assert.equal(brenoStatus.textContent, '', 'stale clipboard from previous account must not leak');
  assert.equal(brenoStatus.hidden, true);
});

test('13. AI Connect (MCP): late failed POST after leaving and returning to Profile re-enables form without stale error', async () => {
  let resolvePost;
  const p = await bootPhase6({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, AI_CONNECT_CAPS);
      if (url === '/api/profile') return jsonRes(200, SAMPLE_PROFILE);
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/tokens' && (!init || init.method === 'GET')) {
        return jsonRes(200, { tokens: [], mcpPath: '/mcp', maxActive: 10 });
      }
      if (url === '/api/tokens' && init.method === 'POST') {
        return new Promise((resolve) => { resolvePost = resolve; });
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });

  // Enter Profile, open form, submit POST /api/tokens (stays pending)
  p.doc.getElementById('btn-profile').click();
  await flush();
  p.doc.getElementById('p6-ai-new-btn').click();
  p.doc.getElementById('p6-ai-name').input('Broken Key');
  p.doc.getElementById('p6-ai-form').submit();
  await flush(3);

  // Leave Profile and return while POST is still in-flight -> controls render disabled
  findBtn(p.view, 'Voltar').click();
  await flush();
  p.doc.getElementById('btn-profile').click();
  await flush();
  assert.equal(p.doc.getElementById('p6-ai-name').disabled, true, 'input disabled while POST in flight');
  assert.equal(p.doc.getElementById('p6-ai-submit-btn').disabled, true, 'submit disabled while POST in flight');

  // Now reject/fail the stale POST -> controls MUST re-enable without showing error from previous visit
  resolvePost(jsonRes(500, { error: 'internal_error' }));
  await flush();
  assert.equal(p.doc.getElementById('p6-ai-name').disabled, false, 'input re-enabled after late failed POST');
  assert.equal(p.doc.getElementById('p6-ai-submit-btn').disabled, false, 'submit re-enabled after late failed POST');
  assert.equal(p.view.textContent.includes('Não foi possível gerar a chave agora'), false, 'stale visit error stays hidden');
});

test('league creation reads limit_reached / rate_limited; a new invite code has its own texts; errors are announced once', async () => {
  const detail = {
    league: { id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
    season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
    leaderboard: [
      { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 200, breakdown: { workouts: 200, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
    ],
  };
  let reply = { status: 409, code: 'limit_reached' };
  let leagues = [];
  const bootIt = () => bootPhase6({
    fetch: async (url, init) => {
      const method = (init && init.method) || 'GET';
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && method === 'GET') return jsonRes(200, { leagues });
      if (url === '/api/leagues' && method === 'POST') return jsonRes(reply.status, { code: reply.code });
      if (url === '/api/leagues/lg-1' && method === 'GET') return jsonRes(200, detail);
      if (url === '/api/leagues/lg-1/rotate-code' && method === 'POST') return jsonRes(reply.status, { code: reply.code });
      throw new Error('unexpected ' + method + ' ' + url);
    },
  });
  let p = await bootIt();
  const LIMIT = /Você chegou ao limite de itens\. Apague alguns antes de criar novos\./;
  const RATE = /Muitas tentativas seguidas\. Aguarde um pouco e tente de novo\./;

  p.doc.getElementById('btn-leagues').click();
  await flush();
  p.doc.getElementById('p6-open-create').click();
  p.doc.getElementById('p6-create-name').input('Turma Shape');
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.match(p.view.textContent, LIMIT);
  assert.equal(p.view.querySelector('.p6-error').getAttribute('role'), null);
  assert.match(p.announcer().textContent, LIMIT);
  reply = { status: 429, code: 'rate_limited' };
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.match(p.view.textContent, RATE);
  assert.match(p.announcer().textContent, RATE);

  leagues = [{ id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 200, leaderPoints: 200 }];
  reply = { status: 409, code: 'limit_reached' };
  p = await bootIt();
  p.doc.getElementById('btn-leagues').click();
  await flush();
  p.view.querySelector('.p6-league-row-btn').click();
  await flush();
  p.doc.getElementById('p6-league-options').click();
  p.doc.getElementById('p6-rotate-code').click();
  slide(p.doc.getElementById('p6-confirm-rotate'));
  await flush();
  assert.match(p.view.textContent, /Você já trocou o código muitas vezes/);
  assert.doesNotMatch(p.view.textContent, /Apague alguns/, 'no "delete items" advice for an invite code');
  assert.equal(p.view.querySelector('.p6-error').getAttribute('role'), null);
  p.announcer().textContent = '';
  p.doc.getElementById('p6-copy-code').click(); // a redraw that leaves the message as it is
  await flush();
  assert.match(p.view.textContent, /Código copiado/);
  assert.match(p.view.textContent, /Você já trocou o código muitas vezes/);
  assert.doesNotMatch(p.announcer().textContent, /trocou o código/, 'the error is not spoken again');

  reply = { status: 429, code: 'rate_limited' };
  p.doc.getElementById('p6-rotate-code').click();
  slide(p.doc.getElementById('p6-confirm-rotate'));
  await flush();
  assert.match(p.view.textContent, /Muitas trocas de código seguidas/);
});

test('online/offline leave the league list (and its create form) alone; the detail follows the connection', async () => {
  const detail = {
    league: { id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
    season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
    leaderboard: [
      { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 200, breakdown: { workouts: 200, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
    ],
  };
  const p = await bootPhase6({
    fetch: async (url, init) => {
      const method = (init && init.method) || 'GET';
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && method === 'GET') {
        return jsonRes(200, { leagues: [{ id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 200, leaderPoints: 200 }] });
      }
      if (url === '/api/leagues/lg-1' && method === 'GET') return jsonRes(200, detail);
      throw new Error('unexpected ' + method + ' ' + url);
    },
  });
  p.doc.getElementById('btn-leagues').click();
  await flush();
  p.doc.getElementById('p6-open-create').click();
  const input = p.doc.getElementById('p6-create-name');
  assert.ok(input);
  input.input('Turma');
  input.focus();
  await p.setOnline(false);
  assert.equal(p.doc.getElementById('p6-create-name'), input, 'the form was not recreated');
  assert.equal(p.doc.activeElement, input, 'focus (and the phone keyboard) stays');
  await p.setOnline(true);
  assert.equal(p.doc.getElementById('p6-create-name'), input);

  p.view.querySelector('.p6-league-row-btn').click();
  await flush();
  const before = p.doc.getElementById('p6-copy-code');
  assert.ok(before);
  await p.setOnline(false);
  assert.notEqual(p.doc.getElementById('p6-copy-code'), before, 'the detail is redrawn for the connection');
});

test('R2 M1/B1: a second identical invalid name and a second "Código copiado" are announced again', async () => {
  const detail = {
    league: { id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, createdAt: 1700000000 },
    season: { month: '2026-04', startDate: '2026-04-01', endDate: '2026-04-30', rules: {} },
    leaderboard: [
      { rank: 1, displayName: 'Luan', slug: 'luan', isMe: true, role: 'owner', totalPoints: 200, breakdown: { workouts: 200, nutrition: 0, water: 0, streaks: 0, prs: 0 }, workoutsCount: 4, activeDays: 4, prCount: 0 },
    ],
  };
  const p = await bootPhase6({
    fetch: async (url, init) => {
      const method = (init && init.method) || 'GET';
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/leagues' && method === 'GET') {
        return jsonRes(200, { leagues: [{ id: 'lg-1', name: 'Liga Alpha', inviteCode: 'ALPH1234', role: 'owner', memberCount: 2, month: '2026-04', myRank: 1, myPoints: 200, leaderPoints: 200 }] });
      }
      if (url === '/api/leagues/lg-1' && method === 'GET') return jsonRes(200, detail);
      throw new Error('unexpected ' + method + ' ' + url);
    },
  });
  p.doc.getElementById('btn-leagues').click();
  await flush();
  p.doc.getElementById('p6-open-create').click();
  p.doc.getElementById('p6-create-name').input('x'); // too short: refused before any request
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  const NAME = /Informe um nome entre 2 e 50 caracteres/;
  assert.match(p.announcer().textContent, NAME);
  p.view.querySelector('.p6-inline-form').submit();
  await flush();
  assert.equal(p.announcer().textContent, '', 'cleared first');
  p.runTimers(100);
  assert.match(p.announcer().textContent, NAME, 'written again');

  p.doc.getElementById('p6-create-name').input('');
  p.view.querySelector('.p6-league-row-btn').click();
  await flush();
  p.doc.getElementById('p6-copy-code').click();
  await flush();
  assert.match(p.announcer().textContent, /Código copiado/);
  p.doc.getElementById('p6-copy-code').click();
  await flush();
  assert.equal(p.announcer().textContent, '', 'cleared first');
  p.runTimers(100);
  assert.match(p.announcer().textContent, /Código copiado/);
});
