'use strict';
/** Standalone Onboarding (Ember) + "Meu perfil" UI tests (PR #3 Phase 4). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, today, SAMPLE, C } = require('./app_harness');

const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const AVATAR = fs.readFileSync(path.join(__dirname, '..', 'src', 'avatar.js'), 'utf8');

const button = (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text);

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function flush(turns = 6) {
  return (async () => {
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
  })();
}

function workoutCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, { view: 'workout' }, overrides);
}

function nutritionCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, {
    today: today(),
    view: '',
    meals: ['Café', 'Almoço', 'Jantar'],
    units: ['g', 'ml', 'un'],
    foods: ['Arroz cozido'],
    fv: [[0, 0, 100, 128, 2.5, 28, 0.2, null, null]],
    fu: ['g', 'ml', 'un'],
    fav: [],
    goal: { k: 2200, p: 150, c: 250, g: 60 },
    day: { k: 600, p: 40, c: 70, g: 15, w: 1.5 },
  }, overrides);
}

function configuredProfile(overrides = {}) {
  return Object.assign({
    today: '2026-10-20',
    profile: {
      name: 'Luan',
      heightCm: 178,
      startWeightKg: 82.0,
      weightKg: 80.5,
      weightDate: '2026-10-19',
      measures: { date: '2026-10-15', waistCm: 83, hipCm: 98, chestCm: 102, armCm: 36, thighCm: 58 },
    },
    objective: {
      id: 'O001',
      name: 'Recomposição corporal',
      analysisType: 'recomposicao',
      label: 'Recomposição',
      start: '2026-09-15',
      status: 'Vigente',
    },
    routine: { strengthPerWeek: 4, cardioPerWeek: 2 },
    goals: { id: 'M001', start: '2026-09-15', kcal: 2400, protein: 150, carbs: 303.75, fat: 65, waterL: 3.0 },
    onboarding: { needsOnboarding: false, completed: true, dismissed: false, completedAt: 1760900000, dismissedAt: null, missingFields: [] },
    supportsProfileWrite: true,
    sheetApiVersion: 'v13',
  }, overrides);
}

function newUserProfile(overrides = {}) {
  return Object.assign({
    today: '2026-10-20',
    profile: { name: '', heightCm: null, startWeightKg: null, weightKg: null, weightDate: null, measures: {} },
    objective: null,
    routine: { strengthPerWeek: null, cardioPerWeek: null },
    goals: { id: null, start: null, kcal: null, protein: null, carbs: null, fat: null, waterL: null },
    onboarding: { needsOnboarding: true, completed: false, dismissed: false, completedAt: null, dismissedAt: null, missingFields: ['objective', 'weightKg', 'heightCm', 'goals'] },
    supportsProfileWrite: true,
    sheetApiVersion: 'v13',
  }, overrides);
}

async function bootStandalone(opts = {}) {
  const calls = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  const timers = (() => {
    let now = opts.now ?? 1000;
    let next = 1;
    const queue = new Map();
    return {
      now: () => now,
      setTimeout(fn, ms) { const id = next++; queue.set(id, { at: now + (ms || 0), fn }); return id; },
      clearTimeout(id) { queue.delete(id); },
      run(ms) {
        const until = now + ms;
        for (;;) {
          const due = [...queue.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          queue.delete(due[0]);
          now = Math.max(now, due[1].at);
          due[1].fn();
        }
        now = until;
      },
    };
  })();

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
    constructor(doc, tag) {
      super(doc);
      this.tagName = tag.toUpperCase();
      this.attrs = {};
      this.listeners = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.hidden = false;
      this.value = '';
      this.disabled = false;
      this.checked = false;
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
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'disabled') this.disabled = false;
    }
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
      (this.listeners[ev.type] || []).slice().forEach((fn) => fn.call(this, ev));
      if (ev.bubbles && this.parentNode) this.parentNode.dispatchEvent(ev);
      return true;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', bubbles: true, target: this, preventDefault() {}, stopPropagation() { this.bubbles = false; } });
    }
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
  const coach = el('header', { class: 'coach', id: 'coach' });
  el('button', { id: 'shape', class: 'shape', type: 'button' }, coach);
  const bubble = el('div', { class: 'bubble' }, coach);
  el('span', { class: 'bubble-name' }, bubble).textContent = 'Shaping';
  el('p', { class: 'bubble-text', id: 'say' }, bubble);
  const nav = el('nav', { class: 'tabs' });
  el('button', { class: 'tab', id: 'tab-workout', 'data-view': 'workout' }, nav).textContent = 'Treino';
  el('button', { class: 'tab', id: 'tab-food', 'data-view': 'food' }, nav).textContent = 'Refeição';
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
      method: init && init.method,
      body: init && init.body,
      headers: (init && init.headers) || {},
      credentials: init && init.credentials,
    });
    return opts.fetch(url, init);
  };

  const ctx = {
    document: doc,
    Element: FakeElement,
    URLSearchParams,
    AbortController,
    location: { hash: '', search: '' },
    localStorage: storage,
    sessionStorage,
    navigator: { onLine: opts.online !== undefined ? opts.online : true },
    fetch: fetchImpl,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    scrollTo() {},
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    confirm: () => true,
    console,
    ShapeCore: C,
    __shapeNow: () => timers.now(),
    addEventListener() {},
  };
  doc.defaultView = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  if (opts.loadAvatar) vm.runInContext(AVATAR, ctx, { filename: 'avatar.js' });
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(16);

  return {
    doc,
    ctx,
    timers,
    storage,
    calls,
    view: doc.getElementById('view'),
    say: () => doc.getElementById('say').textContent,
    input(elInput, value) {
      elInput.value = value;
      elInput.dispatchEvent({ type: 'input', bubbles: true, target: elInput });
    },
  };
}

test('Telegram mode isolation: never calls /api/profile, hides Meu perfil, never opens onboarding', async () => {
  const fetched = [];
  const p = await boot({
    catalog: SAMPLE,
    globals: {
      fetch: async (url) => {
        fetched.push(url);
        return jsonRes(200, newUserProfile());
      },
    },
  });
  await flush();
  assert.equal(fetched.filter((u) => String(u).includes('/api/profile')).length, 0);
  assert.equal(p.doc.getElementById('btn-profile'), null);
  assert.equal(p.doc.querySelector('.onboarding-panel'), null);
  assert.equal(p.doc.querySelectorAll('.tab').length, 2);
});

test('configured standalone user (needsOnboarding: false) is not interrupted and sees Meu perfil beside Sair with 2 tabs intact', async () => {
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, configuredProfile());
      throw new Error('unexpected ' + url);
    },
  });

  assert.equal(p.doc.querySelector('.onboarding-panel'), null);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);
  assert.deepEqual(p.doc.querySelectorAll('.tab').map((t) => t.textContent), ['Treino', 'Refeição']);
  const controls = p.doc.querySelector('.standalone-controls');
  assert.ok(button(controls, 'Meu perfil'));
  assert.ok(button(controls, 'Sair'));
});

test('GET /api/profile network/500 failure never blocks workout or food tabs', async () => {
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(500, { error: 'boom' });
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(p.doc.querySelector('.onboarding-panel'), null);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);
  assert.match(p.view.textContent, /Superior A/);
});

test('new user: Shaping reacts to validation, reviews suggestions and celebrates only after the profile is saved', async () => {
  let savedPayload = null;
  const p = await bootStandalone({
    loadAvatar: true,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'novato', catalog: workoutCatalog() });
      if (url === '/api/profile' && (!init || init.method === 'GET')) return jsonRes(200, newUserProfile());
      if (url === '/api/profile' && init.method === 'PUT') {
        savedPayload = JSON.parse(init.body);
        return jsonRes(200, {
          ok: true,
          status: 'saved',
          today: '2026-10-20',
          profile: savedPayload.profile,
          objective: Object.assign({ id: 'O002', label: 'Recomposição', status: 'Vigente' }, savedPayload.objective),
          routine: savedPayload.routine,
          goals: Object.assign({ id: 'M002', carbs: null, fat: null }, savedPayload.goals),
          onboarding: { needsOnboarding: false, completed: true, dismissed: false, completedAt: 1760983200, dismissedAt: null, missingFields: [] },
          supportsProfileWrite: true,
          sheetApiVersion: 'v13',
        });
      }
      if (url === '/api/catalog?include=nutrition') {
        return jsonRes(200, { account: 'novato', catalog: nutritionCatalog({ goal: { k: 2200, p: 150 } }) });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Shaping can explain a question without advancing the conversation.
  const guideMood = () => p.view.querySelector('.guide-face .shape').getAttribute('data-state');
  assert.equal(guideMood(), 'idle');
  assert.ok(p.doc.querySelector('.onboarding-panel'));
  const help = p.doc.getElementById('guide-help');
  help.click();
  assert.equal(help.getAttribute('aria-expanded'), 'true');
  help.click();
  assert.equal(help.getAttribute('aria-expanded'), 'false');
  assert.match(p.view.textContent, /Passo 1 de 4/);
  assert.match(p.say(), /Shaping/);
  assert.equal(p.doc.querySelector('.tabs').hidden, true);

  // Step 1 validation: cannot continue without choosing objective.
  button(p.view, 'Continuar').click();
  assert.match(p.view.textContent, /Passo 1 de 4/);
  assert.match(p.view.textContent, /Escolha um objetivo/);
  assert.equal(guideMood(), 'alert');

  // Pick Recomposição and continue to Step 2.
  const recompBtn = p.view.querySelector('[data-objective="recomposicao"]');
  assert.ok(recompBtn);
  recompBtn.click();
  assert.equal(guideMood(), 'focused');
  assert.equal(p.view.querySelector('[data-objective="recomposicao"]').getAttribute('aria-pressed'), 'true');
  button(p.view, 'Continuar').click();
  assert.match(p.view.textContent, /Passo 2 de 4/);

  // Revisit the previous chat reply and preserve the selected objective.
  p.view.querySelector('.guide-reply').click();
  assert.match(p.view.textContent, /Passo 1 de 4/);
  assert.equal(p.view.querySelector('[data-objective="recomposicao"]').getAttribute('aria-pressed'), 'true');
  button(p.view, 'Continuar').click();

  // Step 2 validation: weight and height required.
  button(p.view, 'Continuar').click();
  assert.match(p.view.textContent, /Passo 2 de 4/);
  assert.match(p.view.textContent, /peso atual/i);
  assert.equal(guideMood(), 'alert');

  p.input(p.doc.getElementById('ob-weight'), '80');
  assert.equal(guideMood(), 'focused');
  p.input(p.doc.getElementById('ob-height'), '178');
  // Skip optional measures directly via "Pular medidas".
  button(p.view, 'Pular medidas').click();
  assert.match(p.view.textContent, /Passo 3 de 4/);

  // Navigate back to Step 2 and forward to Step 3.
  button(p.view, 'Voltar').click();
  assert.match(p.view.textContent, /Passo 2 de 4/);
  assert.equal(p.doc.getElementById('ob-weight').value, '80');
  button(p.view, 'Continuar').click();
  assert.match(p.view.textContent, /Passo 3 de 4/);

  // Step 3: fill strength & cardio per week.
  p.input(p.doc.getElementById('ob-strength'), '4');
  p.input(p.doc.getElementById('ob-cardio'), '2');
  button(p.view, 'Continuar').click();
  assert.match(p.view.textContent, /Passo 4 de 4/);

  // Step 4: editable suggestions pre-filled from weight (80 kg) + objective (recomposicao).
  assert.equal(guideMood(), 'focused');
  assert.equal(p.doc.getElementById('ob-kcal').value, '2300');
  assert.equal(p.doc.getElementById('ob-protein').value, '160');
  assert.equal(p.doc.getElementById('ob-water').value, '2,8');
  // User edits water to 3,5 L and leaves carbs/fat blank.
  p.input(p.doc.getElementById('ob-water'), '3,5');
  button(p.view, 'Concluir e salvar').click();
  assert.equal(guideMood(), 'thinking');
  await flush();

  assert.ok(savedPayload);
  assert.match(savedPayload.id, /^[A-Za-z0-9_-]{8,120}$/);
  assert.equal(savedPayload.completeOnboarding, true);
  assert.equal(savedPayload.objective.analysisType, 'recomposicao');
  assert.equal(savedPayload.profile.weightKg, 80);
  assert.equal(savedPayload.profile.heightCm, 178);
  assert.equal(savedPayload.profile.measures, undefined);
  assert.deepEqual(savedPayload.routine, { strengthPerWeek: 4, cardioPerWeek: 2 });
  assert.equal(savedPayload.goals.kcal, 2300);
  assert.equal(savedPayload.goals.protein, 160);
  assert.equal(savedPayload.goals.waterL, 3.5);
  assert.equal('carbs' in savedPayload.goals, false, 'empty carbs omitted in onboarding');
  assert.equal('fat' in savedPayload.goals, false, 'empty fat omitted in onboarding');

  // Draft cleared, returned to the main app with Shaping's celebration.
  assert.equal(p.view.querySelector('.guide-face'), null);
  assert.equal(p.doc.getElementById('shape').getAttribute('data-state'), 'happy');
  assert.equal(p.storage.getItem('shape-standalone:profile-draft:v1:novato:onboarding'), null);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);
  assert.match(p.say(), /Tudo pronto/);

  // Switching to Refeição shows updated water goal (3,5 L) in hydration block!
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.match(p.view.textContent, /1,5 L \/ 3,5 L/);
});

test('onboarding "Pular por agora" calls POST /api/profile/onboarding-dismiss and returns to main app', async () => {
  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'novato', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, newUserProfile());
      if (url === '/api/profile/onboarding-dismiss' && init.method === 'POST') {
        return jsonRes(200, {
          ok: true,
          onboarding: { needsOnboarding: false, completed: false, dismissed: true, completedAt: null, dismissedAt: 1760983200 },
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  assert.ok(p.doc.querySelector('.onboarding-panel'));
  button(p.view, 'Pular por agora').click();
  await flush();

  const dismissCalls = p.calls.filter((c) => c.url === '/api/profile/onboarding-dismiss' && c.method === 'POST');
  assert.equal(dismissCalls.length, 1);
  assert.equal(dismissCalls[0].body, '{}');
  assert.equal(dismissCalls[0].headers['X-Shape-Account'], 'novato');
  assert.equal(p.doc.querySelector('.onboarding-panel'), null);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);
});

test('PUT /api/profile integrates with __shapeUpdateGuard, preserves draft on 503 and reuses idempotent id on retry', async () => {
  let resolveFirst;
  let putAttempt = 0;
  const putIds = [];
  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile' && (!init || init.method === 'GET')) return jsonRes(200, configuredProfile());
      if (url === '/api/profile' && init.method === 'PUT') {
        putAttempt++;
        const parsed = JSON.parse(init.body);
        putIds.push(parsed.id);
        if (putAttempt === 1) {
          return new Promise((resolve) => { resolveFirst = resolve; });
        }
        return jsonRes(200, Object.assign({ ok: true, status: 'saved' }, configuredProfile({
          goals: Object.assign({}, configuredProfile().goals, parsed.goals),
        })));
      }
      throw new Error('unexpected ' + url);
    },
  });

  const guardEvents = [];
  p.ctx.__shapeUpdateGuard.subscribe((busy) => guardEvents.push(busy));

  // Open Meu perfil, edit kcal, and save.
  button(p.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  p.input(p.doc.getElementById('pf-kcal'), '2500');
  button(p.view, 'Salvar perfil').click();

  // While PUT is in flight, update guard must report busy=true.
  assert.equal(p.ctx.__shapeUpdateGuard.isBusy(), true);
  assert.deepEqual(guardEvents, [true]);
  await flush(2);

  // First attempt fails with 503 profile_uncertain.
  resolveFirst(jsonRes(503, { error: 'profile_uncertain' }));
  await flush();

  assert.equal(p.ctx.__shapeUpdateGuard.isBusy(), false);
  assert.deepEqual(guardEvents, [true, false]);
  assert.match(p.view.textContent, /Não foi possível confirmar/);
  assert.ok(button(p.view, 'Tentar novamente'));
  const savedDraft = JSON.parse(p.storage.getItem('shape-standalone:profile-draft:v1:luan:profile'));
  assert.ok(savedDraft);
  assert.equal(savedDraft.submitId, putIds[0]);

  // Retry without editing reuses the exact same idempotent id!
  button(p.view, 'Tentar novamente').click();
  await flush();

  assert.equal(putIds.length, 2);
  assert.equal(putIds[1], putIds[0], 'retry must reuse the same idempotent id');
  assert.equal(p.storage.getItem('shape-standalone:profile-draft:v1:luan:profile'), null);
  assert.match(p.view.textContent, /Perfil salvo na planilha/);
});

test('Meu perfil preserves custom sheet analysisType (adaptacao) and allows redoing Ember guide', async () => {
  let savedPayload = null;
  const customProfile = configuredProfile({
    objective: { id: 'O009', name: 'Adaptação articular', analysisType: 'adaptacao', label: 'Adaptação articular', status: 'Vigente' },
  });
  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile' && (!init || init.method === 'GET')) return jsonRes(200, customProfile);
      if (url === '/api/profile' && init.method === 'PUT') {
        savedPayload = JSON.parse(init.body);
        return jsonRes(200, Object.assign({ ok: true, status: 'saved' }, customProfile));
      }
      throw new Error('unexpected ' + url);
    },
  });

  button(p.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  const customBtn = p.view.querySelector('[data-objective="adaptacao"]');
  assert.ok(customBtn, 'custom analysisType from sheet is rendered and preserved');
  assert.equal(customBtn.getAttribute('aria-pressed'), 'true');

  // Saving without changing objective preserves adaptacao and its name.
  button(p.view, 'Salvar perfil').click();
  await flush();
  assert.equal(savedPayload.completeOnboarding, false);
  assert.equal(savedPayload.objective.analysisType, 'adaptacao');
  assert.equal(savedPayload.objective.name, 'Adaptação articular');

  // Clicking "Refazer guia com o Ember" opens onboarding prefilled at step 1 with adaptacao preserved.
  button(p.view, 'Refazer guia com o Shaping').click();
  assert.ok(p.doc.querySelector('.onboarding-panel'));
  assert.match(p.view.textContent, /Passo 1 de 4/);
  assert.equal(p.view.querySelector('[data-objective="adaptacao"]').getAttribute('aria-pressed'), 'true');
});

test('supportsProfileWrite: false blocks auto-onboarding and renders Meu perfil in read-only mode', async () => {
  const roProfile = configuredProfile({
    onboarding: { needsOnboarding: true, completed: false, dismissed: false, completedAt: null, dismissedAt: null, missingFields: ['goals'] },
    supportsProfileWrite: false,
    sheetApiVersion: 'v12',
  });
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, roProfile);
      throw new Error('unexpected ' + url);
    },
  });

  // Must NOT auto-open onboarding when writes are unsupported.
  assert.equal(p.doc.querySelector('.onboarding-panel'), null);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);

  // Open Meu perfil -> read-only notice, inputs disabled, no save button, Voltar still works.
  button(p.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  assert.match(p.view.textContent, /@12/);
  assert.match(p.view.textContent, /@13/);
  assert.equal(button(p.view, 'Salvar perfil'), undefined);
  assert.equal(p.doc.getElementById('pf-kcal').disabled, true);
  button(p.view, 'Voltar').click();
  assert.equal(p.doc.querySelector('.tabs').hidden, false);
});

test('food tab falls back to default water goal (2,5 L) when profile waterL is absent', async () => {
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'luan', catalog: nutritionCatalog() });
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();
  assert.match(p.view.textContent, /1,5 L \/ 2,5 L/);
});

test('Finding 1 (HIGH): late GET /api/profile does not interrupt active rest timer or open onboarding', async () => {
  let resolveProfile;
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'novato', catalog: workoutCatalog() });
      if (url === '/api/profile') return new Promise((resolve) => { resolveProfile = resolve; });
      throw new Error('unexpected ' + url);
    },
  });

  // User starts a 60s rest timer before GET /api/profile settles.
  const chip60 = button(p.doc, '60s');
  assert.ok(chip60, '60s rest chip should be visible');
  chip60.click();
  const restBar = p.doc.getElementById('rest-bar');
  assert.equal(restBar.hidden, false);
  assert.equal(restBar.querySelector('.rest-time').textContent, '1:00');

  // Late GET /api/profile arrives with needsOnboarding: true.
  resolveProfile(jsonRes(200, newUserProfile()));
  await flush();

  // Must NOT steal screen to onboarding and must NOT kill the active rest timer.
  assert.equal(p.doc.querySelector('.onboarding-panel'), null);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);
  assert.equal(restBar.hidden, false, 'active rest timer must remain untouched');
  assert.ok(button(p.doc.querySelector('.standalone-controls'), 'Meu perfil'));
});

test('Finding 2 (MEDIUM): profile drafts are scoped by mode, expire after 24h, and discard when server baseSignature changes', async () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  const serverProf = configuredProfile();
  const staleBySignature = {
    draft: { name: 'Velho', analysisType: 'deficit', weightKg: '99', heightCm: '170', kcal: '1800', protein: '120', waterL: '2', strengthPerWeek: '3', cardioPerWeek: '1' },
    submitId: 'staleid12345678',
    step: 1,
    updatedAt: now - 1000,
    baseSignature: '["old-server-signature"]',
  };
  const expiredOnboarding = {
    draft: { analysisType: 'deficit', weightKg: '99' },
    submitId: 'expiredid123456',
    step: 2,
    updatedAt: now - (25 * 60 * 60 * 1000),
    baseSignature: '',
  };
  const storage = storageWith({
    'shape-standalone:profile-draft:v1:luan:profile': staleBySignature,
    'shape-standalone:profile-draft:v1:luan:onboarding': expiredOnboarding,
  });

  const p = await bootStandalone({
    now,
    storage,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, serverProf);
      throw new Error('unexpected ' + url);
    },
  });

  button(p.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  // Stale profile draft with mismatched baseSignature must be discarded in favor of live server data.
  assert.equal(p.storage.getItem('shape-standalone:profile-draft:v1:luan:profile'), null);
  assert.equal(p.doc.getElementById('pf-name').value, 'Luan');
  assert.equal(p.doc.getElementById('pf-kcal').value, '2400');
  assert.equal(p.doc.getElementById('pf-weight').value, '80,5');

  // Opening onboarding also discards the >24h expired onboarding draft.
  button(p.view, 'Refazer guia com o Shaping').click();
  assert.equal(p.storage.getItem('shape-standalone:profile-draft:v1:luan:onboarding'), null);
});

test('Finding 3 (MEDIUM): opening Meu perfil while GET /api/profile is pending disables fields and hydrates on resolve', async () => {
  let resolveProfile;
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return new Promise((resolve) => { resolveProfile = resolve; });
      throw new Error('unexpected ' + url);
    },
  });

  // Open Meu perfil while GET /api/profile is still in flight.
  button(p.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  assert.match(p.view.textContent, /Carregando perfil/);
  assert.equal(p.doc.getElementById('pf-kcal').disabled, true);
  assert.equal(button(p.view, 'Salvar perfil').disabled, true);

  // Resolve GET /api/profile -> fields populate with server data and become enabled!
  resolveProfile(jsonRes(200, configuredProfile()));
  await flush();

  assert.equal(p.doc.getElementById('pf-name').value, 'Luan');
  assert.equal(p.doc.getElementById('pf-kcal').value, '2400');
  assert.equal(p.doc.getElementById('pf-kcal').disabled, false);
  assert.equal(button(p.view, 'Salvar perfil').disabled, false);
});

test('Finding 4 (MEDIUM): onboarding-dismiss handles 401 by locking session and preserving draft, and clears draft only on 200', async () => {
  // (a) 401 on dismiss -> locks session and keeps onboarding draft intact.
  const storage401 = storageWith();
  const p401 = await bootStandalone({
    storage: storage401,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'novato', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, newUserProfile());
      if (url === '/api/profile/onboarding-dismiss' && init.method === 'POST') {
        return jsonRes(401, { error: 'unauthorized' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p401.view.querySelector('[data-objective="deficit"]').click();
  assert.ok(storage401.getItem('shape-standalone:profile-draft:v1:novato:onboarding'));
  button(p401.view, 'Pular por agora').click();
  await flush();

  assert.match(p401.view.textContent, /Entrar no Shape/);
  assert.ok(storage401.getItem('shape-standalone:profile-draft:v1:novato:onboarding'), '401 must preserve onboarding draft');

  // (b) 200 on dismiss -> clears onboarding draft and returns to app.
  const storage200 = storageWith();
  const p200 = await bootStandalone({
    storage: storage200,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'novato', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, newUserProfile());
      if (url === '/api/profile/onboarding-dismiss' && init.method === 'POST') {
        return jsonRes(200, {
          ok: true,
          onboarding: { needsOnboarding: false, completed: false, dismissed: true, completedAt: null, dismissedAt: 1760983200 },
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p200.view.querySelector('[data-objective="deficit"]').click();
  assert.ok(storage200.getItem('shape-standalone:profile-draft:v1:novato:onboarding'));
  button(p200.view, 'Pular por agora').click();
  await flush();

  assert.equal(storage200.getItem('shape-standalone:profile-draft:v1:novato:onboarding'), null);
  assert.equal(p200.doc.querySelector('.tabs').hidden, false);
});

test('Finding 5 (MEDIUM — Privacy): explicit logout (Sair) wipes health drafts (including legacy key) from localStorage while 401 preserves draft', async () => {
  const draftData = { draft: { weightKg: '80', heightCm: '178' }, submitId: 'sub12345678', step: 1, updatedAt: 1000, baseSignature: '' };
  const storageLogout = storageWith({
    'shape-standalone:profile-draft:v1:luan': draftData,
    'shape-standalone:profile-draft:v1:luan:profile': draftData,
    'shape-standalone:profile-draft:v1:luan:onboarding': draftData,
    'shape-standalone:profile-dismiss:v1:luan': { pending: true, at: 1000 },
  });
  const pOut = await bootStandalone({
    storage: storageLogout,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, configuredProfile());
      if (url === '/api/profile/onboarding-dismiss' && init.method === 'POST') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      throw new Error('unexpected ' + url);
    },
  });

  button(pOut.doc.querySelector('.standalone-controls'), 'Sair').click();
  await flush();

  assert.equal(storageLogout.getItem('shape-standalone:profile-draft:v1:luan'), null);
  assert.equal(storageLogout.getItem('shape-standalone:profile-draft:v1:luan:profile'), null);
  assert.equal(storageLogout.getItem('shape-standalone:profile-draft:v1:luan:onboarding'), null);
  assert.equal(storageLogout.getItem('shape-standalone:profile-dismiss:v1:luan'), null);

  // Contrast: 401 on PUT /api/profile preserves the profile draft so user doesn't lose edits.
  const storage401 = storageWith();
  const p401 = await bootStandalone({
    storage: storage401,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile' && (!init || init.method === 'GET')) return jsonRes(200, configuredProfile());
      if (url === '/api/profile' && init.method === 'PUT') return jsonRes(401, { error: 'unauthorized' });
      throw new Error('unexpected ' + url);
    },
  });

  button(p401.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  p401.input(p401.doc.getElementById('pf-kcal'), '2600');
  button(p401.view, 'Salvar perfil').click();
  await flush();

  assert.match(p401.view.textContent, /Entrar no Shape/);
  const preserved = JSON.parse(storage401.getItem('shape-standalone:profile-draft:v1:luan:profile'));
  assert.ok(preserved);
  assert.equal(preserved.draft.kcal, '2600');
});

test('Re-check 1: opening Meu perfil during pending GET with stale draft discards stale draft and hydrates server data on resolve', async () => {
  let resolveProfile;
  const now = 10000;
  const storage = storageWith({
    'shape-standalone:profile-draft:v1:luan:profile': {
      draft: { name: 'Obsoleto', analysisType: 'deficit', weightKg: '95', heightCm: '170', kcal: '1700', protein: '110', waterL: '2', strengthPerWeek: '2', cardioPerWeek: '1' },
      submitId: 'stale12345678',
      step: 1,
      updatedAt: now - 500,
      baseSignature: '["different-server-base"]',
    },
  });
  const p = await bootStandalone({
    now,
    storage,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return new Promise((resolve) => { resolveProfile = resolve; });
      throw new Error('unexpected ' + url);
    },
  });

  // Open Meu perfil while GET /api/profile is still pending: must NOT prematurely restore stale draft.
  button(p.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  assert.equal(p.doc.getElementById('pf-name').disabled, true);
  assert.equal(p.doc.getElementById('pf-name').value, '');

  // Resolve GET /api/profile -> stale draft is validated against server baseSignature, discarded, and live data hydrated.
  resolveProfile(jsonRes(200, configuredProfile()));
  await flush();

  assert.equal(storage.getItem('shape-standalone:profile-draft:v1:luan:profile'), null);
  assert.equal(p.doc.getElementById('pf-name').value, 'Luan');
  assert.equal(p.doc.getElementById('pf-kcal').value, '2400');
  assert.equal(p.doc.getElementById('pf-name').disabled, false);
});

test('Re-check 2: background flushPendingOnboardingDismiss preserves new onboarding draft on 200 and locks session on 401', async () => {
  // (a) Background dismiss in flight while user starts "Refazer guia" and edits step 1 -> 200 must NOT wipe new draft.
  let resolveDismiss;
  const storageA = storageWith({
    'shape-standalone:profile-dismiss:v1:luan': { pending: true, at: 500 },
  });
  const pA = await bootStandalone({
    now: 1000,
    storage: storageA,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, configuredProfile());
      if (url === '/api/profile/onboarding-dismiss' && init.method === 'POST') {
        return new Promise((resolve) => { resolveDismiss = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  button(pA.doc.querySelector('.standalone-controls'), 'Meu perfil').click();
  button(pA.view, 'Refazer guia com o Shaping').click();
  pA.view.querySelector('[data-objective="performance"]').click();
  assert.ok(storageA.getItem('shape-standalone:profile-draft:v1:luan:onboarding'));

  resolveDismiss(jsonRes(200, { ok: true, onboarding: { needsOnboarding: false, completed: false, dismissed: true } }));
  await flush();

  assert.equal(storageA.getItem('shape-standalone:profile-dismiss:v1:luan'), null);
  const newDraft = JSON.parse(storageA.getItem('shape-standalone:profile-draft:v1:luan:onboarding'));
  assert.ok(newDraft, 'new onboarding draft must survive background dismiss flush');
  assert.equal(newDraft.draft.analysisType, 'performance');

  // (b) Background dismiss receiving 401 locks session and preserves local drafts.
  const storageB = storageWith({
    'shape-standalone:profile-dismiss:v1:luan': { pending: true, at: 500 },
    'shape-standalone:profile-draft:v1:luan:onboarding': { draft: { analysisType: 'deficit' }, submitId: '', step: 1, updatedAt: 900, baseSignature: '' },
  });
  const pB = await bootStandalone({
    now: 1000,
    storage: storageB,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(200, configuredProfile());
      if (url === '/api/profile/onboarding-dismiss' && init.method === 'POST') {
        return jsonRes(401, { error: 'unauthorized' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  assert.match(pB.view.textContent, /Entrar no Shape/);
  assert.ok(storageB.getItem('shape-standalone:profile-draft:v1:luan:onboarding'), '401 on background dismiss must preserve draft');
});

test('field errors: no live role, the errors of one render are spoken together, a second identical submit is spoken again', async () => {
  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'novato', catalog: workoutCatalog() });
      if (url === '/api/profile' && (!init || init.method === 'GET')) return jsonRes(200, newUserProfile());
      throw new Error('unexpected ' + url);
    },
  });
  p.view.querySelector('[data-objective="recomposicao"]').click();
  button(p.view, 'Continuar').click();
  assert.match(p.view.textContent, /Passo 2 de 4/);
  button(p.view, 'Continuar').click(); // weight and height both missing
  const announcer = p.doc.getElementById('sr-announcer');
  assert.ok(announcer, 'the live region exists');
  const shown = p.view.querySelectorAll('.field-error').map((e) => e.textContent).filter(Boolean);
  assert.ok(shown.length >= 2, 'two field errors on screen');
  assert.equal(p.view.querySelectorAll('.field-error[role="alert"]').length, 0);
  for (const text of shown) assert.ok(announcer.textContent.includes(text), `"${text}" is spoken`);

  await Promise.resolve(); // a later tap is a later task
  button(p.view, 'Continuar').click(); // the same two errors, no render in between that clears them
  assert.equal(announcer.textContent, '', 'cleared first so the same text is read again');
  p.timers.run(100);
  for (const text of shown) assert.ok(announcer.textContent.includes(text), `"${text}" is spoken again`);
});
