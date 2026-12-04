'use strict';
/** Standalone pilot frontend tests (apps/miniapp/src/app.js in standalone mode). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, today, SAMPLE, C } = require('./app_harness');

const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const SESSION_KEY = 'shape-standalone:session:v1';

const queuePrefix = 'shape-standalone:queue:v1:luan:';
const queuedKeys = (storage) => [...storage.map.keys()].filter(key => key.startsWith(queuePrefix));

const button = (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text);

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function flush(turns = 4) {
  return (async () => {
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
  })();
}

function workoutCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, { view: 'workout' }, overrides);
}

function standaloneDraft(account, date, session, extra = {}) {
  const key = `shape-miniapp:v2:w:${encodeURIComponent('standalone:' + account)}:${date}:${encodeURIComponent(session)}`;
  return {
    [key]: Object.assign({ v: 1, savedAt: 1, date, session, complete: true, cards: [] }, extra),
  };
}

/**
 * Boots src/app.js in standalone mode using a minimal fake DOM with meta-tag & form-submit support.
 */
async function bootStandalone(opts = {}) {
  // Reuse app_harness fake DOM by intercepting via a lightweight wrapper that boots with search/meta.
  // Since app_harness.boot() hardcodes search='' and waits for MainButton/dock-primary,
  // we build a minimal vm context reusing app_harness internals? No — let's build a clean standalone runner.
  const calls = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  const timers = (() => {
    let now = opts.now ?? 0;
    let next = 1;
    const queue = new Map();
    return {
      now: () => now,
      setTimeout(fn, ms) { const id = next++; queue.set(id, { at: now + (ms || 0), fn }); return id; },
      clearTimeout(id) { queue.delete(id); },
      elapse(ms) { now += ms; },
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
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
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
      (this.listeners[ev.type] || []).slice().forEach((fn) => fn.call(this, ev));
      if (ev.bubbles && this.parentNode) this.parentNode.dispatchEvent(ev);
      return true;
    }
    click() { this.dispatchEvent({ type: 'click', bubbles: true, target: this, preventDefault() {}, stopPropagation() { this.bubbles = false; } }); }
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
  if (opts.meta) {
    el('meta', { name: 'shape-mode', content: 'standalone' }, doc.head);
  }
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
    calls.push({ url, method: init && init.method, body: init && init.body, headers: (init && init.headers) || {} });
    return opts.fetch(url, init);
  };

  const windowListeners = {};
  const ctx = {
    document: doc,
    Element: FakeElement,
    URLSearchParams,
    AbortController,
    location: { hash: '', search: opts.search !== undefined ? opts.search : (opts.meta ? '' : '?mode=standalone') },
    localStorage: storage,
    sessionStorage,
    navigator: { onLine: opts.online },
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
    addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
  };
  doc.defaultView = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(opts.noFlush ? 2 : 16);

  return {
    doc,
    ctx,
    timers,
    storage,
    sessionStorage,
    calls,
    storageEvent(key) {
      for (const listener of windowListeners.storage || []) listener({ key, newValue: storage.getItem(key) });
    },
    pageEvent(type, persisted = false) {
      for (const listener of windowListeners[type] || []) listener({ type, persisted });
    },
    view: doc.getElementById('view'),
    review: doc.getElementById('review'),
    say: () => doc.getElementById('say').textContent,
    press: () => doc.getElementById('dock-primary').click(),
  };
}

test('standalone mode activates via <meta name="shape-mode" content="standalone"> without query string', async () => {
  const p = await bootStandalone({
    meta: true,
    search: '',
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(p.calls.length, 1, `say=${p.say()} view=${p.view.textContent}`);
  assert.equal(p.calls[0].url, '/api/catalog');
  assert.equal(p.doc.getElementById('preview-banner').hidden, true);
  assert.ok(p.doc.querySelector('.standalone-controls'));
  assert.equal(p.doc.querySelector('.standalone-connection').textContent, 'Treino');
});

const restPilot = (opts = {}) => bootStandalone({
  ...opts,
  fetch: async (url) => {
    assert.equal(url, '/api/catalog');
    return jsonRes(200, { account: opts.account || 'luan', catalog: workoutCatalog({ next: opts.session || SAMPLE.next }) });
  },
});

const restBar = (page) => page.doc.getElementById('rest-bar');

function startMinuteRest(page) {
  const chip = button(page.doc, '60s');
  assert.ok(chip, 'the open exercise offers a 60s rest');
  chip.click();
  assert.equal(restBar(page).hidden, false);
  assert.equal(restBar(page).querySelector('.rest-time').textContent, '1:00');
}

for (const adjustment of [0, 15, -15]) {
  test(`standalone reload preserves the rest deadline with a ${adjustment}s adjustment`, async () => {
    const page = await restPilot();
    const persistedBeforeRest = [...page.storage.map];
    startMinuteRest(page);
    page.timers.run(10000);
    if (adjustment) restBar(page).querySelector(adjustment > 0 ? '.rest-plus' : '.rest-minus').click();
    assert.deepEqual([...page.storage.map], persistedBeforeRest, 'starting and adjusting rest does not write localStorage');
    page.pageEvent('pagehide');

    const reloaded = await restPilot({
      storage: page.storage,
      sessionStorage: page.sessionStorage,
      now: page.timers.now() + 20000,
    });
    assert.equal(restBar(reloaded).hidden, false);
    assert.equal(restBar(reloaded).querySelector('.rest-time').textContent, C.formatRestClock(30 + adjustment));
    assert.equal(restBar(reloaded).querySelector('.rest-label').textContent, SAMPLE.plan[0].e);
    reloaded.timers.run((29 + adjustment) * 1000);
    assert.equal(restBar(reloaded).querySelector('.rest-time').textContent, '0:01');
    reloaded.timers.run(1000);
    assert.equal(restBar(reloaded).hidden, true);
    assert.match(reloaded.say(), /Descanso acabou/);
  });
}

test('standalone bfcache restores the remaining rest and discards expired rest silently', async () => {
  const page = await restPilot();
  startMinuteRest(page);
  page.pageEvent('pagehide', true);
  page.timers.elapse(25000);
  page.pageEvent('pageshow', true);
  assert.equal(restBar(page).hidden, false);
  assert.equal(restBar(page).querySelector('.rest-time').textContent, '0:35');
  page.timers.run(1000);
  assert.equal(restBar(page).querySelector('.rest-time').textContent, '0:34');

  page.pageEvent('pagehide', true);
  page.timers.elapse(35000);
  page.pageEvent('pageshow', true);
  page.timers.run(1000);
  assert.equal(restBar(page).hidden, true);
  assert.doesNotMatch(page.say(), /Descanso acabou/);
});

test('standalone reload discards expired rest silently', async () => {
  const page = await restPilot();
  startMinuteRest(page);
  page.pageEvent('pagehide');
  assert.equal(page.sessionStorage.length, 1, 'rest is available on reload');
  const reloaded = await restPilot({ storage: page.storage, sessionStorage: page.sessionStorage, now: 61000 });
  reloaded.timers.run(1000);
  assert.equal(restBar(reloaded).hidden, true);
  assert.doesNotMatch(reloaded.say(), /Descanso acabou/);
  assert.equal(page.sessionStorage.length, 0, 'the expired rest snapshot is discarded');
});

test('back navigation leaves the newer workout or account countdown available on forward', async () => {
  for (const overrides of [{ account: 'other' }, { session: SAMPLE.sessions[1] }]) {
    const old = await restPilot();
    startMinuteRest(old);
    old.pageEvent('pagehide', true);
    const next = await restPilot({ storage: old.storage, sessionStorage: old.sessionStorage, ...overrides });
    startMinuteRest(next);
    next.pageEvent('pagehide', true);
    const snapshot = [...old.sessionStorage.map];
    old.pageEvent('pageshow', true);
    assert.equal(restBar(old).hidden, true);
    assert.deepEqual([...old.sessionStorage.map], snapshot);
    next.pageEvent('pageshow', true);
    assert.equal(restBar(next).hidden, false);
  }
});

test('back navigation accepts only an intact pending workout record', async () => {
  const id = 'a'.repeat(32);
  const valid = { id, json: C.serializePayload('workout', { date: today(), session: SAMPLE.next, complete: true, exercises: [] }, id).json };
  for (const entry of [{}, { id, json: '{' }, valid]) {
    const page = await restPilot();
    startMinuteRest(page);
    page.pageEvent('pagehide', true);
    page.storage.setItem('shape-standalone:pending:v1:luan', JSON.stringify(entry));
    page.pageEvent('pageshow', true);
    assert.equal(restBar(page).hidden, entry === valid);
    assert.equal(!!button(page.doc, 'Verificar registro'), entry === valid);
  }
});

test('bfcache can use the in-memory deadline when session storage is full', async () => {
  const storage = storageWith();
  storage.setItem = () => { throw new Error('quota'); };
  const page = await restPilot({ sessionStorage: storage });
  startMinuteRest(page);
  page.pageEvent('pagehide', true);
  page.timers.elapse(12000);
  page.pageEvent('pageshow', true);
  assert.equal(restBar(page).hidden, false);
  assert.equal(restBar(page).querySelector('.rest-time').textContent, '0:48');
});

test('a small backward clock correction preserves rest without exceeding its duration', async () => {
  const page = await restPilot({ now: 1000 });
  startMinuteRest(page);
  const restored = await restPilot({ sessionStorage: page.sessionStorage, storage: page.storage, now: 990 });
  assert.equal(restBar(restored).hidden, false);
  assert.equal(restBar(restored).querySelector('.rest-time').textContent, '1:00');
});

test('visibility before pageshow never announces the expired rest', async () => {
  const page = await restPilot();
  startMinuteRest(page);
  page.pageEvent('pagehide', true);
  page.timers.elapse(61000);
  page.doc.hidden = false;
  page.doc.dispatchEvent({ type: 'visibilitychange' });
  page.pageEvent('pageshow', true);
  assert.doesNotMatch(page.say(), /Descanso acabou/);
  assert.equal(restBar(page).hidden, true);
  assert.equal(page.sessionStorage.length, 0);
});

test('a removed or locked account cannot resume its suspended rest', async () => {
  const key = 'shape-standalone:session:v1';
  for (const locked of [false, true]) {
    const page = await restPilot();
    startMinuteRest(page);
    page.pageEvent('pagehide', true);
    if (locked) page.storage.setItem(key, JSON.stringify({ locked: true }));
    else page.storage.removeItem(key);
    page.pageEvent('pageshow', true);
    assert.ok(page.doc.getElementById('standalone-code'));
    assert.equal(restBar(page).hidden, true);
  }
});

test('reload discards corrupt rest data and ignores another workout date', async () => {
  const cases = [
    [() => '{', false],
    [s => JSON.stringify({ ...s, totalMs: -1 }), false],
    [s => JSON.stringify({ ...s, date: 123 }), false],
    [s => JSON.stringify({ ...s, account: '', session: '' }), false],
    [s => JSON.stringify({ ...s, date: '2000-01-01' }), true],
  ];
  for (const [modify, preserve] of cases) {
    const page = await restPilot();
    startMinuteRest(page);
    const [key, raw] = [...page.sessionStorage.map][0];
    const value = modify(JSON.parse(raw));
    page.sessionStorage.setItem(key, value);
    const next = await restPilot({ sessionStorage: page.sessionStorage, storage: page.storage });
    assert.equal(restBar(next).hidden, true);
    assert.equal(page.sessionStorage.getItem(key), preserve ? value : null);
  }
});

test('going back does not revive a rest skipped on another page of the same tab', async () => {
  const original = await restPilot();
  startMinuteRest(original);
  original.pageEvent('pagehide', true);
  const next = await restPilot({ storage: original.storage, sessionStorage: original.sessionStorage, now: 5000 });
  restBar(next).querySelector('.rest-skip').click();
  original.timers.elapse(6000);
  original.pageEvent('pageshow', true);
  assert.equal(restBar(original).hidden, true);
  original.timers.run(60000);
  assert.doesNotMatch(original.say(), /Descanso acabou/);
});

test('standalone Pular cancels rest across reloads', async () => {
  const page = await restPilot();
  startMinuteRest(page);
  assert.equal(page.sessionStorage.length, 1, 'rest is available before Pular');
  restBar(page).querySelector('.rest-skip').click();
  assert.equal(restBar(page).hidden, true);
  page.pageEvent('pagehide');
  const reloaded = await restPilot({ storage: page.storage, sessionStorage: page.sessionStorage, now: 1000 });
  assert.equal(restBar(reloaded).hidden, true);
  assert.equal(page.sessionStorage.length, 0, 'the canceled rest snapshot is discarded');
});

test('standalone rest stays in the current tab and matching account and workout session', async () => {
  for (const overrides of [{ sessionStorage: storageWith() }, { account: 'other' }, { session: SAMPLE.sessions[1] }]) {
    const page = await restPilot();
    startMinuteRest(page);
    page.pageEvent('pagehide');
    assert.equal(page.sessionStorage.length, 1, 'rest is available in its original context');
    const reloaded = await restPilot({
      storage: page.storage,
      sessionStorage: page.sessionStorage,
      now: 1000,
      ...overrides,
    });
    assert.equal(reloaded.view.querySelector('.view-title').textContent, overrides.session || SAMPLE.next);
    assert.equal(restBar(reloaded).hidden, true, `must not resume with ${Object.keys(overrides)[0]} changed`);
  }
});

test('standalone changing workout date or session cancels the rest', async () => {
  for (const selector of ['.date-chip[aria-checked="false"]', '.chip[aria-checked="false"]']) {
    const page = await restPilot();
    startMinuteRest(page);
    page.doc.querySelector(selector).click();
    assert.equal(restBar(page).hidden, true);
    assert.equal(page.sessionStorage.length, 0);
  }
});

test('Telegram neither restores a standalone rest nor persists its own rest', async () => {
  const page = await restPilot();
  startMinuteRest(page);
  page.pageEvent('pagehide');
  assert.equal(page.sessionStorage.length, 1);
  const before = [...page.sessionStorage.map];
  const telegram = await boot({ globals: { sessionStorage: page.sessionStorage, __shapeNow: () => 1000 } });
  assert.equal(restBar(telegram).hidden, true);
  startMinuteRest(telegram);
  assert.deepEqual([...page.sessionStorage.map], before);
});

test('uncertain pending state offers explicit exit button that clears pendingKey without resending', async () => {
  const acct = 'luan';
  const oldId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const payload = C.serializePayload('workout', { date: today(), session: SAMPLE.next, complete: true, exercises: [] }, oldId);
  const storage = storageWith({
    ...standaloneDraft(acct, today(), SAMPLE.next, { id: oldId }),
    [`shape-standalone:pending:v1:${acct}`]: { id: oldId, json: payload.json },
  });
  const p = await bootStandalone({
    storage,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/workouts/')) return jsonRes(500, { error: 'boom' });
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Confirmação pendente');
  const exitBtn = button(p.view, 'Já conferi na planilha — voltar à ficha');
  assert.ok(exitBtn, 'explicit exit button rendered in uncertain state');
  assert.deepEqual(queuedKeys(storage), [], 'legacy record is not copied into the queue');
  exitBtn.click();
  assert.equal(storage.getItem(`shape-standalone:pending:v1:${acct}`), null, 'pendingKey cleared');
  assert.deepEqual(queuedKeys(storage), []);
  assert.equal(p.doc.getElementById('dock').hidden, false);
  // Draft id was rotated so the old id will not be resent
  const draftKey = Object.keys(standaloneDraft(acct, today(), SAMPLE.next))[0];
  const savedDraft = JSON.parse(storage.getItem(draftKey));
  assert.notEqual(savedDraft.id, oldId);
});

test('POST /api/workouts 422 finishes as rejected directly without calling checkPending, and missing offers Voltar ao rascunho', async () => {
  const acct = 'luan';
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next));
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') {
        assert.deepEqual(queuedKeys(storage).map(k => JSON.parse(storage.getItem(k)).json), [init.body], 'queued before POST');
        return jsonRes(422, { code: 'invalid_payload' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  assert.deepEqual(queuedKeys(storage), []);
  p.press(); // Revisar treino
  p.timers.run(1000);
  assert.equal(p.review.hidden, false);
  assert.doesNotMatch(p.say(), /o bot confirma/i);
  p.press(); // Enviar
  await flush();
  assert.equal(p.calls.filter((c) => c.url.startsWith('/api/workouts/')).length, 0, 'no GET checkPending on 422');
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino recusado');
  assert.equal(storage.getItem(`shape-standalone:pending:v1:${acct}`), null);
  assert.deepEqual(queuedKeys(storage), [], 'rejected item leaves the queue');

  // Also verify missing state has "Voltar ao rascunho" preserving draft
  const missId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const payload = C.serializePayload('workout', { date: today(), session: SAMPLE.next, complete: true, exercises: [] }, missId);
  const storage2 = storageWith({
    ...standaloneDraft(acct, today(), SAMPLE.next, { id: missId }),
    [`shape-standalone:pending:v1:${acct}`]: { id: missId, json: payload.json },
  });
  const p2 = await bootStandalone({
    storage: storage2,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/workouts/')) return jsonRes(200, { status: 'missing' });
      throw new Error('unexpected ' + url);
    },
  });
  assert.deepEqual(queuedKeys(storage2), []);
  const backBtn = button(p2.view, 'Voltar ao rascunho');
  assert.ok(backBtn);
  backBtn.click();
  assert.equal(storage2.getItem(`shape-standalone:pending:v1:${acct}`), null);
  assert.deepEqual(queuedKeys(storage2), []);
  const draftKey = Object.keys(standaloneDraft(acct, today(), SAMPLE.next))[0];
  assert.ok(storage2.getItem(draftKey), 'draft preserved');
});

test('POST /api/workouts 409 submission_conflict preserves draft, skips checkPending, and rotates id on return', async () => {
  const acct = 'luan';
  const origId = 'cccccccccccccccccccccccccccccccc';
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: origId }));
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') {
        assert.deepEqual(queuedKeys(storage), [queuePrefix + origId], 'queued before POST');
        return jsonRes(409, { code: 'submission_conflict' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  assert.deepEqual(queuedKeys(storage), []);
  p.press();
  p.timers.run(1000);
  p.press();
  await flush();
  assert.equal(p.calls.filter((c) => c.url.startsWith('/api/workouts/')).length, 0, 'no checkPending on submission_conflict');
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Conflito no envio');
  assert.equal(JSON.parse(storage.getItem(queuePrefix + origId)).conflict, true, 'conflict kept in the queue');
  const backBtn = button(p.view, 'Voltar ao rascunho');
  assert.ok(backBtn);
  backBtn.click();
  assert.equal(storage.getItem(`shape-standalone:pending:v1:${acct}`), null);
  assert.deepEqual(queuedKeys(storage), [], 'conflict leaves the queue on return');
  const draftKey = Object.keys(standaloneDraft(acct, today(), SAMPLE.next))[0];
  const savedDraft = JSON.parse(storage.getItem(draftKey));
  assert.ok(savedDraft, 'draft preserved');
  assert.notEqual(savedDraft.id, origId, 'draft id rotated for resend');
});

test('POST /api/workouts 409 account locks current tab without overwriting other account sessionKey', async () => {
  const acct = 'luan';
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next));
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') {
        // Another tab switched to account B before this request returned
        storage.setItem(SESSION_KEY, JSON.stringify({ account: 'other', catalog: workoutCatalog() }));
        return jsonRes(409, { code: 'account' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  p.press();
  p.timers.run(1000);
  p.press();
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'other', 'other account sessionKey preserved');
});


function submitWorkout(page) {
  page.press();
  page.timers.run(1000);
  page.press();
}

test('offline submission survives an offline reload and repeated online events drain it once', async () => {
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next));
  let reachable = true;
  const fetch = async (url) => {
    if (!reachable) throw new Error('offline');
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    assert.equal(url, '/api/workouts');
    return jsonRes(200, { status: 'saved' });
  };
  const first = await bootStandalone({ storage, fetch, online: false });
  submitWorkout(first);
  assert.equal(first.doc.getElementById('standalone-title').textContent, 'Aguardando conexão');
  assert.equal(first.calls.length, 1);
  const [key] = queuedKeys(storage);
  const entry = JSON.parse(storage.getItem(key));
  reachable = false;
  const second = await bootStandalone({ storage, fetch, online: false });
  assert.match(second.view.textContent, /Aguardando conexão/);
  reachable = true;
  second.ctx.navigator.onLine = true;
  second.pageEvent('online');
  second.pageEvent('online');
  await flush();
  assert.deepEqual(second.calls.filter(c => c.method === 'POST').map(c => c.body), [entry.json]);
  assert.equal(JSON.parse(entry.json).id, entry.id);
  assert.match(second.view.textContent, /Sincronizado/);
  first.storageEvent(key);
  assert.doesNotMatch(first.view.textContent, /Aguardando conexão/);
  assert.deepEqual(queuedKeys(storage), []);
});

test('lost response and expired session replay the original payload after login', async () => {
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next));
  const committed = new Set();
  let attempts = 0;
  const p = await bootStandalone({ storage, fetch: async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    if (url === '/api/session') return jsonRes(200, {});
    assert.equal(url, '/api/workouts');
    attempts++;
    if (attempts === 2) return jsonRes(401, {});
    committed.add(JSON.parse(init.body).id);
    if (attempts === 1) throw new Error('lost response');
    return jsonRes(200, { status: 'saved' });
  } });
  submitWorkout(p);
  await flush();
  assert.match(p.view.textContent, /Aguardando conexão/);
  p.pageEvent('online');
  await flush();
  assert.match(p.view.textContent, /Entrar no Shape/);
  assert.equal(queuedKeys(storage).length, 1);
  p.doc.getElementById('standalone-code').value = 'individual-code';
  p.view.querySelector('.standalone-login').submit();
  await flush();
  assert.equal(attempts, 3);
  assert.equal(committed.size, 1);
  assert.equal(new Set(p.calls.filter(c => c.url === '/api/workouts').map(c => c.body)).size, 1);
  assert.match(p.view.textContent, /Sincronizado/);
  assert.deepEqual(queuedKeys(storage), []);
});

test('two tabs observe queued items by storage event and drain only their account', async () => {
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next));
  const posts = [];
  const fetch = async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    posts.push(JSON.parse(init.body).id);
    return jsonRes(200, { status: 'saved' });
  };
  const writer = await bootStandalone({ storage, fetch, online: false });
  const reader = await bootStandalone({ storage, fetch, online: false });
  submitWorkout(writer);
  const [key] = queuedKeys(storage);
  reader.storageEvent(key);
  assert.match(reader.view.textContent, /Aguardando conexão/);
  const first = JSON.parse(storage.getItem(key));
  const id = 'dddddddddddddddddddddddddddddddd';
  const second = C.serializePayload('workout', { date: today(), session: SAMPLE.sessions[1], complete: true, exercises: [] }, id);
  storage.setItem(queuePrefix + id, JSON.stringify({ id, json: second.json, created: first.created + 1 }));
  const foreign = key.replace(':luan:', ':other:');
  storage.setItem(foreign, JSON.stringify(first));
  reader.ctx.navigator.onLine = true;
  reader.pageEvent('online');
  await flush();
  assert.deepEqual(posts, [first.id, id]);
  assert.deepEqual(queuedKeys(storage), []);
  assert.ok(storage.getItem(foreign));
});

const DRAFT_KEY = Object.keys(standaloneDraft('luan', today(), SAMPLE.next))[0];
function notedCards(note) {
  const cards = C.planCards(SAMPLE, SAMPLE.next);
  cards[0].sets = [{ kg: '60', reps: '8', rir: '1' }];
  cards[0].note = note;
  return cards;
}
const noteOf = (json) => JSON.parse(json).args.exercises.find(e => e.note)?.note;

/** Tab A boots with version A; tab B saved version B under the same id before A queued. */
async function divergentTabs(fetch) {
  const id = 'e'.repeat(32);
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next, { id, cards: notedCards('versão A') }));
  const a = await bootStandalone({ storage, fetch, online: false });
  storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, savedAt: 2, id, date: today(), session: SAMPLE.next, complete: true, cards: notedCards('versão B') }));
  const b = await bootStandalone({ storage, fetch, online: false });
  return { id, storage, a, b };
}

function savingFetch(posts) {
  return async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    assert.equal(url, '/api/workouts');
    posts.push(init.body);
    return jsonRes(200, { status: 'saved' });
  };
}

test('two tabs queueing different versions under one id keep both until the user chooses', async () => {
  const posts = [];
  const { id, storage, a, b } = await divergentTabs(savingFetch(posts));
  submitWorkout(a);
  assert.deepEqual(queuedKeys(storage), [queuePrefix + id]);
  const versionA = JSON.parse(storage.getItem(queuePrefix + id)).json;
  assert.equal(noteOf(versionA), 'versão A');
  // Tab B has not seen the storage event and submits its own version of the same draft.
  submitWorkout(b);
  assert.equal(b.doc.getElementById('standalone-title').textContent, 'Duas versões deste treino');
  assert.equal(JSON.parse(storage.getItem(queuePrefix + id)).json, versionA, 'version A untouched');
  const twinKey = queuedKeys(storage).find(k => k !== queuePrefix + id);
  const twin = JSON.parse(storage.getItem(twinKey));
  assert.equal(twin.held, true);
  assert.notEqual(twin.id, id);
  assert.equal(noteOf(twin.json), 'versão B');
  assert.equal(JSON.parse(twin.json).id, twin.id);
  // A held version is never sent on its own, even when the connection comes back.
  b.ctx.navigator.onLine = true;
  b.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A']);
  assert.match(b.view.textContent, /Duas versões deste treino/);
  button(b.view, 'Enviar esta versão também').click();
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A', 'versão B']);
  assert.deepEqual(queuedKeys(storage), []);
});

test('choosing only the queued version sends it and keeps the other tab edits as a draft', async () => {
  const posts = [];
  const { id, storage, a, b } = await divergentTabs(savingFetch(posts));
  submitWorkout(a);
  submitWorkout(b);
  b.ctx.navigator.onLine = true;
  button(b.view, 'Manter só a versão da fila').click();
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A']);
  assert.deepEqual(queuedKeys(storage), []);
  const draft = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(draft.cards[0].note, 'versão B', 'tab B edits survive');
  assert.notEqual(draft.id, id);
});

test('saving a queued version never clears a different draft that shares its id', async () => {
  const posts = [];
  const { id, storage, a, b } = await divergentTabs(savingFetch(posts));
  submitWorkout(a);
  // Tab B drains the item tab A queued while still holding its own edits under the same id.
  b.ctx.navigator.onLine = true;
  b.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A']);
  assert.deepEqual(queuedKeys(storage), []);
  const draft = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(draft.cards[0].note, 'versão B', 'tab B edits survive the cleanup');
  assert.notEqual(draft.id, id, 'kept draft gets a new id so it is not a replay');

  // Same cleanup from the sending tab: a late save from another tab under the old id survives.
  const posts2 = [];
  const solo = await divergentTabs(savingFetch(posts2));
  submitWorkout(solo.a);
  solo.storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, savedAt: 3, id: solo.id, date: today(), session: SAMPLE.next, complete: true, cards: notedCards('versão B') }));
  solo.a.ctx.navigator.onLine = true;
  solo.a.pageEvent('online');
  await flush();
  assert.deepEqual(posts2.map(noteOf), ['versão A']);
  const kept = JSON.parse(solo.storage.getItem(DRAFT_KEY));
  assert.equal(kept.cards[0].note, 'versão B');
  assert.notEqual(kept.id, solo.id);
});

test('a sent draft that still matches the saved payload is cleared', async () => {
  const posts = [];
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next, { cards: notedCards('única') }));
  const p = await bootStandalone({ storage, fetch: savingFetch(posts) });
  submitWorkout(p);
  await flush();
  assert.deepEqual(posts.map(noteOf), ['única']);
  assert.equal(storage.getItem(DRAFT_KEY), null);
  assert.deepEqual(queuedKeys(storage), []);
});

test('draining a queued version never writes a stale tab copy over a newer edit in the draft slot', async () => {
  const posts = [];
  const { id, storage, a, b } = await divergentTabs(savingFetch(posts));
  // Tab A queues version A offline, goes back to the form and keeps editing (version C, same id).
  submitWorkout(a);
  storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, savedAt: 5, id, date: today(), session: SAMPLE.next, complete: true, cards: notedCards('versão C') }));
  // Tab B still holds its older version B in memory and drains the queue.
  b.ctx.navigator.onLine = true;
  b.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A']);
  const slot = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(slot.cards[0].note, 'versão C', 'the newest unsent edit survives the cleanup');
  assert.notEqual(slot.id, id, 'kept draft gets a new id so it is not a replay');

  // Both tabs closed; a new tab reopens from storage with the connection up.
  const reopened = await bootStandalone({ storage, fetch: savingFetch(posts), online: true });
  reopened.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A'], 'nothing is sent again on reopen');
  assert.deepEqual(queuedKeys(storage), []);
  const draft = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(draft.cards[0].note, 'versão C');
  assert.equal(draft.id, slot.id);
});

test('two divergent versions survive closing both tabs: queued one sent once, held one waits for a choice', async () => {
  const posts = [];
  const { id, storage, a, b } = await divergentTabs(savingFetch(posts));
  submitWorkout(a);
  submitWorkout(b);
  const heldKey = queuedKeys(storage).find(k => k !== queuePrefix + id);
  // Both tabs closed before reconnecting; a new tab reopens online.
  const reopened = await bootStandalone({ storage, fetch: savingFetch(posts), online: true });
  reopened.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A'], 'only the queued version is sent, once');
  assert.deepEqual(queuedKeys(storage), [heldKey], 'held version still on the device');
  assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).cards[0].note, 'versão B', 'tab B draft kept');
  assert.equal(reopened.doc.getElementById('standalone-title').textContent, 'Duas versões deste treino');
  // The sheet keeps one record per date and session: the choice must not promise two records.
  assert.match(reopened.view.textContent, /substitui/);
  assert.doesNotMatch(reopened.view.textContent, /Enviar as duas versões/);
  button(reopened.view, 'Manter só a versão da fila').click();
  await flush();
  assert.deepEqual(posts.map(noteOf), ['versão A']);
  assert.deepEqual(queuedKeys(storage), []);
  assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).cards[0].note, 'versão B', 'unsent version kept as a draft');
});

test('a submission conflict on one queued item does not block the next ready item', async () => {
  const conflictId = 'a'.repeat(32);
  const readyId = 'b'.repeat(32);
  const first = C.serializePayload('workout', { date: today(), session: SAMPLE.next, complete: true, exercises: [] }, conflictId);
  const second = C.serializePayload('workout', { date: today(), session: SAMPLE.sessions[1], complete: true, exercises: [] }, readyId);
  const storage = storageWith({
    [queuePrefix + conflictId]: { id: conflictId, json: first.json, created: 1 },
    [queuePrefix + readyId]: { id: readyId, json: second.json, created: 2 },
  });
  const posts = [];
  const p = await bootStandalone({ storage, fetch: async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    assert.equal(url, '/api/workouts');
    const id = JSON.parse(init.body).id;
    posts.push(id);
    return id === conflictId ? jsonRes(409, { code: 'submission_conflict' }) : jsonRes(200, { status: 'saved' });
  } });
  await flush();
  assert.deepEqual(posts, [conflictId, readyId]);
  assert.deepEqual(queuedKeys(storage), [queuePrefix + conflictId]);
  assert.equal(JSON.parse(storage.getItem(queuePrefix + conflictId)).conflict, true);
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Conflito no envio');
});

test('saving from review replaces a corrupt pending record and sends the workout once', async () => {
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next));
  const p = await bootStandalone({ storage, fetch: async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    if (url === '/api/workouts' && init.method === 'POST') {
      assert.equal(queuedKeys(storage).length, 1, 'queued before POST');
      return jsonRes(200, { status: 'saved' });
    }
    throw new Error('unexpected ' + url);
  } });
  p.press();
  p.timers.run(1000);
  storage.setItem('shape-standalone:pending:v1:luan', '{}');
  assert.deepEqual(queuedKeys(storage), []);
  p.press();
  await flush();
  assert.deepEqual(queuedKeys(storage), [], 'saved item leaves the queue');
  assert.deepEqual(p.calls.filter(c => c.url.startsWith('/api/workouts')).map(c => [c.method, c.url]),
    [['POST', '/api/workouts']]);
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino salvo');
});

test('finishPending(saved) triggers best-effort GET /api/catalog refresh updating sessionKey', async () => {
  const acct = 'luan';
  let catalogCalls = 0;
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next));
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') {
        catalogCalls++;
        return jsonRes(200, { account: acct, catalog: workoutCatalog({ next: catalogCalls === 1 ? SAMPLE.next : SAMPLE.sessions[1] }) });
      }
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      throw new Error('unexpected ' + url);
    },
  });
  p.press();
  p.timers.run(1000);
  p.press();
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino salvo');
  assert.equal(catalogCalls, 2, 'refreshed catalog after save');
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).catalog.next, SAMPLE.sessions[1]);
});

test('in-flight loadStandalone(false) does not reopen session if another tab locked sessionKey, and logout waits for DELETE', async () => {
  let resolveCatalog;
  const storage = storageWith();
  const p = await bootStandalone({
    storage,
    noFlush: true,
    fetch: (url) => {
      if (url === '/api/catalog') {
        return new Promise((r) => { resolveCatalog = () => r(jsonRes(200, { account: 'luan', catalog: workoutCatalog() })); });
      }
      throw new Error('unexpected ' + url);
    },
  });
  // Another tab logs out while GET /api/catalog is in flight
  storage.setItem(SESSION_KEY, JSON.stringify({ locked: true }));
  resolveCatalog();
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.deepEqual(JSON.parse(storage.getItem(SESSION_KEY)), { locked: true });

  // Verify logoutStandalone holds standaloneBusy until DELETE /api/session settles
  let resolveDelete;
  const p2 = await bootStandalone({
    fetch: (url, init) => {
      if (url === '/api/catalog') return Promise.resolve(jsonRes(200, { account: 'luan', catalog: workoutCatalog() }));
      if (url === '/api/session' && init.method === 'DELETE') {
        return new Promise((r) => { resolveDelete = () => r(jsonRes(204, null)); });
      }
      throw new Error('unexpected ' + url);
    },
  });
  button(p2.doc.querySelector('.standalone-controls'), 'Sair').click();
  await flush(1);
  const submitBtn = p2.view.querySelector('.standalone-login button');
  assert.equal(submitBtn.disabled, true, 'login button disabled while DELETE /api/session is in flight');
  resolveDelete();
  await flush();
  assert.equal(submitBtn.disabled, false, 'login button re-enabled after DELETE /api/session settles');
});

test('login 502 preserves offline snapshot, 429 shows rate-limit message, and #standalone-code trims with maxlength 256', async () => {
  const snapshot = { account: 'luan', catalog: workoutCatalog() };
  const storage = storageWith({ [SESSION_KEY]: snapshot });
  let postStatus = 502;
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(401, { code: 'unauthorized' });
      if (url === '/api/session' && init.method === 'POST') return jsonRes(postStatus, { code: postStatus === 429 ? 'rate_limited' : 'bad_gateway' });
      throw new Error('unexpected ' + url);
    },
  });
  // Restore valid offline snapshot in storage to simulate transient 502 on login
  storage.setItem(SESSION_KEY, JSON.stringify(snapshot));
  const input = p.doc.getElementById('standalone-code');
  assert.equal(input.getAttribute('maxlength'), '256');
  input.value = '   my-secret-code-12345678901234567890   ';
  p.view.querySelector('.standalone-login').submit();
  await flush();
  const postCall = p.calls.find((c) => c.url === '/api/session' && c.method === 'POST');
  assert.equal(JSON.parse(postCall.body).code, 'my-secret-code-12345678901234567890', 'trimmed code sent');
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'luan', '502 does not overwrite offline snapshot with locked');

  // Now test 429 rate-limit message
  postStatus = 429;
  const input2 = p.doc.getElementById('standalone-code');
  input2.value = 'another-code-12345678901234567890';
  p.view.querySelector('.standalone-login').submit();
  await flush();
  assert.match(p.say(), /Muitas tentativas/i);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'luan', '429 does not overwrite offline snapshot with locked');
});

test('standalone workout undo: requires inline confirmation (no window.confirm), sends POST /undo and locks into undone state', async () => {
  const acct = 'luan';
  const subId = '11111111111111111111111111111111';
  let catalogCalls = 0;
  let nativeConfirmCalled = false;
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId }));
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') {
        catalogCalls++;
        return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      }
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId}/undo` && init.method === 'POST') return jsonRes(200, { status: 'undone' });
      throw new Error('unexpected ' + url);
    },
  });
  p.ctx.confirm = () => { nativeConfirmCalled = true; return true; };

  submitWorkout(p);
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino salvo');
  const undoBtn = button(p.view, 'Desfazer treino');
  assert.ok(undoBtn, 'Desfazer treino button shown after confirmed save');

  // First click opens inline confirmation without calling /undo or window.confirm
  undoBtn.click();
  assert.equal(nativeConfirmCalled, false, 'must not call native window.confirm');
  assert.equal(p.calls.filter((c) => c.url.endsWith('/undo')).length, 0, 'no undo call before confirmation');
  const confirmBtn = button(p.view, 'Confirmar desfazimento');
  assert.ok(confirmBtn);
  assert.equal(p.doc.activeElement, confirmBtn, 'moves focus to confirmation button');
  assert.ok(button(p.view, 'Cancelar'));

  // Canceling returns to saved state without calling /undo and restores focus
  button(p.view, 'Cancelar').click();
  assert.equal(p.calls.filter((c) => c.url.endsWith('/undo')).length, 0);
  const restoredUndoBtn = button(p.view, 'Desfazer treino');
  assert.ok(restoredUndoBtn);
  assert.equal(p.doc.activeElement, restoredUndoBtn, 'restores focus to Desfazer treino on cancel');

  // Confirming sends POST /api/workouts/{id}/undo with {} and X-Shape-Account
  restoredUndoBtn.click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();

  const undoCalls = p.calls.filter((c) => c.url === `/api/workouts/${subId}/undo`);
  assert.equal(undoCalls.length, 1);
  assert.equal(undoCalls[0].method, 'POST');
  assert.equal(undoCalls[0].body, '{}');
  assert.equal(undoCalls[0].headers['Content-Type'], 'application/json');
  assert.equal(undoCalls[0].headers['X-Shape-Account'], acct);
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino desfeito');
  assert.match(p.view.textContent, /removido da planilha/i);
  assert.equal(button(p.view, 'Desfazer treino'), undefined, 'cannot undo the same workout twice');
  assert.equal(button(p.view, 'Confirmar desfazimento'), undefined);
  assert.equal(catalogCalls, 3, 'refreshes catalog after undo');
});

test('standalone workout undo: disables buttons during request, prevents double submit, and handles server undone status on GET', async () => {
  const acct = 'luan';
  const subId = '22222222222222222222222222222222';
  let resolveUndo;
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId }));
  const p = await bootStandalone({
    storage,
    fetch: (url, init) => {
      if (url === '/api/catalog') return Promise.resolve(jsonRes(200, { account: acct, catalog: workoutCatalog() }));
      if (url === '/api/workouts' && init.method === 'POST') return Promise.resolve(jsonRes(200, { status: 'saved' }));
      if (url === `/api/workouts/${subId}/undo` && init.method === 'POST') {
        return new Promise((r) => { resolveUndo = () => r(jsonRes(200, { status: 'undone' })); });
      }
      throw new Error('unexpected ' + url);
    },
  });

  submitWorkout(p);
  await flush();
  button(p.view, 'Desfazer treino').click();
  const confirmBtn = button(p.view, 'Confirmar desfazimento');
  confirmBtn.click();

  const loadingBtn = button(p.view, 'Desfazendo treino…');
  assert.ok(loadingBtn, 'shows loading label while undo is in flight');
  assert.equal(loadingBtn.disabled, true);
  assert.equal(loadingBtn.getAttribute('aria-busy'), 'true');
  assert.equal(button(p.view, 'Cancelar').disabled, true);
  assert.equal(button(p.view, 'Voltar à ficha').disabled, true);

  // Second click while loading must not fire a duplicate POST
  loadingBtn.click();
  await flush(1);
  assert.equal(p.calls.filter((c) => c.url.endsWith('/undo')).length, 1);

  resolveUndo();
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino desfeito');
  assert.equal(button(p.view, 'Desfazer treino'), undefined);

  // GET /api/workouts/{id} returning status=undone finishes cleanly as undone without undo button
  const undoneId = '33333333333333333333333333333333';
  const payload = C.serializePayload('workout', { date: today(), session: SAMPLE.next, complete: true, exercises: [] }, undoneId);
  const storage2 = storageWith({
    ...standaloneDraft(acct, today(), SAMPLE.next, { id: undoneId }),
    [`shape-standalone:pending:v1:${acct}`]: { id: undoneId, json: payload.json },
  });
  const p2 = await bootStandalone({
    storage: storage2,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === `/api/workouts/${undoneId}`) return jsonRes(200, { status: 'undone' });
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(p2.doc.getElementById('standalone-title').textContent, 'Treino desfeito');
  assert.equal(button(p2.view, 'Desfazer treino'), undefined);
});

test('standalone workout undo: handles offline, timeout/network error, 5xx, 409/404 and 401 without corrupting other drafts', async () => {
  const acct = 'luan';
  const otherSession = SAMPLE.sessions[1];
  const otherDraftKey = Object.keys(standaloneDraft(acct, today(), otherSession))[0];

  // 1) Offline before click, then timeout (online), then 500, then 503, then 409 not_latest
  const subId = '44444444444444444444444444444444';
  let mode = 'timeout';
  const storage = storageWith({
    ...standaloneDraft(acct, today(), SAMPLE.next, { id: subId }),
    ...standaloneDraft(acct, today(), otherSession, { cards: notedCards('outro rascunho') }),
  });
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId}/undo`) {
        if (mode === 'timeout') throw new Error('timeout');
        if (mode === '500') return jsonRes(500, { error: 'boom' });
        if (mode === '503') return jsonRes(503, { status: 'uncertain' });
        if (mode === '409') return jsonRes(409, { status: 'rejected', code: 'not_latest' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  submitWorkout(p);
  await flush();
  const otherBefore = storage.getItem(otherDraftKey);
  assert.equal(JSON.parse(otherBefore).cards[0].note, 'outro rascunho');

  // Offline check: does not call fetch
  p.ctx.navigator.onLine = false;
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  assert.equal(p.calls.filter((c) => c.url.endsWith('/undo')).length, 0, 'offline blocks undo request');
  assert.match(p.view.querySelector('[role="alert"]').textContent, /Sem conexão/i);
  assert.ok(button(p.view, 'Desfazer treino'), 'undo remains available once back online');

  // Timeout while online -> neutral message (never claims offline)
  p.ctx.navigator.onLine = true;
  mode = 'timeout';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.equal(
    p.view.querySelector('[role="alert"]').textContent,
    'Não foi possível confirmar o desfazimento. Confira a planilha ou tente novamente.',
  );
  assert.ok(button(p.view, 'Desfazer treino'));

  // 500 error
  mode = '500';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p.view.querySelector('[role="alert"]').textContent, /Erro no servidor/i);
  assert.ok(button(p.view, 'Desfazer treino'));

  // 503 uncertain
  mode = '503';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p.view.querySelector('[role="alert"]').textContent, /Não foi possível confirmar/i);
  assert.ok(button(p.view, 'Desfazer treino'));

  // 409 not_latest -> marks unavailable and hides undo button
  mode = '409';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p.view.querySelector('[role="alert"]').textContent, /registro mais recente/i);
  assert.equal(button(p.view, 'Desfazer treino'), undefined);
  assert.equal(storage.getItem(otherDraftKey), otherBefore, 'other draft untouched across undo errors');

  // 2) 409 undo_rejected -> marks unavailable and hides undo button
  const subIdRejected = '51515151515151515151515151515151';
  const pRejected = await bootStandalone({
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subIdRejected })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subIdRejected}/undo`) return jsonRes(409, { status: 'rejected', code: 'undo_rejected' });
      throw new Error('unexpected ' + url);
    },
  });
  submitWorkout(pRejected);
  await flush();
  button(pRejected.view, 'Desfazer treino').click();
  button(pRejected.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(pRejected.view.querySelector('[role="alert"]').textContent, /Não foi possível desfazer este treino na planilha/i);
  assert.equal(button(pRejected.view, 'Desfazer treino'), undefined);

  // 3) 409 account -> locks current tab without overwriting other account sessionKey
  const subIdAccount = '52525252525252525252525252525252';
  const storageAccount = storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subIdAccount }));
  const pAccount = await bootStandalone({
    storage: storageAccount,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subIdAccount}/undo`) {
        storageAccount.setItem(SESSION_KEY, JSON.stringify({ account: 'other', catalog: workoutCatalog() }));
        return jsonRes(409, { status: 'rejected', code: 'account' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  submitWorkout(pAccount);
  await flush();
  button(pAccount.view, 'Desfazer treino').click();
  button(pAccount.view, 'Confirmar desfazimento').click();
  await flush();
  assert.equal(pAccount.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.match(pAccount.view.textContent, /sessão mudou para outra conta/i);
  assert.equal(JSON.parse(storageAccount.getItem(SESSION_KEY)).account, 'other', 'other account sessionKey preserved');

  // 4) 404 not found -> unavailable
  const subId404 = '55555555555555555555555555555555';
  const p404 = await bootStandalone({
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId404 })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId404}/undo`) return jsonRes(404, { status: 'rejected', code: 'unavailable' });
      throw new Error('unexpected ' + url);
    },
  });
  submitWorkout(p404);
  await flush();
  button(p404.view, 'Desfazer treino').click();
  button(p404.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p404.view.querySelector('[role="alert"]').textContent, /não está mais disponível/i);
  assert.equal(button(p404.view, 'Desfazer treino'), undefined);

  // 3) 401 unauthorized -> locks standalone session without losing drafts
  const subId401 = '66666666666666666666666666666666';
  const storage401 = storageWith({
    ...standaloneDraft(acct, today(), SAMPLE.next, { id: subId401 }),
    ...standaloneDraft(acct, today(), otherSession, { cards: notedCards('rascunho seguro') }),
  });
  const p401 = await bootStandalone({
    storage: storage401,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId401}/undo`) return jsonRes(401, { status: 'rejected', code: 'session' });
      throw new Error('unexpected ' + url);
    },
  });
  submitWorkout(p401);
  await flush();
  const other401Before = storage401.getItem(otherDraftKey);
  assert.equal(JSON.parse(other401Before).cards[0].note, 'rascunho seguro');
  button(p401.view, 'Desfazer treino').click();
  button(p401.view, 'Confirmar desfazimento').click();
  await flush();
  assert.equal(p401.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.match(p401.view.textContent, /sessão expirou/i);
  assert.equal(storage401.getItem(otherDraftKey), other401Before, 'drafts preserved after 401 on undo');
});

test('standalone offline queue never exposes or invokes undo for unsynced workouts', async () => {
  const acct = 'luan';
  const subId = '77777777777777777777777777777777';
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId }));
  const p = await bootStandalone({
    storage,
    online: false,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      throw new Error('unexpected ' + url);
    },
  });
  submitWorkout(p);
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Aguardando conexão');
  assert.equal(button(p.view, 'Desfazer treino'), undefined, 'unsynced queued workout never offers undo');
  assert.equal(p.calls.filter((c) => c.url.includes('/undo')).length, 0);
});

test('Telegram mode is unaffected and never renders standalone undo controls or calls /undo', async () => {
  const fetchCalls = [];
  const app = await boot({
    globals: {
      fetch: async (url) => { fetchCalls.push(url); return jsonRes(200, {}); },
    },
  });
  const repeatBtn = app.doc.querySelector('.repeat');
  assert.ok(repeatBtn, 'repeat button available in Telegram workout form');
  repeatBtn.click();
  app.press();
  app.timers.run(1000);
  app.press();
  await flush();
  assert.equal(app.tg.sent.length, 1, 'Telegram mode still sends via sendData');
  assert.equal(button(app.doc, 'Desfazer treino'), undefined);
  assert.equal(fetchCalls.filter((u) => String(u).includes('/undo')).length, 0);
});
