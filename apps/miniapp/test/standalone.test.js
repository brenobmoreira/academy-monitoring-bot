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
    calls.push({
      url,
      method: init && init.method,
      body: init && init.body,
      headers: (init && init.headers) || {},
      credentials: init && init.credentials,
    });
    return opts.fetch(url, init);
  };

  const windowListeners = {};
  const ctx = {
    document: doc,
    Element: FakeElement,
    HTMLDialogElement: opts.dialogs ? class { showModal() {} } : undefined,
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
  for (const [filename, source] of opts.prelude || []) vm.runInContext(source, ctx, { filename });
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(opts.noFlush ? 2 : 16);

  return {
    doc,
    ctx,
    timers,
    storage,
    sessionStorage,
    calls,
    storageEvent(key, oldValue = null) {
      for (const listener of windowListeners.storage || []) listener({ key, oldValue, newValue: storage.getItem(key) });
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
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      throw new Error('unexpected ' + url);
    },
  });
  const catalogCalls = p.calls.filter((c) => c.url === '/api/catalog');
  assert.equal(catalogCalls.length, 1, `say=${p.say()} view=${p.view.textContent}`);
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

test('workout trail follows confirmation through typing, reloading and editing a previous set', async () => {
  let page = await restPilot({ dialogs: true });
  const card = () => page.view.querySelector('.card');
  const pills = () => card().querySelectorAll('.set-pill');
  const confirm = () => card().querySelector('.confirm-set-btn');
  const check = (n) => {
    const current = pills().filter(p => p.classList.contains('is-current'));
    assert.equal(current.length, 1);
    assert.equal(pills().indexOf(current[0]) + 1, n);
    assert.equal(current[0].getAttribute('aria-current'), 'step');
    assert.equal(current[0].classList.contains('is-done'), false);
    assert.match(page.doc.getElementById('daily-entry').textContent, new RegExp('Série ' + n + ' de 2'));
  };
  typeInput(card().querySelectorAll('.step-input')[0], '32,5');
  typeInput(card().querySelectorAll('.step-input')[1], '9');
  assert.match(confirm().textContent, /^Confirmar série 1/);
  check(1);
  page.timers.run(900);
  page = await restPilot({ dialogs: true, storage: page.storage });
  check(1);
  assert.equal(card().querySelector('.step-input').value, '32,5');
  confirm().click();
  restBar(page).querySelector('.rest-skip').click();
  check(2);
  assert.equal(pills()[0].classList.contains('is-done'), true);
  assert.equal(card().querySelector('.set').hidden, true, 'a previous editor cannot masquerade as series 2');
  assert.match(confirm().textContent, /^Repetir 32,5 kg × 9/);
  pills()[0].click();
  assert.equal(card().querySelector('.set').hidden, false);
  assert.equal(confirm().textContent, 'Voltar à série 2');
  typeInput(card().querySelector('.step-input'), '35');
  confirm().click();
  assert.equal(restBar(page).hidden, true, 'returning from an edit never confirms the next series');
  assert.equal(card().querySelectorAll('.set').length, 1);
  assert.match(confirm().textContent, /^Repetir 35 kg × 9/);
  check(2);
  pills()[1].click();
  const rows = card().querySelectorAll('.set');
  assert.equal(rows[0].hidden, true);
  assert.equal(rows[1].hidden, false);
  assert.equal(rows[1].querySelector('.step-input').getAttribute('placeholder'), '35');
  assert.ok(page.doc.activeElement === rows[1].querySelector('.step-input'));
  assert.deepEqual(queuedKeys(page.storage), []);
  assert.equal(page.calls.filter(c => c.method === 'POST').length, 0);
});

test('workout trail distinguishes a filled suggestion from a confirmed set', async () => {
  const page = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  const first = () => page.view.querySelector('.card');
  first().querySelector('.suggest-chip').click();
  const row = first().querySelectorAll('.set-pill');
  assert.equal(row[0].classList.contains('is-current'), true);
  assert.equal(row[0].classList.contains('is-done'), false);
  assert.equal(row[1].classList.contains('is-current'), false);
  assert.match(first().querySelector('.confirm-set-btn').textContent, /^Confirmar série 1/);
  assert.equal(restBar(page).hidden, true);
});

test('daily entry tracks confirmed sets, a restored break and account scope', async () => {
  const page = await restPilot({ dialogs: true });
  const entry = p => p.doc.getElementById('daily-entry');
  assert.match(entry(page).textContent, /Começar treino/);
  page.view.querySelector('.confirm-set-btn').click();
  assert.match(entry(page).textContent, /Voltar ao descanso/);
  const resumed = await restPilot({ dialogs: true, storage: page.storage, sessionStorage: page.sessionStorage });
  assert.match(entry(resumed).textContent, /Voltar ao descanso/);
  restBar(resumed).querySelector('.rest-skip').click();
  assert.match(entry(resumed).textContent, /Série 2 de 2.*Continuar treino/);
  const other = await restPilot({ dialogs: true, storage: page.storage, account: 'other' });
  assert.match(entry(other).textContent, /Série 1 de 2.*Começar treino/);
  assert.deepEqual(queuedKeys(page.storage), []);
});

test('daily entry only advances repeated sets after explicit completion on the card', async () => {
  const page = await restPilot({ dialogs: true });
  const entry = page.doc.getElementById('daily-entry');
  page.view.querySelector('.repeat').click();
  assert.match(entry.textContent, /Série 1 de 2.*Supino/);
  const finish = page.view.querySelector('.confirm-set-btn');
  assert.equal(finish.textContent, 'Concluir exercício');
  finish.click();
  assert.match(entry.textContent, /Remada curvada/);
  const resumed = await restPilot({ dialogs: true, storage: page.storage });
  assert.match(resumed.doc.getElementById('daily-entry').textContent, /Remada curvada/);
});

test('an invalid edit to a confirmed RIR blocks the next set and remains editable', async () => {
  const page = await restPilot({ dialogs: true });
  const confirm = () => page.view.querySelector('.confirm-set-btn').click();
  confirm();
  restBar(page).querySelector('.rest-skip').click();
  const rir = page.view.querySelectorAll('.step-input')[2];
  typeInput(rir, '15');
  confirm();
  assert.match(page.say(), /Confira o RIR da série 1/);
  assert.equal(page.doc.activeElement, rir);
  assert.match(page.doc.getElementById('daily-entry').textContent, /Série 1 de 2.*Supino/);
  assert.equal(page.view.querySelectorAll('.card')[0].querySelectorAll('.set').length, 1);
  assert.equal(restBar(page).hidden, true);
  typeInput(rir, '2');
  confirm();
  assert.equal(restBar(page).hidden, false);
  assert.equal(page.calls.filter(c => c.method === 'POST').length, 0);
});

test('a resumed draft uses its own prescription when two sessions share an exercise', async () => {
  const first = { ...SAMPLE.plan[0], s: 'A', p: '1×8', l: '40 kg × 8' };
  const other = { ...first, s: 'B', p: '2×8', l: '50 kg × 8' };
  const catalog = workoutCatalog({ sessions: ['A', 'B'], next: 'A', plan: [first, other] });
  const cards = C.planCards(C.normalizeCatalog(catalog), 'B');
  cards[0].sets = [{ kg: '45', reps: '8', rir: '' }];
  const page = await bootStandalone({
    dialogs: true,
    storage: storageWith(standaloneDraft('demo', today(), 'B', { cards, complete: false })),
    fetch: async () => jsonRes(200, { account: 'demo', catalog }),
  });
  assert.match(page.doc.getElementById('daily-entry').textContent, /Série 1 de 2.*Supino/);
  assert.match(page.view.querySelector('.work-history').textContent, /50 kg/);
  page.view.querySelector('.confirm-set-btn').click();
  assert.equal(restBar(page).hidden, false);
});

function startMinuteRest(page) {
  const chip = button(page.doc, '60s');
  assert.ok(chip, 'the open exercise offers a 60s rest');
  chip.click();
  assert.equal(restBar(page).hidden, false);
  assert.equal(restBar(page).querySelector('.rest-time').textContent, '1:00');
}

test('Shaping resumes a saved set without submitting it or crossing accounts', async () => {
  const page = await restPilot();
  page.view.querySelector('.confirm-set-btn').click();
  page.timers.run(900);
  const resumed = await restPilot({ storage: page.storage });
  assert.equal(resumed.view.querySelector('.confirm-set-btn').textContent, 'Repetir 60 kg × 8 · concluir');
  const requestsBeforeHelp = resumed.calls.length;
  const sheet = resumed.doc.getElementById('sheet');
  resumed.doc.getElementById('shape').click();
  assert.match(sheet.textContent, /1 de 2 séries/);
  assert.match(sheet.textContent, /60 kg × 8/);
  button(sheet, 'Ir para a série 2').click();
  assert.equal(resumed.doc.activeElement.getAttribute('aria-label'), 'kg da série 2');
  assert.equal(resumed.doc.activeElement.value, '');
  assert.equal(resumed.view.querySelector('.confirm-set-btn').textContent, 'Concluir exercício');
  assert.equal(resumed.calls.length, requestsBeforeHelp);
  assert.deepEqual(queuedKeys(resumed.storage), []);
  const other = await restPilot({ account: 'other', storage: page.storage });
  other.doc.getElementById('shape').click();
  assert.match(other.doc.getElementById('sheet').textContent, /0 de 2 séries/);
});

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

test('daily entry distinguishes a saved workout from a confirmed undo', async () => {
  for (const undo of [false, true]) {
    const id = 'f'.repeat(32);
    const page = await bootStandalone({
      dialogs: true,
      storage: storageWith(standaloneDraft('luan', today(), SAMPLE.next, {
        id, cards: C.planCards(C.normalizeCatalog(workoutCatalog()), SAMPLE.next),
      })),
      fetch: async url => {
        if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
        if (url === '/api/workouts') return jsonRes(200, { status: 'saved' });
        if (url === '/api/workouts/' + id + '/undo') return jsonRes(200, { status: 'undone' });
        return jsonRes(404, {});
      },
    });
    submitWorkout(page);
    await flush();
    if (undo) {
      button(page.view, 'Desfazer treino').click();
      button(page.view, 'Confirmar desfazimento').click();
      await flush();
    }
    button(page.view, 'Voltar à ficha').click();
    await flush();
    assert.equal(page.view.querySelector('#daily-entry button').textContent,
      undo ? 'Começar treino' : 'Registrar novamente');
    const sameTab = { dialogs: true, storage: page.storage, sessionStorage: page.sessionStorage };
    const reload = await restPilot(sameTab);
    assert.equal(reload.view.querySelector('#daily-entry button').textContent,
      undo ? 'Começar treino' : 'Registrar novamente');
    assert.doesNotMatch(JSON.stringify([...page.sessionStorage.map]), /Supino|reps|work_json/);
    const other = await restPilot({ ...sameTab, account: 'other' });
    assert.equal(other.view.querySelector('#daily-entry button').textContent, 'Começar treino');
  }
});

test('a second save explains the storage contract before confirmation, and selected volume stays local', async () => {
  for (const authMode of ['multi', 'single']) {
    const catalog = workoutCatalog({ view: '' });
    const p = await bootStandalone({ dialogs: true, fetch: async url => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'demo', catalog });
      if (url === '/api/capabilities') return jsonRes(200, { authMode, features: {} });
      if (url === '/api/workouts') return jsonRes(200, { status: 'saved' });
      return jsonRes(404, {});
    } });
    const enter = () => {
      if (!p.view.querySelector('.confirm-set-btn')) p.view.querySelector('.card-head').click();
      p.view.querySelector('.confirm-set-btn').click();
      restBar(p).querySelector('.rest-skip').click();
      p.press();
      p.timers.run(1000);
    };
    enter();
    assert.equal(p.review.querySelector('.review-existing'), null);
    const box = p.review.querySelector('.volume-review input');
    assert.ok(box);
    assert.match(p.review.querySelector('.volume-total').textContent, /Marque/);
    box.checked = true;
    box.dispatchEvent({ type: 'change', target: box });
    assert.match(p.review.querySelector('.volume-total').textContent, /480 kg de volume externo/);
    assert.equal(p.calls.filter(c => c.method === 'POST').length, 0);
    p.press();
    await flush();
    const [post] = p.calls.filter(c => c.method === 'POST');
    assert.doesNotMatch(post.body, /volume|checked/i);
    button(p.view, 'Voltar à ficha').click();
    await flush();
    p.doc.getElementById('today-summary').click();
    await flush();
    const sheet = p.doc.getElementById('sheet');
    assert.match(sheet.textContent, /Salvo neste acesso/);
    button(sheet, 'Voltar ao treino').click();
    enter();
    const notice = p.review.querySelector('.review-existing').textContent;
    assert.match(notice, authMode === 'multi' ? /cria outro registro/ : /substitui os exercícios em comum/);
    assert.equal(p.calls.filter(c => c.method === 'POST').length, 1);
  }
});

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

const phase5Modules = [
  ['phase5-ui.js', fs.readFileSync(path.join(__dirname, '..', 'src', 'phase5-ui.js'), 'utf8')],
  ['exercise-guides.js', 'window.ShapeExerciseGuides = {library:[{name:"Puxada teste público",group:"Costas",equipment:"polia",aliases:[]}]}'],
];
const cachedWorkout = () => storageWith({
  [SESSION_KEY]: { account: 'luan', loginId: 'test-login', catalog: workoutCatalog() },
});

test('offline recovery: a valid snapshot opens without a network timer, a locked one stays closed', async () => {
  for (const locked of [false, true]) {
    const storage = cachedWorkout();
    if (locked) storage.setItem(SESSION_KEY, JSON.stringify({ ...JSON.parse(storage.getItem(SESSION_KEY)), locked }));
    const p = await bootStandalone({ storage, online: false, fetch: () => new Promise(() => {}) });
    assert.equal(p.calls.some(c => c.url === '/api/catalog'), false);
    assert.equal(!!p.view.querySelector('.card'), !locked);
    if (!locked) assert.match(p.doc.querySelector('.standalone-connection').textContent, /offline/);
  }
});

test('offline recovery: reconnect once without replacing the field, draft, login or selection', async () => {
  const storage = cachedWorkout();
  let release;
  const p = await bootStandalone({ storage, online: false, prelude: phase5Modules, fetch: async url => {
    if (url === '/api/catalog') return new Promise(resolve => { release = resolve; });
    if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { progress: true } });
    return jsonRes(404, {});
  } });
  const kg = p.view.querySelector('.step-input');
  assert.ok(kg);
  kg.focus();
  typeInput(kg, '37,5');
  p.timers.run(600);
  const draft = storage.getItem(DRAFT_KEY);
  assert.ok(draft);
  assert.ok(!p.doc.getElementById('btn-progress'));
  p.ctx.navigator.onLine = true;
  p.pageEvent('online');
  p.pageEvent('online');
  p.pageEvent('focus');
  await flush();
  assert.equal(p.calls.filter(c => c.url === '/api/catalog').length, 1);
  assert.equal(p.calls.find(c => c.url === '/api/catalog').headers['X-Shape-Account'], 'luan');
  assert.match(p.doc.querySelector('.standalone-connection').textContent, /offline/);
  release(jsonRes(200, { account: 'luan', catalog: workoutCatalog() }));
  await flush(12);
  p.pageEvent('online');
  await flush();
  assert.equal(p.doc.querySelector('.standalone-connection').textContent, 'Treino');
  assert.ok(p.doc.getElementById('btn-progress'));
  for (const url of ['/api/catalog', '/api/profile', '/api/capabilities']) {
    assert.equal(p.calls.filter(c => c.url === url).length, 1, url);
  }
  assert.ok(p.doc.activeElement === kg && p.view.querySelector('.step-input') === kg);
  assert.equal(kg.value, '37,5');
  assert.equal(storage.getItem(DRAFT_KEY), draft);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).loginId, 'test-login');
  assert.equal(p.calls.some(c => c.method !== 'GET'), false);
});

test('offline recovery: failed refresh can be retried and a late reply cannot overwrite a new login', async () => {
  for (const status of [200, 401]) {
    const storage = cachedWorkout();
    let tries = 0, release;
    const p = await bootStandalone({ storage, online: false, fetch: async url => {
      if (url !== '/api/catalog') return jsonRes(404, {});
      if (++tries === 1) return jsonRes(503, {});
      return new Promise(resolve => { release = resolve; });
    } });
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush();
    assert.match(p.doc.querySelector('.standalone-connection').textContent, /offline/);
    p.pageEvent('focus');
    await flush();
    assert.equal(tries, 2);
    const other = JSON.stringify({ account: status === 200 ? 'second' : 'luan', loginId: 'new', catalog: workoutCatalog() });
    storage.setItem(SESSION_KEY, other);
    release(jsonRes(status, { account: 'luan', catalog: workoutCatalog() }));
    await flush(10);
    assert.equal(storage.getItem(SESSION_KEY), other);
    assert.ok(!p.view.querySelector('.card'));
    assert.equal(p.calls.some(c => c.url === '/api/profile'), false);
  }
});

test('offline recovery: account mismatch or expiration locks the old tab and preserves unsent edits', async () => {
  for (const status of [200, 401, 409]) {
    const storage = cachedWorkout();
    const p = await bootStandalone({ storage, online: false, fetch: async url => url === '/api/catalog'
      ? jsonRes(status, { account: 'other', catalog: workoutCatalog(), code: 'account' }) : jsonRes(404, {}) });
    typeInput(p.view.querySelector('.step-input'), '51');
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush(10);
    assert.ok(!p.view.querySelector('.card'));
    assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).cards[0].sets[0].kg, '51');
    assert.notEqual(JSON.parse(storage.getItem(SESSION_KEY))?.account, 'other');
    assert.equal(JSON.parse(storage.getItem(SESSION_KEY))?.locked, true, 'the previous login stays locked offline');
    assert.equal(p.calls.some(c => c.url === '/api/profile'), false);
  }
});

test('offline recovery: retry temporary capability failure once per connection without retrying a legacy 404', async () => {
  for (const failure of [503, 404]) {
    let requests = 0;
    const p = await bootStandalone({ storage: cachedWorkout(), online: false, prelude: phase5Modules,
      fetch: async url => {
        if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
        if (url === '/api/capabilities') return ++requests === 1 ? jsonRes(failure, {}) :
          jsonRes(200, { authMode: 'multi', features: { progress: true } });
        return jsonRes(404, {});
      } });
    for (let i = 0; i < 2; i++) {
      p.ctx.navigator.onLine = true;
      p.pageEvent('online');
      p.pageEvent('online');
      await flush(10);
      p.ctx.navigator.onLine = false;
      p.pageEvent('offline');
    }
    assert.equal(requests, failure === 404 ? 1 : 2);
    assert.equal(!!p.doc.getElementById('btn-progress'), failure !== 404);
    assert.equal(p.calls.filter(c => c.url === '/api/profile').length, 1);
  }
});

test('offline recovery: a removed session never becomes the target of a new workout, its draft stays separate', async () => {
  for (const edited of [false, true]) {
    const storage = cachedWorkout();
    const catalog = workoutCatalog({ sessions: ['Novo plano'], next: 'Novo plano',
      plan: [{ s: 'Novo plano', e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }] });
    const p = await bootStandalone({ storage, online: false, fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'luan', catalog }) : jsonRes(404, {}) });
    if (edited) typeInput(p.view.querySelector('.step-input'), '51');
    const draft = storage.getItem(DRAFT_KEY);
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush(12);
    assert.match(p.view.textContent, /Novo plano/);
    assert.match(p.view.textContent, /Prancha atual/);
    assert.equal(p.view.querySelector('.step-input').value || '', '');
    if (edited) assert.match(p.view.textContent, /rascunho/i);
    typeInput(p.view.querySelector('.step-input'), '15');
    assert.equal(storage.getItem(DRAFT_KEY), draft);
    if (edited) assert.equal(JSON.parse(draft).cards[0].sets[0].kg, '51');
  }
});

test('offline recovery: the old session keeps partial, linked and auxiliary sets readable after reopening', async () => {
  const catalog = workoutCatalog({ sessions: ['Plano B'], next: 'Plano B',
    plan: [{ s: 'Plano B', e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }] });
  const cards = notedCards('Anotação anterior');
  Object.assign(cards[0], { warmup: { kg: '0', reps: '8' }, pain: 0, supersetWith: 'Remada' });
  cards[0].sets.push({ type: 'dropset', kg: '35,5', rir: '0' });
  const storage = storageWith({ [SESSION_KEY]: { account: 'luan', loginId: 'login', catalog },
    ...standaloneDraft('luan', today(), SAMPLE.next, { cards }) });
  const draft = storage.getItem(DRAFT_KEY);
  const p = await bootStandalone({ storage, online: false });
  const old = p.view.querySelector('.previous-workout');
  assert.ok(old && !old.open);
  for (const line of ['Supersérie com Remada', 'Aquecimento · 0 kg · 8 reps', 'Série 1 · 60 kg · 8 reps · RIR 1',
    'Série 2 · Drop set · 35,5 kg · RIR 0', 'Dor 0/10', 'Anotação anterior']) {
    assert.ok(old.textContent.includes(line), line);
  }
  assert.equal(p.view.querySelector('.step-input').value || '', '');
  assert.equal(storage.getItem(DRAFT_KEY), draft);
});

test('offline recovery: a plan updated under the same name replaces untouched exercises only', async () => {
  for (const editing of [false, true]) {
    const storage = cachedWorkout();
    const catalog = workoutCatalog({ plan: [{ s: SAMPLE.next, e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }] });
    const p = await bootStandalone({ storage, online: false, fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'luan', catalog }) : jsonRes(404, {}) });
    const input = p.view.querySelector('.step-input');
    if (editing) { input.focus(); typeInput(input, '51'); }
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush(12);
    if (editing) {
      assert.ok(p.doc.activeElement === input && p.view.querySelector('.step-input') === input);
      assert.equal(input.value, '51');
    } else assert.match(p.view.textContent, /Prancha atual/);
  }
});

test('offline recovery: replacing the plan during rest cannot recreate and erase the retired draft', async () => {
  const storage = cachedWorkout();
  const catalog = workoutCatalog({ sessions: ['Novo plano'], next: 'Novo plano',
    plan: [{ s: 'Novo plano', e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }] });
  const p = await bootStandalone({ storage, online: false, fetch: async url => url === '/api/catalog'
    ? jsonRes(200, { account: 'luan', catalog }) : jsonRes(404, {}) });
  typeInput(p.view.querySelector('.step-input'), '51');
  startMinuteRest(p);
  const before = storage.getItem(DRAFT_KEY);
  assert.equal(JSON.parse(before).cards[0].sets[0].kg, '51');
  p.ctx.navigator.onLine = true;
  p.pageEvent('online');
  await flush(12);
  assert.ok(restBar(p).hidden);
  assert.match(p.view.querySelector('.previous-workout').textContent, /51 kg/);
  typeInput(p.view.querySelector('.step-input'), '15');
  p.pageEvent('pagehide');
  assert.equal(storage.getItem(DRAFT_KEY), before);
  const reopen = await bootStandalone({ online: false, storage });
  assert.match(reopen.view.querySelector('.previous-workout').textContent, /51 kg/);
  assert.equal(reopen.view.querySelector('.step-input').value, '15');
});

test('offline recovery: account mismatch on food before the catalog keeps the old login locked on reopening', async () => {
  for (const status of [409, 200]) {
    const storage = cachedWorkout();
    let release;
    const p = await bootStandalone({ storage, online: false, fetch: async url => {
      if (url === '/api/catalog') return new Promise(resolve => { release = resolve; });
      if (url === '/api/catalog?include=nutrition') return jsonRes(status, { account: 'other', catalog: nutritionCatalog(), code: 'account' });
      return jsonRes(404, {});
    } });
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    p.doc.getElementById('tab-food').click();
    await flush(8);
    assert.ok(p.view.querySelector('#standalone-code'));
    release(jsonRes(200, { account: 'luan', catalog: workoutCatalog() }));
    await flush(8);
    assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).locked, true, 'food mismatch ' + status);
    const reloaded = await bootStandalone({ storage, online: false });
    assert.ok(!reloaded.view.querySelector('.card'));
  }
});

test('offline recovery: compare untouched cards with the plan even after a second outage or a faster food read', async () => {
  for (const order of ['offline', 'food', 'focus', 'blur', 'typed']) {
    const storage = cachedWorkout();
    const plan = [{ s: SAMPLE.next, e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }];
    let release;
    const p = await bootStandalone({ storage, online: false, fetch: async url => {
      if (url === '/api/catalog') return new Promise(resolve => { release = resolve; });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'luan', catalog: nutritionCatalog({ plan }) });
      return jsonRes(404, {});
    } });
    const finish = () => release(jsonRes(200, { account: 'luan', catalog: workoutCatalog({ plan }) }));
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush();
    if (order !== 'offline') {
      p.doc.getElementById('tab-food').click();
      await flush();
      p.doc.getElementById('tab-workout').click();
    } else {
      p.ctx.navigator.onLine = false;
      p.pageEvent('offline');
      finish();
      await flush(8);
      p.ctx.navigator.onLine = true;
      p.pageEvent('online');
      await flush();
    }
    const input = p.view.querySelector('.step-input');
    const focused = ['focus', 'blur', 'typed'].includes(order);
    if (focused) input.focus();
    finish();
    await flush(12);
    if (focused) {
      assert.ok(p.view.querySelector('.step-input') === input, 'keep the field while focused');
      if (order === 'typed') typeInput(input, '65');
      p.doc.activeElement = null;
      if (order === 'focus') {
        p.doc.getElementById('tab-food').click();
        await flush();
        p.doc.getElementById('tab-workout').click();
      } else {
        p.doc.dispatchEvent({ type: 'focusout', target: input });
        p.timers.run(350);
      }
      if (order === 'typed') {
        assert.equal(p.view.querySelector('.step-input').value, '65');
        assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).cards[0].sets[0].kg, '65');
        continue;
      }
    }
    assert.match(p.view.textContent, /Prancha atual/, order);
    assert.equal(p.view.querySelectorAll('.card').length, 1, order);
  }
});

test('shared draft: same-login reconnection and passive saves never overwrite another tab', async () => {
  for (const status of [200, 401]) {
    for (const withPrevious of [false, true]) {
      const storage = cachedWorkout();
      const a = await bootStandalone({ storage, online: false });
      if (withPrevious) typeInput(a.view.querySelector('.step-input'), '21');
      let finish;
      const b = await bootStandalone({ storage, online: false, fetch: async url => {
        if (url === '/api/catalog') return new Promise(resolve => { finish = resolve; });
        return jsonRes(404, {});
      } });
      b.ctx.navigator.onLine = true;
      b.pageEvent('online');
      await flush();
      typeInput(a.view.querySelector('.step-input'), '59');
      const expected = storage.getItem(DRAFT_KEY);
      assert.equal(JSON.parse(expected).cards[0].sets[0].kg, '59');
      finish(jsonRes(status, status === 200 ? { account: 'luan', catalog: workoutCatalog() } : { code: 'session' }));
      await flush(12);
      if (status === 200) {
        b.doc.getElementById('tab-food').click();
        await flush();
        b.doc.getElementById('tab-workout').click();
      } else assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).locked, true);
      b.pageEvent('pagehide');
      assert.equal(storage.getItem(DRAFT_KEY), expected, 'status ' + status + ', old draft ' + withPrevious);
    }
  }
});

test('shared draft: clearing the last value deletes only the version edited by this tab', async () => {
  for (const concurrent of [false, true]) {
    const storage = cachedWorkout();
    const a = await bootStandalone({ storage, online: false });
    typeInput(a.view.querySelector('.step-input'), '21');
    if (concurrent) {
      const b = await bootStandalone({ storage, online: false });
      typeInput(b.view.querySelector('.step-input'), '59');
    }
    typeInput(a.view.querySelector('.step-input'), '');
    if (concurrent) assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).cards[0].sets[0].kg, '59');
    else assert.equal(storage.getItem(DRAFT_KEY), null);
  }
});

test('shared draft: a workout edit cannot erase or restore a stale meal from another tab', async () => {
  const storage = cachedWorkout();
  const store = C.draftStore(storage, 'standalone:luan');
  const save = meal => store.saveFood({ id: '9'.repeat(32), date: today(), meal, items: [] });
  const a = await bootStandalone({ storage, online: false });
  save('Café da manhã');
  typeInput(a.view.querySelector('.step-input'), '20');
  assert.equal(store.loadFood(today())?.meal, 'Café da manhã');
  const b = await bootStandalone({ storage, online: false });
  save('Jantar');
  typeInput(b.view.querySelector('.step-input'), '30');
  assert.equal(store.loadFood(today())?.meal, 'Jantar');
});

test('shared draft: previewing S2 after S1 confirmation never rolls back an edit in another tab', async () => {
  const storage = cachedWorkout();
  const a = await bootStandalone({ storage, online: false });
  const fields = a.view.querySelector('.work-row').querySelectorAll('.step-input');
  typeInput(fields[0], '21');
  typeInput(fields[1], '8');
  a.view.querySelector('.confirm-set-btn').click();
  restBar(a).querySelector('.rest-skip').click();
  const b = await bootStandalone({ storage, online: false });
  a.view.querySelector('.set-pill').click();
  typeInput(a.view.querySelector('.work-row').querySelector('.step-input'), '59');
  const saved = storage.getItem(DRAFT_KEY);
  assert.equal(JSON.parse(saved).cards[0].sets[0].kg, '59');
  const second = b.view.querySelectorAll('.set-pill')[1];
  assert.match(second.getAttribute('aria-label'), /Ajustar série 2/);
  second.click();
  assert.equal(b.view.querySelectorAll('.work-row')[1].hidden, false);
  assert.equal(storage.getItem(DRAFT_KEY), saved, 'opening S2 is navigation');
  b.doc.getElementById('tab-food').click();
  b.pageEvent('pagehide');
  assert.equal(storage.getItem(DRAFT_KEY), saved, 'leaving the workout is navigation');
});

test('shared draft: updating food spelling cannot restore old quantities on navigation or lock', async () => {
  for (const status of [200, 401]) {
    const storage = cachedWorkout();
    const store = C.draftStore(storage, 'standalone:luan');
    const save = qty => store.saveFood({ id: '9'.repeat(32), date: today(), meal: 'Almoço',
      items: [{ kind: 'food', food: 'Arroz branco cozido', qty, unit: 'g' }] });
    save('120');
    let finish;
    const p = await bootStandalone({ storage, online: false, fetch: async url => {
      if (url === '/api/catalog') return new Promise(resolve => { finish = resolve; });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'luan',
        catalog: nutritionCatalog({ foods: ['Arroz Branco Cozido', 'Peito de frango grelhado', 'Aveia em flocos'] }) });
      return jsonRes(404, {});
    } });
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    p.doc.getElementById('tab-food').click();
    await flush(12);
    assert.match(p.view.textContent, /Arroz Branco Cozido/);
    save('333');
    const expected = storage.getItem(store.foodKey);
    finish(jsonRes(status, status === 200 ? { account: 'luan', catalog: workoutCatalog() } : { code: 'session' }));
    await flush(12);
    if (status === 200) p.doc.getElementById('tab-workout').click();
    else assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).locked, true);
    assert.equal(storage.getItem(store.foodKey), expected, 'passive food save, status ' + status);
  }
});

for (const leaving of ['blur', 'keyboard', 'pointer']) {
  test('offline recovery: previewing S2 never pins a retired exercise on ' + leaving, async () => {
    const storage = cachedWorkout();
    const plan = [{ s: SAMPLE.next, e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }];
    const p = await bootStandalone({ storage, online: false, fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'luan', catalog: workoutCatalog({ plan }) }) : jsonRes(404, {}) });
    startMinuteRest(p);
    p.view.querySelectorAll('.set-pill')[1].click();
    const input = p.view.querySelectorAll('.work-row')[1].querySelector('.step-input');
    input.focus();
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush(12);
    const button = p.view.querySelector('.confirm-set-btn');
    if (leaving === 'pointer') p.doc.dispatchEvent({ type: 'pointerdown', target: button, pointerId: 7 });
    if (leaving === 'blur') p.doc.activeElement = null;
    else button.focus();
    p.doc.dispatchEvent({ type: 'focusout', target: input });
    p.timers.run(350);
    if (leaving === 'pointer') {
      assert.ok(p.view.querySelector('.confirm-set-btn') === button, 'do not detach the button mid-press');
      p.doc.dispatchEvent({ type: 'pointercancel', target: button, pointerId: 7 });
      p.timers.run(350);
    }
    assert.match(p.view.textContent, /Prancha atual/);
    assert.ok(restBar(p).hidden);
    assert.equal(storage.getItem(DRAFT_KEY), null);
  });
}

test('offline recovery: a case-only name update preserves the rest deadline and the focus shortcut', async () => {
  const storage = cachedWorkout();
  const plan = SAMPLE.plan.map(row => ({ ...row, e: row.e.toUpperCase() }));
  const key = 'shape-standalone:rest:v1';
  const p = await bootStandalone({ dialogs: true, prelude: [FOCUS_PRELUDE], storage, online: false,
    fetch: async url => url === '/api/catalog' ? jsonRes(200, { account: 'luan', catalog: workoutCatalog({ plan }) }) : jsonRes(404, {}) });
  startMinuteRest(p);
  const before = JSON.parse(p.sessionStorage.getItem(key));
  p.ctx.navigator.onLine = true;
  p.pageEvent('online');
  await flush(12);
  const after = JSON.parse(p.sessionStorage.getItem(key));
  assert.deepEqual(after, { ...before, label: before.label.toUpperCase() });
  assert.equal(restBar(p).querySelector('.rest-label').textContent, after.label);
  assert.equal(restBar(p).hidden, false);
  const entry = p.view.querySelector('#daily-entry');
  assert.equal(entry.hidden, false);
  entry.querySelector('button').click();
  assert.ok(p.doc.querySelector('.training-focus'));
});

test('offline recovery: navigation alone never turns an untouched form into an edited draft', async () => {
  for (const action of ['today', 'yesterday', 'session']) {
    const storage = cachedWorkout();
    const plan = [{ s: SAMPLE.next, e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }];
    const p = await bootStandalone({ storage, online: false, fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'luan', catalog: workoutCatalog({ plan }) }) : jsonRes(404, {}) });
    if (action === 'session') {
      const change = name => {
        p.view.querySelector('#btn-session-picker')?.click();
        const choice = p.doc.getElementById('session-chips').querySelectorAll('.chip')
          .find(btn => btn.textContent.startsWith(name));
        assert.ok(choice, name);
        choice.click();
      };
      change(SAMPLE.sessions.find(s => s !== SAMPLE.next));
      change(SAMPLE.next);
    } else {
      if (action === 'yesterday') p.doc.querySelectorAll('.date-chip')[1].click();
      p.doc.querySelectorAll('.date-chip')[0].click();
    }
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush(12);
    assert.match(p.view.textContent, /Prancha atual/, action);
    assert.equal(storage.getItem(DRAFT_KEY), null);
  }
});

test('offline recovery: replace only a removed exercise’s active rest, even under the same session name', async () => {
  for (const removed of [true, false]) {
    const storage = cachedWorkout();
    const plan = removed ? [{ s: SAMPLE.next, e: 'Prancha atual', p: '2×8', g: 'Abdômen', l: '' }]
      : SAMPLE.plan.map(row => ({ ...row, p: '3×10' }));
    const p = await bootStandalone({ dialogs: true, prelude: [FOCUS_PRELUDE], storage, online: false,
      fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'luan', catalog: workoutCatalog({ plan }) }) : jsonRes(404, {}) });
    startMinuteRest(p);
    p.ctx.navigator.onLine = true;
    p.pageEvent('online');
    await flush(12);
    assert.equal(restBar(p).hidden, removed);
    if (removed) {
      assert.match(p.view.textContent, /Prancha atual/);
      p.view.querySelector('.focus-enter').click();
      assert.ok(p.doc.querySelector('.training-focus'));
    }
  }
});

test('offline recovery: a stale tab cannot discard or release either version on a new login', async () => {
  for (const account of ['luan', 'other']) {
    for (const choice of ['Manter só a versão da fila', 'Enviar esta versão também']) {
      const posts = [];
      const { storage, a, b } = await divergentTabs(savingFetch(posts));
      submitWorkout(a);
      submitWorkout(b);
      const readQueue = () => queuedKeys(storage).map(k => [k, storage.getItem(k)]);
      const original = readQueue();
      assert.equal(original.length, 2);
      const replaced = JSON.stringify({ account, loginId: 'new', catalog: workoutCatalog() });
      storage.setItem(SESSION_KEY, replaced);
      storage.setItem(DRAFT_KEY, JSON.stringify({ id: 'new' }));
      button(b.view, choice).click();
      await flush();
      assert.deepEqual(readQueue(), original, choice);
      assert.equal(storage.getItem(SESSION_KEY), replaced);
      assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).id, 'new');
      assert.deepEqual(posts, []);
      assert.ok(b.view.querySelector('#standalone-code'));
    }
  }
});

test('offline recovery: a replaced login blocks queue replay before dispatch and before settling the response', async () => {
  for (const when of ['before', 'microtask', 'during']) {
    for (const account of ['luan', 'other']) {
      const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next));
      let settle;
      const p = await bootStandalone({ storage, online: false, fetch: async url => {
        if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
        if (url === '/api/workouts') return new Promise(resolve => { settle = resolve; });
        return jsonRes(404, {});
      } });
      submitWorkout(p);
      const [key] = queuedKeys(storage);
      assert.ok(key);
      const queued = storage.getItem(key);
      const replaced = JSON.stringify({ account, loginId: 'new', catalog: workoutCatalog() });
      const switchLogin = () => storage.setItem(SESSION_KEY, replaced);
      p.ctx.navigator.onLine = true;
      if (when === 'before') switchLogin();
      p.pageEvent('online');
      if (when === 'microtask') switchLogin();
      await flush();
      assert.equal(p.calls.filter(c => c.method === 'POST').length, when === 'during' ? 1 : 0, when);
      if (when === 'during') {
        switchLogin();
        settle(jsonRes(200, { status: 'saved' }));
        await flush(10);
      }
      assert.equal(storage.getItem(key), queued, when);
      assert.equal(storage.getItem(SESSION_KEY), replaced);
      assert.ok(!p.view.querySelector('.card'));
    }
  }
});

test('navigation race: old progress errors cannot overwrite a draft from the next login in another tab', async () => {
  const storage = storageWith();
  let release;
  const p = await bootStandalone({ storage, prelude: phase5Modules, fetch: async url => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { progress: true } });
    if (url.startsWith('/api/progress?')) return new Promise(resolve => { release = resolve; });
    return jsonRes(404, {});
  } });
  typeInput(p.view.querySelector('.step-input'), '30');
  p.doc.getElementById('btn-progress').click();
  await flush();
  const replaced = JSON.stringify({ account: 'luan', loginId: 'new', catalog: workoutCatalog() });
  storage.setItem(SESSION_KEY, replaced);
  const draft = JSON.stringify(standaloneDraft('luan', today(), SAMPLE.next, { cards: notedCards('novo') })[DRAFT_KEY]);
  storage.setItem(DRAFT_KEY, draft);
  release(jsonRes(401, {}));
  await flush(10);
  assert.equal(storage.getItem(DRAFT_KEY), draft);
  assert.equal(storage.getItem(SESSION_KEY), replaced);
});

test('navigation race: a saved workout retires progress and nutrition reads even before the new catalog arrives', async () => {
  for (const tab of ['progress', 'food']) {
    const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next));
    const waiting = [];
    let fresh, catalogs = 0;
    const p = await bootStandalone({ storage, prelude: phase5Modules, fetch: async url => {
      if (url === '/api/catalog') {
        if (++catalogs === 1) return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
        return new Promise(resolve => { fresh = resolve; });
      }
      if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { progress: true } });
      if (url === '/api/workouts') return jsonRes(200, { status: 'saved' });
      if (url.startsWith('/api/progress?') || url === '/api/catalog?include=nutrition') {
        return new Promise(resolve => waiting.push(resolve));
      }
      return jsonRes(404, {});
    } });
    const visit = () => p.doc.getElementById(tab === 'progress' ? 'btn-progress' : 'tab-food').click();
    visit();
    await flush();
    assert.equal(waiting.length, 1);
    p.doc.getElementById('tab-workout').click();
    submitWorkout(p);
    await flush(10);
    button(p.view, 'Voltar à ficha').click();
    const updated = jsonRes(200, { account: 'luan', catalog: workoutCatalog({ ex: ['FreshOnly'] }) });
    if (tab === 'food') { fresh(updated); await flush(); }
    visit();
    await flush();
    assert.equal(waiting.length, 2, tab);
    if (tab === 'progress') {
      waiting[0](jsonRes(401, {}));
      await flush();
      assert.ok(p.doc.getElementById('btn-progress'));
      assert.ok(!p.doc.getElementById('standalone-code'));
      fresh(updated);
    } else {
      waiting[1](jsonRes(200, { account: 'luan', catalog: { ...nutritionCatalog(), ex: ['FreshOnly'] } }));
      await flush();
      waiting[0](jsonRes(200, { account: 'luan', catalog: { ...nutritionCatalog(), ex: ['OldOnly'] } }));
      await flush();
      p.doc.getElementById('tab-workout').click();
      p.view.querySelector('.add-ex').click();
      const text = p.doc.getElementById('sheet').textContent;
      assert.match(text, /FreshOnly/);
      assert.doesNotMatch(text, /OldOnly/);
    }
  }
});

test('exercise picker: late capabilities populate an open search without changing its query or focus', async () => {
  let release;
  const p = await bootStandalone({ prelude: phase5Modules, fetch: async url => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    if (url === '/api/capabilities') return new Promise(resolve => { release = resolve; });
    return jsonRes(404, {});
  } });
  p.view.querySelector('.add-ex').click();
  p.timers.run(80);
  const sheet = p.doc.getElementById('sheet');
  const search = sheet.querySelector('input[type="search"]');
  typeInput(search, 'teste publico');
  assert.doesNotMatch(sheet.textContent, /Nada com esse nome/);
  release(jsonRes(200, { authMode: 'multi', features: { plan: true } }));
  await flush(10);
  assert.match(sheet.textContent, /Puxada teste público/);
  assert.equal(search.value, 'teste publico');
  assert.ok(p.doc.activeElement === search && sheet.querySelector('input') === search);
  assert.equal(p.calls.filter(c => c.url === '/api/exercises/catalog').length, 1);
});

test('only cached SQLite workouts can browse the public exercise dictionary on cold offline start', async () => {
  for (const flexible of [true, false]) {
    const catalog = workoutCatalog(flexible ? { workoutLimits: { sets: 20, exercises: 30, bytes: 65536 } } : {});
    const storage = storageWith();
    await bootStandalone({ storage, fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'demo', catalog }) : jsonRes(404, {}) });
    const page = await bootStandalone({
      storage, online: false, fetch: async () => { throw new Error('offline'); },
      prelude: [['exercise-guides.js', 'window.ShapeExerciseGuides = {library:[{name:"Teste público",group:"Costas",equipment:"polia",aliases:[]}]}']],
    });
    page.view.querySelector('.add-ex').click();
    const sheet = page.doc.getElementById('sheet');
    assert.equal(sheet.textContent.includes('Teste público'), flexible);
    assert.equal(page.calls.some(call => call.url === '/api/exercises/catalog'), false);
  }
});

test('four work sets survive offline reopening, explicit review and a single reconnect', async () => {
  const catalog = workoutCatalog({ workoutLimits: { sets: 20, exercises: 30, bytes: 65536 } });
  const cards = notedCards('4×8');
  cards[0].sets = [60, 62, 64, 66].map(kg => ({ kg: String(kg), reps: '8', rir: '1' }));
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next, {
    id: 'c'.repeat(32), cards,
  }));
  const posts = [];
  let offline = false;
  const fetch = async (url, init) => {
    if (offline) throw new Error('offline');
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog });
    if (url === '/api/workouts') {
      posts.push(JSON.parse(init.body));
      return jsonRes(200, { status: 'saved' });
    }
    return jsonRes(404, {});
  };
  await bootStandalone({ storage, fetch });
  offline = true;
  const page = await bootStandalone({ storage, fetch, online: false });
  page.press();
  page.timers.run(1000);
  assert.equal(page.review.hidden, false);
  assert.match(page.review.textContent, /Série 4: 66 kg/);
  assert.deepEqual(queuedKeys(storage), []);
  page.press();
  await flush();
  assert.equal(queuedKeys(storage).length, 1);
  offline = false;
  page.ctx.navigator.onLine = true;
  page.pageEvent('online');
  await flush(8);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].args.exercises[0].work.map(s => s.kg), [60, 62, 64, 66]);
  assert.deepEqual(queuedKeys(storage), []);
});

test('session status in review is an explicit draft edit and follows the confirmation into the payload', async () => {
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next, {
    id: 'abababababababababababababababab', complete: false, cards: notedCards('sem mudança de carga'),
  }));
  const p = await bootStandalone({ storage, fetch: async (url) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    if (url === '/api/workouts') return jsonRes(200, { status: 'saved' });
    return jsonRes(404, {});
  } });
  const posts = () => p.calls.filter(c => c.url === '/api/workouts');
  const selection = () => p.review.querySelector('#review-complete');
  const choose = (box, checked) => {
    box.checked = checked;
    box.dispatchEvent({ type: 'change', target: box });
  };
  p.press();
  p.timers.run(500);
  const first = selection();
  assert.ok(first);
  assert.equal(first.checked, false);
  assert.match(p.review.textContent, /parcial/i);
  choose(first, true);
  assert.match(p.review.textContent, /concluída/i);
  assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).complete, true);
  p.doc.getElementById('dock-secondary').click();
  assert.equal(p.view.querySelector('.switch-row input').checked, true);
  p.press();
  p.timers.run(500);
  choose(first, false);
  assert.equal(selection().checked, true, 'a detached control cannot change another review');
  choose(selection(), false);
  assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).complete, false);
  assert.equal(posts().length, 0);
  choose(selection(), true);
  p.press();
  await flush();
  assert.equal(posts().length, 1);
  assert.equal(JSON.parse(posts()[0].body).args.complete, true);
  assert.equal(noteOf(posts()[0].body), 'sem mudança de carga');
});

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

test('an idle tab syncing an older queued workout adopts and discloses the newer draft from the other tab', async () => {
  const posts = [];
  const storage = storageWith();
  const fetch = savingFetch(posts);
  const idle = await bootStandalone({ storage, fetch, online: false });
  const original = { v: 1, id: 'a'.repeat(32), savedAt: 1, date: today(), session: SAMPLE.next, complete: true };
  storage.setItem(DRAFT_KEY, JSON.stringify({ ...original, cards: notedCards('primeira versão') }));
  const editor = await bootStandalone({ storage, fetch, online: false });
  submitWorkout(editor);
  const current = { ...original, id: 'b'.repeat(32), savedAt: 2, cards: notedCards('edições recentes') };
  current.cards[0].sets[0].kg = '72,5';
  storage.setItem(DRAFT_KEY, JSON.stringify(current));
  idle.ctx.navigator.onLine = true;
  idle.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(noteOf), ['primeira versão']);
  assert.equal(idle.doc.getElementById('standalone-title').textContent, 'Versão anterior salva');
  assert.match(idle.view.textContent, /continuam como rascunho/);
  button(idle.view, 'Voltar à ficha').click();
  await flush();
  if (!idle.view.querySelector('.step-input')) idle.view.querySelector('.card-head').click();
  assert.equal(idle.view.querySelector('.step-input').value, '72,5');
  const kept = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(kept.id, current.id);
  assert.equal(kept.cards[0].note, 'edições recentes');
  assert.deepEqual(kept.cards[0].sets, current.cards[0].sets);
});

test('a queued session and a status edit in another review never sync both versions automatically', async () => {
  for (const revert of [false, true]) {
    const posts = [];
    const id = 'a2'.repeat(16);
    const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next, {
      id, cards: notedCards('mesma ficha'), complete: false,
    }));
    const opts = { storage, online: false, fetch: savingFetch(posts) };
    const a = await bootStandalone(opts);
    const b = await bootStandalone(opts);
    b.press();
    b.timers.run(500);
    submitWorkout(a);
    const original = storage.getItem(queuePrefix + id);
    assert.ok(original);
    const toggle = b.review.querySelector('#review-complete');
    toggle.checked = true;
    toggle.dispatchEvent({ type: 'change', target: toggle });
    if (revert) {
      toggle.checked = false;
      toggle.dispatchEvent({ type: 'change', target: toggle });
    }
    b.press();
    assert.equal(storage.getItem(queuePrefix + id), original);
    assert.equal(queuedKeys(storage).length, revert ? 1 : 2);
    if (!revert) {
      const twin = JSON.parse(storage.getItem(queuedKeys(storage).find(key => key !== queuePrefix + id)));
      assert.equal(twin.held, true, 'status change must wait for a decision');
      assert.equal(JSON.parse(twin.json).args.complete, true);
      assert.notEqual(twin.id, id);
      assert.match(b.view.textContent, /Duas versões deste treino/);
    }
    b.ctx.navigator.onLine = true;
    b.pageEvent('online');
    await flush();
    assert.deepEqual(posts.map(s => JSON.parse(s).args.complete), [false]);
    if (!revert) {
      button(b.view, 'Manter só a versão da fila').click();
      await flush();
      assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).complete, true);
    }
    assert.equal(posts.length, 1);
    assert.deepEqual(queuedKeys(storage), []);
  }
});

test('a failed held write keeps the original id and a retry still requires a decision', async () => {
  const id = '2e'.repeat(16), posts = [];
  const storage = storageWith(standaloneDraft('luan', today(), SAMPLE.next, {
    id, complete: false, cards: notedCards('sem espaço'),
  }));
  const opts = { storage, online: false, fetch: savingFetch(posts) };
  const a = await bootStandalone(opts), b = await bootStandalone(opts);
  b.press();
  b.timers.run(500);
  submitWorkout(a);
  const toggle = b.review.querySelector('#review-complete');
  toggle.checked = true;
  toggle.dispatchEvent({ type: 'change', target: toggle });
  const set = storage.setItem.bind(storage);
  let blocked = 0;
  storage.setItem = (key, value) => {
    if (key.startsWith(queuePrefix) && JSON.parse(value).held) {
      blocked++;
      throw new Error('quota');
    }
    set(key, value);
  };
  b.press();
  assert.equal(blocked, 1);
  assert.deepEqual(queuedKeys(storage), [queuePrefix + id]);
  assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).id, id);
  storage.setItem = set;
  b.press();
  assert.match(b.view.textContent, /Duas versões deste treino/);
  assert.equal(queuedKeys(storage).length, 2);
  b.ctx.navigator.onLine = true;
  b.pageEvent('online');
  await flush();
  assert.deepEqual(posts.map(s => JSON.parse(s).args.complete), [false]);
  button(b.view, 'Enviar esta versão também').click();
  await flush();
  assert.deepEqual(posts.map(s => JSON.parse(s).args.complete), [false, true]);
  assert.deepEqual(queuedKeys(storage), []);
  assert.equal(storage.getItem(DRAFT_KEY), null);
});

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

test('late refresh after saving a workout cannot replace another tab’s account before storage fires', async () => {
  const storage = storageWith(standaloneDraft('first', today(), SAMPLE.next));
  let release;
  let gets = 0;
  const first = await bootStandalone({ storage, fetch: async url => {
    if (url === '/api/catalog') {
      if (++gets === 1) return jsonRes(200, { account: 'first', catalog: workoutCatalog() });
      return new Promise(r => { release = r; });
    }
    if (url === '/api/workouts') return jsonRes(200, { status: 'saved' });
    return jsonRes(404, {});
  } });
  first.press();
  first.timers.run(1000);
  first.press();
  await flush(10);
  assert.equal(gets, 2);
  storage.setItem(SESSION_KEY, JSON.stringify({ account: 'second', catalog: workoutCatalog() }));
  release(jsonRes(200, { account: 'first', catalog: workoutCatalog() }));
  await flush(10);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'second');
  assert.ok(first.doc.getElementById('standalone-code'));
});

test('malformed workout cards never trap startup or erase the saved draft', async () => {
  for (const cards of [[null], [{ name: 'Supino', sets: [null] }]]) {
    const entry = standaloneDraft('first', today(), SAMPLE.next, { cards });
    const key = Object.keys(entry)[0];
    const storage = storageWith(entry);
    const before = storage.getItem(key);
    const p = await bootStandalone({ storage, fetch: async url => url === '/api/catalog'
      ? jsonRes(200, { account: 'first', catalog: workoutCatalog() }) : jsonRes(404, {}) });
    assert.ok(p.view.querySelectorAll('.card').length > 0);
    assert.match(p.say(), /rascunho/i);
    p.pageEvent('pagehide');
    assert.equal(storage.getItem(key), before);
  }
});

test('a failed first snapshot write does not lock a valid session on the next catalog refresh', async () => {
  const storage = storageWith(standaloneDraft('first', today(), SAMPLE.next));
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === SESSION_KEY) throw new Error('quota');
    write(key, value);
  };
  let gets = 0;
  const p = await bootStandalone({ storage, fetch: async url => {
    if (url === '/api/catalog') {
      gets++;
      return jsonRes(200, { account: 'first', catalog: workoutCatalog() });
    }
    if (url === '/api/workouts') return jsonRes(200, { status: 'saved' });
    return jsonRes(404, {});
  } });
  assert.equal(storage.getItem(SESSION_KEY), null);
  storage.setItem = write;
  p.press();
  p.timers.run(1000);
  p.press();
  await flush(14);
  assert.equal(gets, 2);
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Treino salvo');
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'first');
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
  button(p.view, 'Voltar à ficha').click();
  const picker = p.doc.getElementById('btn-session-picker');
  assert.ok(picker && picker.textContent.includes(SAMPLE.sessions[1]), 'fresh rotation after explicit completion');
});

test('finishPending(saved) never jumps to another session after a partial record', async () => {
  const acct = 'beta';
  const cards = C.planCards(C.normalizeCatalog(workoutCatalog()), SAMPLE.next);
  cards[0].sets = [{ kg: '27', reps: '8', rir: '' }];
  const storage = storageWith(standaloneDraft(acct, today(), SAMPLE.next, { cards, complete: false }));
  let reads = 0;
  const p = await bootStandalone({ storage, fetch: async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, {
      account: acct, catalog: workoutCatalog({ next: reads++ ? SAMPLE.sessions[1] : SAMPLE.next }),
    });
    if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
    return jsonRes(404, {});
  } });
  p.press();
  p.timers.run(1000);
  assert.equal(p.doc.getElementById('dock-primary').textContent, 'Salvar parcial');
  p.press();
  await flush();
  assert.equal(reads, 2);
  button(p.view, 'Voltar à ficha').click();
  assert.ok(p.doc.getElementById('btn-session-picker').textContent.includes(SAMPLE.next));
});

for (const status of [200, 401, 503]) test('cold start ignores an old catalog after another tab signs in: ' + status, async () => {
  const storage = storageWith({ [SESSION_KEY]: { account: 'first', catalog: workoutCatalog() } });
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const first = await bootStandalone({ storage, noFlush: true,
    fetch: url => url === '/api/catalog' ? pending : jsonRes(404, {}) });
  const second = await bootStandalone({ storage, fetch: async url => url === '/api/catalog'
    ? jsonRes(200, { account: 'second', catalog: workoutCatalog() }) : jsonRes(404, {}) });
  const snapshot = storage.getItem(SESSION_KEY);
  assert.equal(JSON.parse(snapshot).account, 'second');
  // A storage event can arrive after the HTTP result. Both orders must be safe.
  if (status !== 401) first.storageEvent(SESSION_KEY);
  resolve(jsonRes(status, { account: 'first', catalog: workoutCatalog() }));
  await flush(16);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'second');
  assert.equal(storage.getItem(SESSION_KEY) === snapshot, true);
  assert.ok(first.doc.getElementById('standalone-code'));
  assert.equal(first.view.querySelectorAll('.card').length, 0);
  second.storageEvent(SESSION_KEY);
  assert.ok(second.view.querySelectorAll('.card').length > 0);
});

for (const status of [200, 401]) test('same account login invalidates an old request before storage fires: ' + status, async () => {
  const storage = storageWith({ [SESSION_KEY]: { account: 'first', catalog: workoutCatalog() } });
  let release;
  const pending = new Promise(r => { release = r; });
  const old = await bootStandalone({ storage, noFlush: true,
    fetch: url => url === '/api/catalog' ? pending : jsonRes(404, {}) });
  storage.setItem(SESSION_KEY, JSON.stringify({ locked: true }));
  const fresh = await bootStandalone({ storage, fetch: async url => {
    if (url === '/api/session') return jsonRes(200, {});
    if (url === '/api/catalog') return jsonRes(200, { account: 'first', catalog: workoutCatalog() });
    return jsonRes(404, {});
  } });
  fresh.doc.getElementById('standalone-code').value = 'individual-code';
  fresh.view.querySelector('.standalone-login').submit();
  await flush(16);
  const current = storage.getItem(SESSION_KEY);
  assert.equal(JSON.parse(current).account, 'first');
  release(jsonRes(status, { account: 'first', catalog: workoutCatalog({ next: SAMPLE.sessions[1] }) }));
  await flush(16);
  assert.equal(storage.getItem(SESSION_KEY) === current, true);
  assert.ok(old.doc.getElementById('standalone-code'));
});

for (const relogin of [false, true]) test('cold start distinguishes a catalog refresh from logout and reentry: ' + relogin, async () => {
  const initial = { account: 'first', catalog: workoutCatalog() };
  const storage = storageWith({ [SESSION_KEY]: initial });
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const page = await bootStandalone({ storage, noFlush: true,
    fetch: url => url === '/api/catalog' ? pending : jsonRes(404, {}) });
  function change(snapshot) {
    const old = storage.getItem(SESSION_KEY);
    storage.setItem(SESSION_KEY, JSON.stringify(snapshot));
    page.storageEvent(SESSION_KEY, old);
  }
  if (relogin) change({ locked: true });
  change({ account: 'first', catalog: workoutCatalog({ today: today() }) });
  resolve(jsonRes(relogin ? 401 : 200, initial));
  await flush(16);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'first');
  assert.equal(page.view.querySelectorAll('.card').length > 0, !relogin);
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

for (const status of [200, 401]) test('late login cannot replace a newer session in another tab: ' + status, async () => {
  const storage = storageWith({ [SESSION_KEY]: { locked: true } });
  let release;
  const p = await bootStandalone({ storage, fetch: async url => {
    if (url === '/api/session') return new Promise(r => { release = r; });
    if (url === '/api/catalog') return jsonRes(200, { account: 'first', catalog: workoutCatalog() });
    return jsonRes(404, {});
  } });
  p.doc.getElementById('standalone-code').value = 'individual-code';
  p.view.querySelector('.standalone-login').submit();
  await flush();
  storage.setItem(SESSION_KEY, JSON.stringify({ account: 'second', catalog: workoutCatalog() }));
  release(jsonRes(status, {}));
  await flush(12);
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'second');
  assert.ok(p.doc.getElementById('standalone-code'));
  assert.equal(p.calls.filter(c => c.url === '/api/catalog').length, 0);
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
  assert.match(p.view.querySelector('.standalone-undo-error').textContent, /Sem conexão/i);
  assert.equal(p.view.querySelector('.standalone-undo-error').getAttribute('role'), null, 'redrawn: no live role of its own');
  assert.match(p.doc.getElementById('sr-announcer').textContent, /Sem conexão/i, 'spoken through the fixed live region');
  assert.ok(button(p.view, 'Desfazer treino'), 'undo remains available once back online');

  // Timeout while online -> neutral message (never claims offline)
  p.ctx.navigator.onLine = true;
  mode = 'timeout';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.equal(
    p.view.querySelector('.standalone-undo-error').textContent,
    'Não foi possível confirmar o desfazimento. Confira a planilha ou tente novamente.',
  );
  assert.ok(button(p.view, 'Desfazer treino'));

  // 500 error
  mode = '500';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p.view.querySelector('.standalone-undo-error').textContent, /Erro no servidor/i);
  assert.ok(button(p.view, 'Desfazer treino'));

  // 503 uncertain
  mode = '503';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p.view.querySelector('.standalone-undo-error').textContent, /Não foi possível confirmar/i);
  assert.ok(button(p.view, 'Desfazer treino'));

  // 409 not_latest -> marks unavailable and hides undo button
  mode = '409';
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.match(p.view.querySelector('.standalone-undo-error').textContent, /registro mais recente/i);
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
  assert.match(pRejected.view.querySelector('.standalone-undo-error').textContent, /Não foi possível desfazer este treino na planilha/i);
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
  assert.match(p404.view.querySelector('.standalone-undo-error').textContent, /não está mais disponível/i);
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

/* Exercise history UI (standalone pilot) --------------------------------------------------- */

test('standalone exercise history happy path: loading state, GET contract, sessions rendering, and focus restoration', async () => {
  const acct = 'luan';
  const requests = [];
  let resolveHistory;
  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog({ ws: [1, 2, 3, 2] }) });
      if (url.startsWith('/api/exercises/history?')) {
        requests.push({ url, method: init.method, credentials: init.credentials, headers: init.headers });
        return new Promise((resolve) => { resolveHistory = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  const historyBtn = p.view.querySelector('.history-btn');
  assert.ok(historyBtn, 'open workout card exposes Ver histórico button in standalone');
  assert.ok(p.view.querySelector('.evolution-history-btn'), 'evolution panel exposes Histórico por exercício button in standalone');
  historyBtn.focus();
  historyBtn.click();
  await flush(1);

  const sheet = p.doc.getElementById('sheet');
  assert.equal(sheet.hidden, false, 'history sheet opens');
  const body = sheet.querySelector('.history-body');
  assert.equal(body.getAttribute('aria-busy'), 'true', 'shows aria-busy while loading');
  assert.match(body.textContent, /Carregando histórico/i);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].credentials, 'same-origin');
  assert.equal(requests[0].headers['X-Shape-Account'], acct);
  const qs = new URLSearchParams(requests[0].url.split('?')[1]);
  assert.equal(qs.get('name'), SAMPLE.plan.find((r) => r.s === SAMPLE.next).e);
  assert.equal(qs.get('limit'), '5');

  p.timers.run(100);
  const select = sheet.querySelector('.history-select');
  assert.equal(p.doc.activeElement, select, 'focus moves to exercise selector on open');

  resolveHistory(jsonRes(200, {
    name: qs.get('name'),
    sessions: [
      { date: '2026-12-01', work: [{ kg: 82.5, reps: 8, rir: 2 }, { kg: 80, reps: 8, rir: null }] },
      { date: '2026-11-24', work: [{ kg: 80, reps: 7, rir: 1 }] },
    ],
  }));
  await flush();

  assert.equal(body.getAttribute('aria-busy'), null, 'aria-busy cleared on ready');
  const items = sheet.querySelectorAll('.history-session');
  assert.equal(items.length, 2);
  assert.match(sheet.querySelector('.history-summary').textContent, /Últimas 2 sessões.*82,5 kg/);
  assert.match(items[0].textContent, /01\/12/);
  assert.match(items[0].textContent, /82,5 kg × 8/);
  assert.match(items[0].textContent, /RIR 2/);
  assert.match(items[1].textContent, /24\/11/);
  assert.match(items[1].textContent, /80 kg × 7/);

  const closeBtn = sheet.querySelector('.history-close');
  closeBtn.click();
  assert.equal(sheet.hidden, true, 'sheet closes');
  assert.equal(p.doc.activeElement, historyBtn, 'focus returns to opener button on close');
});

test('standalone exercise history renders empty state when backend returns no sessions', async () => {
  const acct = 'luan';
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) return jsonRes(200, { name: 'Supino reto', sessions: [] });
      throw new Error('unexpected ' + url);
    },
  });

  p.view.querySelector('.history-btn').click();
  await flush();
  const sheet = p.doc.getElementById('sheet');
  assert.ok(sheet.querySelector('.history-empty'));
  assert.match(sheet.querySelector('.history-body').textContent, /Sem histórico anterior/i);
});

test('standalone exercise history caches per account+exercise and invalidates after workout save, undo, and logout', async () => {
  const acct = 'luan';
  const subId = '88888888888888888888888888888888';
  const historyCalls = [];
  const nextCards = () => C.planCards(C.normalizeCatalog(workoutCatalog()), SAMPLE.next);
  let version = 1;
  const p = await bootStandalone({
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId, cards: nextCards() })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId}/undo` && init.method === 'POST') return jsonRes(200, { status: 'undone' });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { status: 'signed_out' });
      if (url.startsWith('/api/exercises/history?')) {
        const name = new URLSearchParams(url.split('?')[1]).get('name');
        historyCalls.push(name);
        return jsonRes(200, {
          name,
          sessions: [{ date: '2026-12-01', work: [{ kg: 50 + version * 5, reps: 8, rir: 2 }] }],
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  const planRows = SAMPLE.plan.filter((r) => r.s === SAMPLE.next);
  const exA = planRows[0].e;
  const exB = planRows[1].e;

  // 1) Open A, switch to B, switch back to A -> A comes from cache
  p.view.querySelector('.history-btn').click();
  await flush();
  const sheet = p.doc.getElementById('sheet');
  const select = sheet.querySelector('.history-select');
  assert.deepEqual(historyCalls, [exA]);

  select.value = exB;
  select.dispatchEvent({ type: 'change' });
  await flush();
  assert.deepEqual(historyCalls, [exA, exB]);

  select.value = exA;
  select.dispatchEvent({ type: 'change' });
  await flush();
  assert.deepEqual(historyCalls, [exA, exB], 'switching back to A uses cache');
  sheet.querySelector('.history-close').click();

  // 2) Save workout -> invalidates cache -> reopening A fetches fresh data
  version = 2;
  submitWorkout(p);
  await flush();
  button(p.view, 'Voltar à ficha').click();
  await flush();
  if (!p.view.querySelector('.history-btn')) p.view.querySelector('.card-head').click();
  p.view.querySelector('.history-btn').click();
  await flush();
  assert.deepEqual(historyCalls, [exA, exB, exA], 'cache invalidated after saving workout');
  assert.match(sheet.querySelector('.history-body').textContent, /60 kg × 8/);
  sheet.querySelector('.history-close').click();

  // 3) Undo workout -> invalidates cache again
  const pUndo = await bootStandalone({
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId, cards: nextCards() })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId}/undo` && init.method === 'POST') return jsonRes(200, { status: 'undone' });
      if (url.startsWith('/api/exercises/history?')) {
        const name = new URLSearchParams(url.split('?')[1]).get('name');
        historyCalls.push('undo:' + name);
        return jsonRes(200, {
          name,
          sessions: [{ date: '2026-12-01', work: [{ kg: 70, reps: 10, rir: 1 }] }],
        });
      }
      throw new Error('unexpected ' + url);
    },
  });
  pUndo.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(historyCalls.filter((x) => x.startsWith('undo:')).length, 1);
  pUndo.doc.getElementById('sheet').querySelector('.history-close').click();

  submitWorkout(pUndo);
  await flush();
  button(pUndo.view, 'Desfazer treino').click();
  button(pUndo.view, 'Confirmar desfazimento').click();
  await flush();
  button(pUndo.view, 'Voltar à ficha').click();
  await flush();
  if (!pUndo.view.querySelector('.history-btn')) pUndo.view.querySelector('.card-head').click();
  pUndo.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(historyCalls.filter((x) => x.startsWith('undo:')).length, 2, 'cache invalidated after undo');

  // 4) Logout -> clears cache; signing back in fetches fresh data
  let loginCalls = 0;
  const pLogout = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { status: 'signed_out' });
      if (url === '/api/session' && init.method === 'POST') return jsonRes(200, { status: 'signed_in' });
      if (url.startsWith('/api/exercises/history?')) {
        loginCalls++;
        return jsonRes(200, { name: exA, sessions: [{ date: '2026-12-01', work: [{ kg: 80, reps: 8, rir: 2 }] }] });
      }
      throw new Error('unexpected ' + url);
    },
  });
  pLogout.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(loginCalls, 1);
  pLogout.doc.getElementById('sheet').querySelector('.history-close').click();
  button(pLogout.doc, 'Sair').click();
  await flush();
  const codeInput = pLogout.doc.getElementById('standalone-code');
  codeInput.value = 'secret-code';
  pLogout.view.querySelector('.standalone-login').submit();
  await flush();
  pLogout.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(loginCalls, 2, 'cache cleared on logout/lock');
});

test('standalone exercise history does not cache a response that predates a save settled while it was in flight', async () => {
  const acct = 'luan';
  const subId = '99999999999999999999999999999999';
  const nextCards = () => C.planCards(C.normalizeCatalog(workoutCatalog()), SAMPLE.next);
  const pending = [];
  const p = await bootStandalone({
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId, cards: nextCards() })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url.startsWith('/api/exercises/history?')) {
        const name = new URLSearchParams(url.split('?')[1]).get('name');
        return new Promise((resolve) => { pending.push({ name, resolve }); });
      }
      throw new Error('unexpected ' + url);
    },
  });
  const reply = (entry, kg) => entry.resolve(jsonRes(200, {
    name: entry.name,
    sessions: [{ date: '2026-12-01', work: [{ kg, reps: 8, rir: 2 }] }],
  }));

  p.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(pending.length, 1, 'history request in flight');
  const sheet = p.doc.getElementById('sheet');

  // A save settles (cache cleared) while the history request is still pending.
  submitWorkout(p);
  await flush();

  // The stale (pre-save) response arrives afterwards.
  reply(pending[0], 50);
  await flush();
  assert.equal(sheet.hidden, false, 'history sheet still open');
  assert.equal(pending.length, 2, 'stale response discarded and history refetched');
  reply(pending[1], 60);
  await flush();
  assert.match(sheet.querySelector('.history-body').textContent, /60 kg × 8/);
  sheet.querySelector('.history-close').click();

  // Reopening must not serve the stale pre-save payload from cache.
  button(p.view, 'Voltar à ficha').click();
  await flush();
  if (!p.view.querySelector('.history-btn')) p.view.querySelector('.card-head').click();
  const before = pending.length;
  p.view.querySelector('.history-btn').click();
  await flush();
  if (pending.length > before) {
    reply(pending[pending.length - 1], 60);
    await flush();
  }
  assert.doesNotMatch(sheet.querySelector('.history-body').textContent, /50 kg × 8/, 'stale pre-save history never cached');
});

test('standalone exercise history discards stale responses on rapid exercise switch or sheet close', async () => {
  const acct = 'luan';
  const pendingByName = new Map();
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) {
        const name = new URLSearchParams(url.split('?')[1]).get('name');
        return new Promise((resolve, reject) => { pendingByName.set(name, { resolve, reject }); });
      }
      throw new Error('unexpected ' + url);
    },
  });

  const planRows = SAMPLE.plan.filter((r) => r.s === SAMPLE.next);
  const exA = planRows[0].e;
  const exB = planRows[1].e;

  // Open A (pending), rapidly switch to B (pending), resolve B first, then stale A resolves later
  p.view.querySelector('.history-btn').click();
  await flush(1);
  const sheet = p.doc.getElementById('sheet');
  const select = sheet.querySelector('.history-select');
  assert.ok(pendingByName.has(exA));

  select.value = exB;
  select.dispatchEvent({ type: 'change' });
  await flush(1);
  assert.ok(pendingByName.has(exB));

  pendingByName.get(exB).resolve(jsonRes(200, {
    name: exB,
    sessions: [{ date: '2026-12-02', work: [{ kg: 45, reps: 12, rir: 1 }] }],
  }));
  await flush();
  assert.match(sheet.querySelector('.history-body').textContent, /45 kg × 12/);

  // Stale response for A arrives late -> must be discarded and not overwrite B
  pendingByName.get(exA).resolve(jsonRes(200, {
    name: exA,
    sessions: [{ date: '2026-11-10', work: [{ kg: 99, reps: 5, rir: 0 }] }],
  }));
  await flush();
  assert.match(sheet.querySelector('.history-body').textContent, /45 kg × 12/);
  assert.doesNotMatch(sheet.querySelector('.history-body').textContent, /99 kg/);

  // Switch back to A (not cached because stale response was discarded), then close sheet before it resolves
  pendingByName.clear();
  select.value = exA;
  select.dispatchEvent({ type: 'change' });
  await flush(1);
  assert.ok(pendingByName.has(exA), 'discarded stale response was not cached');
  sheet.querySelector('.history-close').click();
  assert.equal(sheet.hidden, true);

  // Late 401 on closed sheet request must be ignored
  pendingByName.get(exA).resolve(jsonRes(401, { status: 'rejected', code: 'session' }));
  await flush();
  assert.equal(sheet.hidden, true);
  assert.equal(p.doc.getElementById('standalone-title'), null, 'late error after close does not lock app');
});

test('standalone exercise history handles offline, timeout, 5xx+retry, 401/403, and 409 account errors', async () => {
  const acct = 'luan';
  const otherSession = SAMPLE.sessions.find((s) => s !== SAMPLE.next);
  const otherDraftKey = `shape-miniapp:v2:w:${encodeURIComponent('standalone:' + acct)}:${today()}:${encodeURIComponent(otherSession)}`;
  const notedCards = (note) => C.planCards(C.normalizeCatalog(workoutCatalog()), otherSession)
    .map((c, idx) => (idx === 0 ? Object.assign({}, c, { note }) : c));

  // 1) Offline -> "Sem conexão…" without calling fetch; recovers on retry when online
  let historyFetchCount = 0;
  const pOffline = await bootStandalone({
    online: false,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) {
        historyFetchCount++;
        return jsonRes(200, { name: 'Supino', sessions: [{ date: '2026-12-01', work: [{ kg: 60, reps: 10, rir: 2 }] }] });
      }
      throw new Error('unexpected ' + url);
    },
  });
  pOffline.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(historyFetchCount, 0, 'offline skips network fetch');
  const offlineSheet = pOffline.doc.getElementById('sheet');
  assert.match(offlineSheet.querySelector('[role="alert"]').textContent, /Sem conexão/i);

  pOffline.ctx.navigator.onLine = true;
  button(offlineSheet, 'Tentar novamente').click();
  await flush();
  assert.equal(historyFetchCount, 1);
  assert.match(offlineSheet.querySelector('.history-body').textContent, /60 kg × 10/);

  // 2) Timeout / network error without status (online) -> neutral copy (not "Sem conexão") + retry
  let timeoutAttempt = 0;
  const pTimeout = await bootStandalone({
    online: true,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) {
        timeoutAttempt++;
        if (timeoutAttempt === 1) throw new Error('timeout');
        return jsonRes(200, { name: 'Supino', sessions: [{ date: '2026-12-01', work: [{ kg: 75, reps: 6, rir: 1 }] }] });
      }
      throw new Error('unexpected ' + url);
    },
  });
  pTimeout.view.querySelector('.history-btn').click();
  await flush();
  const timeoutSheet = pTimeout.doc.getElementById('sheet');
  const timeoutAlert = timeoutSheet.querySelector('[role="alert"]').textContent;
  assert.doesNotMatch(timeoutAlert, /sem conexão/i, 'timeout while online uses neutral message');
  assert.match(timeoutAlert, /tente novamente/i);
  button(timeoutSheet, 'Tentar novamente').click();
  await flush();
  assert.equal(timeoutAttempt, 2);
  assert.match(timeoutSheet.querySelector('.history-body').textContent, /75 kg × 6/);

  // 3) 503 / 5xx -> retryable error + focus kept inside sheet on retry
  let serverAttempt = 0;
  const p503 = await bootStandalone({
    online: true,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) {
        serverAttempt++;
        if (serverAttempt === 1) return jsonRes(503, { status: 'rejected', code: 'history_unavailable' });
        return jsonRes(200, { name: 'Supino', sessions: [{ date: '2026-12-01', work: [{ kg: 85, reps: 5, rir: 1 }] }] });
      }
      throw new Error('unexpected ' + url);
    },
  });
  p503.view.querySelector('.history-btn').click();
  await flush();
  const sheet503 = p503.doc.getElementById('sheet');
  assert.match(sheet503.querySelector('[role="alert"]').textContent, /indisponível/i);
  const retry503 = button(sheet503, 'Tentar novamente');
  retry503.focus();
  retry503.click();
  assert.equal(p503.doc.activeElement, p503.doc.getElementById('sheet-title'), 'focus moves to sheet title when retry button is replaced');
  await flush();
  assert.equal(serverAttempt, 2);
  assert.match(sheet503.querySelector('.history-body').textContent, /85 kg × 5/);

  // 4) 401 -> locks standalone preserving drafts
  const storage401 = storageWith(standaloneDraft(acct, today(), otherSession, { cards: notedCards('rascunho 401') }));
  const p401 = await bootStandalone({
    storage: storage401,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) return jsonRes(401, { status: 'rejected', code: 'session' });
      throw new Error('unexpected ' + url);
    },
  });
  p401.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(p401.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.match(p401.view.textContent, /sessão expirou/i);
  assert.equal(JSON.parse(storage401.getItem(otherDraftKey)).cards[0].note, 'rascunho 401', 'drafts preserved after 401 on history');

  // 5) 403 -> locks standalone preserving drafts
  const storage403 = storageWith(standaloneDraft(acct, today(), otherSession, { cards: notedCards('rascunho 403') }));
  const p403 = await bootStandalone({
    storage: storage403,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) return jsonRes(403, { status: 'rejected', code: 'origin' });
      throw new Error('unexpected ' + url);
    },
  });
  p403.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(p403.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.equal(JSON.parse(storage403.getItem(otherDraftKey)).cards[0].note, 'rascunho 403', 'drafts preserved after 403 on history');

  // 6) 409 account -> locks standalone without clobbering other account sessionKey and preserving drafts
  const storage409 = storageWith(standaloneDraft(acct, today(), otherSession, { cards: notedCards('rascunho 409') }));
  const p409 = await bootStandalone({
    storage: storage409,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url.startsWith('/api/exercises/history?')) {
        storage409.setItem(SESSION_KEY, JSON.stringify({ account: 'other', catalog: workoutCatalog() }));
        return jsonRes(409, { status: 'rejected', code: 'account' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  p409.view.querySelector('.history-btn').click();
  await flush();
  assert.equal(p409.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.match(p409.view.textContent, /sessão mudou para outra conta/i);
  assert.equal(JSON.parse(storage409.getItem(SESSION_KEY)).account, 'other');
  assert.equal(JSON.parse(storage409.getItem(otherDraftKey)).cards[0].note, 'rascunho 409', 'drafts preserved after 409 account on history');
});

test('Telegram mode never renders exercise history controls or calls /api/exercises/history', async () => {
  const fetchCalls = [];
  const app = await boot({
    catalog: Object.assign({}, SAMPLE, { wk: [1, 2, 3, 2] }),
    globals: {
      fetch: async (url) => { fetchCalls.push(url); return jsonRes(200, {}); },
    },
  });
  assert.equal(app.doc.querySelector('.history-btn'), null);
  assert.equal(app.doc.querySelector('.evolution-history-btn'), null);
  assert.equal(fetchCalls.filter((u) => String(u).includes('/exercises/history')).length, 0);
});

test('standalone: the exercise beat and the "Treino feito" finale keep save and undo intact', async () => {
  const STROLL = fs.readFileSync(path.join(__dirname, '..', 'src', 'stroll.js'), 'utf8');
  const acct = 'luan';
  const subId = '77777777777777777777777777777777';
  const plan = SAMPLE.plan.filter((r) => r.s === SAMPLE.next).slice(0, 2).map((r) => Object.assign({}, r, { p: '1×8–10' }));
  const catalog = () => workoutCatalog({ plan });
  const cardsFresh = C.planCards(C.normalizeCatalog(catalog()), SAMPLE.next);
  const p = await bootStandalone({
    prelude: [['stroll.js', STROLL]],
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: subId, complete: false, cards: cardsFresh })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: catalog() });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === `/api/workouts/${subId}/undo` && init.method === 'POST') return jsonRes(200, { status: 'undone' });
      throw new Error('unexpected ' + url);
    },
  });
  const cardEls = () => p.view.querySelectorAll('.card');
  const open = (i) => { if (cardEls()[i].querySelector('.card-head').getAttribute('aria-expanded') !== 'true') cardEls()[i].querySelector('.card-head').click(); };
  const type = (field, value) => { field.value = value; field.dispatchEvent({ type: 'input', target: field, bubbles: true }); };
  const fill = (i, kg, reps) => {
    type(cardEls()[i].querySelectorAll('.step-input')[0], kg);
    type(cardEls()[i].querySelectorAll('.step-input')[1], reps);
  };

  open(0);
  fill(0, '60', '8');
  p.timers.run(2000);
  assert.equal(cardEls()[0].querySelector('.card-head').getAttribute('aria-expanded'), 'true');
  assert.match(p.say(), /Concluir exercício/);
  cardEls()[0].querySelector('.confirm-set-btn').click();
  p.timers.run(400);
  assert.equal(p.doc.body.querySelector('.stroll-ghosts'), null, 'the beat finished on its own');
  assert.equal(cardEls()[0].querySelector('.card-head').getAttribute('aria-expanded'), 'false');
  assert.equal(cardEls()[1].querySelector('.card-head').getAttribute('aria-expanded'), 'true');

  fill(1, '50', '10');
  p.timers.run(2000);
  assert.equal(p.doc.body.querySelector('.stroll-finale'), null);
  cardEls()[1].querySelector('.confirm-set-btn').click();
  p.timers.run(400);
  const finale = p.doc.body.querySelector('.stroll-finale');
  assert.ok(finale, 'finale on screen');
  p.timers.run(400);
  button(finale, 'Revisar e salvar').click();
  assert.equal(p.doc.body.querySelector('.stroll-finale'), null);
  p.timers.run(1000);
  const status = p.review.querySelector('#review-complete');
  assert.ok(status);
  assert.equal(status.checked, false, 'confirming every set does not silently conclude the session');
  assert.equal(p.calls.some(c => c.url === '/api/workouts'), false);
  p.press(); // "Salvar treino"
  await flush();
  const post = p.calls.find((c) => c.url === '/api/workouts');
  assert.ok(post, 'the workout is saved through the normal standalone path');
  const sent = JSON.parse(post.body);
  assert.equal(sent.args.exercises.length, 2);
  assert.equal(sent.args.complete, false, 'untouched session status stays partial');
  button(p.view, 'Desfazer treino').click();
  button(p.view, 'Confirmar desfazimento').click();
  await flush();
  assert.ok(p.calls.some((c) => c.url === `/api/workouts/${subId}/undo`), 'undo still works');
});

/* Standalone Nutrition (Refeição & Água) ---------------------------------------------------- */

function nutritionCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, {
    today: today(),
    foods: ['Arroz branco cozido', 'Peito de frango grelhado', 'Aveia em flocos'],
    fu: ['g'],
    fv: [
      [0, 0, 100, 128, 2.5, 28.1, 0.2, null, null],
      [1, 0, 100, 159, 32, 0, 2.5, null, null],
      [2, 0, 100, 394, 13.9, 66.6, 8.5, null, null],
    ],
    fav: ['Shake pós-treino'],
    meals: ['Café da manhã', 'Almoço', 'Jantar'],
    units: ['g', 'ml', 'un'],
    goal: { k: 2200, p: 160, c: 250, g: 65, w: 3 },
    day: { k: 600, p: 45, c: 70, g: 15, w: 1 },
  }, overrides);
}

function typeInput(field, value) {
  field.value = value;
  field.dispatchEvent({ type: 'input', target: field, bubbles: true });
}

test('today is optional and separates confirmed totals, zeroes and drafts in all three activities', async () => {
  const p = await bootStandalone({
    dialogs: true,
    fetch: async url => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'demo', catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, {
        account: 'demo', catalog: nutritionCatalog({ day: { k: 0, w: 1.25 } }),
      });
      return jsonRes(404, {});
    },
  });
  const sheet = p.doc.getElementById('sheet');
  assert.equal(p.calls.filter(c => c.url.includes('include=nutrition')).length, 0);
  p.doc.getElementById('today-summary').click();
  await flush();
  assert.match(sheet.textContent, /Próximo treino.*Superior A/);
  assert.match(sheet.textContent, /Energia0 kcalProteína—Água1,25 L/);
  button(sheet, 'Voltar ao treino').click();
  p.view.querySelector('.confirm-set-btn').click();
  restBar(p).querySelector('.rest-skip').click();
  p.doc.getElementById('tab-food').click();
  await flush();
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '150');
  button(p.view, '+250 ml').click();
  p.doc.getElementById('tab-workout').click();
  const before = [...p.storage.map];
  const loads = () => p.calls.filter(c => c.url.includes('include=nutrition')).length;
  const beforeOpening = loads();
  p.doc.getElementById('today-summary').click();
  await flush();
  assert.equal(loads(), beforeOpening, 'an immediately preceding food request already provided this account and date');
  assert.match(sheet.textContent, /1 série no rascunho/);
  assert.match(sheet.textContent, /Almoço1 item no prato · rascunho/);
  assert.match(sheet.textContent, /Água a revisar\+250 ml/);
  assert.match(sheet.textContent, /Energia0 kcalProteína—Água1,25 L/);
  assert.deepEqual([...p.storage.map], before);
  button(sheet, 'Voltar ao treino').click();
  assert.match(p.view.querySelector('#daily-entry').textContent, /Série 2 de 2/);
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(p.view.querySelector('.plate-qty-input').value, '150');
  assert.ok(p.view.querySelector('#water-send'));
  assert.equal(p.calls.filter(c => c.method === 'POST').length, 0);
});

test('today fails closed offline, rejects stale totals and ignores a response after closing', async () => {
  let resolve;
  let fresh = false;
  const p = await bootStandalone({
    online: false,
    fetch: async url => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'demo', catalog: workoutCatalog() });
      if (url.includes('include=nutrition')) {
        if (fresh) return new Promise(r => { resolve = r; });
        return jsonRes(200, { account: 'demo', catalog: nutritionCatalog({ today: '2020-01-01' }) });
      }
      return jsonRes(404, {});
    },
  });
  const sheet = p.doc.getElementById('sheet');
  p.doc.getElementById('today-summary').click();
  assert.match(sheet.textContent, /Sem conexão/);
  assert.equal(p.calls.filter(c => c.url.includes('include=nutrition')).length, 0);
  p.ctx.navigator.onLine = true;
  button(sheet, 'Tentar de novo').click();
  await flush();
  assert.match(sheet.textContent, /confirmar a data/);
  assert.doesNotMatch(sheet.textContent, /600 kcal/);
  fresh = true;
  button(sheet, 'Tentar de novo').click();
  await flush();
  button(sheet, 'Voltar ao treino').click();
  resolve(jsonRes(200, { account: 'other', catalog: nutritionCatalog() }));
  await flush();
  assert.ok(p.view.querySelector('#today-summary'));
  assert.doesNotMatch(sheet.textContent, /600 kcal/);
});

test('today locks the tab if the server returns a different account and never shows its totals', async () => {
  const p = await bootStandalone({ fetch: async url =>
    url === '/api/catalog' ? jsonRes(200, { account: 'demo', catalog: workoutCatalog() })
      : jsonRes(200, { account: 'other', catalog: nutritionCatalog() }),
  });
  p.doc.getElementById('today-summary').click();
  await flush();
  assert.equal(p.doc.getElementById('standalone-title').textContent, 'Entrar no Shape');
  assert.ok(p.doc.getElementById('sheet').hidden);
  assert.doesNotMatch(p.doc.getElementById('sheet').textContent, /600 kcal/);
});

function addFoodOnTab(p, mealName, query, foodName, qty) {
  button(p.view, mealName).click();
  const search = p.view.querySelector('input[type="search"]');
  assert.ok(search, 'food search input is visible');
  typeInput(search, query);
  const hit = button(p.view, foodName);
  assert.ok(hit, `food result "${foodName}" is rendered`);
  hit.click();
  const qtyInput = p.view.querySelector('.qty-row input');
  assert.ok(qtyInput, 'quantity input is visible');
  typeInput(qtyInput, qty);
  button(p.view, 'Pôr no prato').click();
}

test('standalone nutrition: fast reentry shares one pending read and releases it for retry', async () => {
  const waiting = [];
  const p = await bootStandalone({ fetch: async url => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: workoutCatalog() });
    if (url === '/api/catalog?include=nutrition') return new Promise(resolve => waiting.push(resolve));
    return jsonRes(404, {});
  } });
  for (const tab of ['food', 'workout', 'food', 'workout', 'food']) {
    p.doc.getElementById('tab-' + tab).click();
    await flush();
  }
  assert.equal(waiting.length, 1);
  waiting.shift()(jsonRes(502, {}));
  await flush();
  button(p.view, 'Tentar novamente').click();
  await flush();
  assert.equal(waiting.length, 1);
  waiting.shift()(jsonRes(200, { account: 'luan', catalog: nutritionCatalog() }));
  await flush();
  assert.match(p.view.textContent, /600 \/ 2200 kcal/);
  assert.equal(Object.hasOwn(JSON.parse(p.storage.getItem(SESSION_KEY)).catalog, 'foods'), false);
});

test('standalone nutrition: lazy-loads GET /api/catalog?include=nutrition on Refeição tab and caches in memory', async () => {
  const acct = 'luan';
  let nutFetches = 0;
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog?include=nutrition') {
        nutFetches++;
        return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Boot stays fast: only workout catalog (and non-blocking profile check) fetched, tabs are visible.
  assert.equal(p.calls.filter((c) => c.url === '/api/catalog').length, 1);
  assert.equal(p.calls[0].url, '/api/catalog');
  assert.equal(nutFetches, 0);
  assert.equal(p.doc.querySelector('.tabs').hidden, false);

  // Switch to Refeição tab -> fetches nutrition catalog with credentials and X-Shape-Account.
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(nutFetches, 1);
  const nutCall = p.calls.find((c) => c.url === '/api/catalog?include=nutrition');
  assert.ok(nutCall);
  assert.equal(nutCall.method, 'GET');
  assert.equal(nutCall.credentials, 'same-origin');
  assert.equal(nutCall.headers['X-Shape-Account'], acct);
  assert.equal(p.doc.querySelector('.standalone-connection').textContent, 'Refeição');
  assert.match(p.view.textContent, /Hoje vs\. meta/);
  assert.match(p.view.textContent, /600 \/ 2200 kcal/);
  assert.match(p.view.textContent, /1 L \/ 3 L/);

  // Switching back to Treino and returning to Refeição uses in-memory cache without refetching.
  p.doc.getElementById('tab-workout').click();
  await flush();
  assert.equal(p.doc.querySelector('.standalone-connection').textContent, 'Treino');
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(nutFetches, 1, 'cached nutrition catalog reused');
  assert.match(p.view.textContent, /600 \/ 2200 kcal/);
});

test('standalone nutrition: POST /api/meals saves meal, prevents double submit, clears plate and refreshes Hoje vs. Meta', async () => {
  const acct = 'luan';
  let dayState = { k: 600, p: 45, c: 70, g: 15, w: 1 };
  let resolveMeal;
  const mealCalls = [];

  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') {
        return jsonRes(200, { account: acct, catalog: nutritionCatalog({ day: dayState }) });
      }
      if (url === '/api/meals' && init.method === 'POST') {
        mealCalls.push({ body: JSON.parse(init.body), headers: init.headers, credentials: init.credentials });
        return new Promise((resolve) => { resolveMeal = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();

  addFoodOnTab(p, 'Almoço', 'frango', 'Peito de frango grelhado', '200');
  assert.match(p.view.textContent, /Peito de frango grelhado/);

  // Review meal
  p.press(); // "Revisar refeição (1)"
  p.timers.run(400);
  assert.equal(p.review.hidden, false);
  assert.equal(p.doc.getElementById('dock-primary').textContent, 'Salvar refeição');

  // Double-click prevention while in flight
  p.press();
  p.press();
  await flush(2);
  assert.equal(mealCalls.length, 1, 'double-click blocked while request is in flight');
  assert.equal(p.doc.getElementById('dock-primary').disabled, true);
  assert.equal(p.doc.getElementById('dock-primary').getAttribute('aria-busy'), 'true');
  assert.equal(p.doc.getElementById('dock-secondary').disabled, true);

  // Verify exact contract
  const sent = mealCalls[0];
  assert.equal(sent.credentials, 'same-origin');
  assert.equal(sent.headers['X-Shape-Account'], acct);
  assert.equal(sent.headers['Content-Type'], 'application/json');
  assert.equal(sent.body.v, 1);
  assert.equal(sent.body.t, 'food');
  assert.match(sent.body.id, /^[0-9a-f]{32}$/);
  assert.equal(sent.body.args.date, today());
  assert.equal(sent.body.args.meal, 'Almoço');
  assert.deepEqual(sent.body.args.items, [{ food: 'Peito de frango grelhado', qty: 200, unit: 'g' }]);

  // Server confirms saved and subsequent nutrition refresh returns updated day totals
  dayState = { k: 918, p: 109, c: 70, g: 20, w: 1 };
  resolveMeal(jsonRes(200, { status: 'saved' }));
  await flush(8);

  assert.equal(p.review.hidden, true);
  assert.equal(p.view.hidden, false);
  assert.match(p.view.textContent, /Refeição salva na planilha/);
  assert.match(p.view.textContent, /Prato vazio/);
  assert.match(p.view.textContent, /918 \/ 2200 kcal/, 'daily balance updated from refreshed catalog');
  assert.match(p.view.textContent, /109 \/ 160 g/, 'protein balance updated from refreshed catalog');
});

async function repeatMealPilot({ storage = storageWith(), account = 'demo', onMeal } = {}) {
  const posts = [];
  const p = await bootStandalone({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account, catalog: nutritionCatalog() });
      if (init.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body) });
        if (url === '/api/meals' && onMeal) return onMeal();
        if (url === '/api/meals' || url === '/api/water') return jsonRes(200, { status: 'saved' });
      }
      throw new Error('unexpected ' + url);
    },
  });
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.ok(p.view.querySelector('#meal-choices'));
  const key = 'shape-miniapp:v2:f:' + encodeURIComponent('standalone:' + account);
  return { ...p, posts, draft: () => JSON.parse(storage.getItem(key)) };
}

async function submitTestMeal(p) {
  p.press();
  p.timers.run(400);
  assert.equal(p.review.hidden, false);
  p.press();
  await flush(8);
}

test('standalone nutrition 5.1: repeat keeps selected date and meal, water preserves edits, explicit save posts once', async () => {
  const p = await repeatMealPilot();
  assert.equal(p.view.querySelector('#repeat-meal'), null);
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '100');
  addFoodOnTab(p, 'Almoço', 'frango', 'Peito de frango grelhado', '200');
  await submitTestMeal(p);
  assert.deepEqual(p.posts.map(c => c.url), ['/api/meals']);
  const original = p.posts[0].body;
  assert.ok(p.view.querySelector('#repeat-meal'), 'available immediately after saved');

  p.doc.querySelectorAll('.date-chip')[1].click();
  button(p.view, 'Jantar').click();
  p.view.querySelector('#repeat-meal').click();
  assert.equal(p.view.querySelector('#repeat-meal'), null);
  const copy = p.draft();
  assert.match(copy.id, /^[0-9a-f]{32}$/);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.date, daysAgo(1));
  assert.equal(copy.meal, 'Jantar');
  assert.match(p.doc.getElementById('say').textContent, /Almoço.*rascunho de Jantar/);
  assert.deepEqual(copy.items.map(i => Number(i.qty)), [100, 200]);
  assert.equal(p.posts.length, 1);

  typeInput(p.view.querySelector('.plate-qty-input'), '150');
  const edited = p.draft();
  const water = p.view.querySelector('.water-box');
  let scrolled = false;
  water.scrollIntoView = () => { scrolled = true; };
  p.view.querySelector('#meal-water').click();
  assert.ok(scrolled || p.doc.activeElement === water);
  button(water, '+500 ml').click();
  p.view.querySelector('#water-send').click();
  p.timers.run(400);
  assert.equal(p.posts.length, 1);
  p.press();
  await flush(8);
  assert.deepEqual(p.posts.map(c => c.url), ['/api/meals', '/api/water']);
  assert.deepEqual(p.posts[1].body.args, { date: daysAgo(1), waterDeltaL: 0.5 });
  assert.deepEqual(p.draft(), edited);
  assert.equal(p.view.querySelectorAll('.plate-item').length, 2);

  p.press();
  p.timers.run(400);
  assert.equal(p.review.hidden, false);
  assert.equal(p.posts.length, 2);
  p.press();
  p.press();
  await flush(8);
  assert.deepEqual(p.posts.map(c => c.url), ['/api/meals', '/api/water', '/api/meals']);
  const saved = p.posts[2].body;
  assert.notEqual(saved.id, original.id);
  assert.equal(saved.args.date, daysAgo(1));
  assert.equal(saved.args.meal, 'Jantar');
  assert.deepEqual(saved.args.items, [{ ...original.args.items[0], qty: 150 }, original.args.items[1]]);
});

for (const mode of ['retry', 'quota', 'blocked']) test('offline logout with failed lock write: ' + mode, async () => {
  const storage = storageWith(standaloneDraft('first', today(), SAMPLE.next, { cards: notedCards('preserve') }));
  const draftKey = [...storage.map.keys()][0];
  const p = await bootStandalone({ storage, fetch: async url => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'first', catalog: workoutCatalog() });
    throw new Error('offline');
  } });
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'first');
  const write = storage.setItem, remove = storage.removeItem;
  storage.setItem = (key, value) => {
    if (key === SESSION_KEY && (mode !== 'retry' || storage.getItem(key))) throw new Error('quota');
    write(key, value);
  };
  storage.removeItem = key => {
    if (key === SESSION_KEY && mode === 'blocked') throw new Error('blocked');
    remove(key);
  };
  p.ctx.navigator.onLine = false;
  button(p.doc.body, 'Sair').click();
  await flush(16);
  assert.ok(p.doc.getElementById('standalone-code'));
  assert.match(storage.getItem(draftKey), /preserve/);
  if (mode === 'retry') assert.deepEqual(JSON.parse(storage.getItem(SESSION_KEY)), { locked: true });
  else {
    assert.match(p.view.textContent, /Não foi possível confirmar a saída/);
    assert.doesNotMatch(p.say(), /Sessão bloqueada/);
  }
  if (mode !== 'blocked') {
    const reopened = await bootStandalone({ storage, online: false, fetch: async () => { throw new Error('offline'); } });
    assert.ok(reopened.doc.getElementById('standalone-code'));
    assert.equal(reopened.view.querySelectorAll('.card').length, 0);
  }
});

test('logout removes only this account’s last meal shortcut, even when offline', async () => {
  const p = await repeatMealPilot();
  const other = C.draftStore(p.storage, 'standalone:other');
  const own = C.draftStore(p.storage, 'standalone:demo');
  other.saveLastMeal({ date: today(), meal: 'Jantar', items: [{ description: 'Sopa' }] });
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '100');
  await submitTestMeal(p);
  const catalog = C.normalizeCatalog(nutritionCatalog(), true);
  assert.ok(own.loadLastMeal(today(), catalog));
  addFoodOnTab(p, 'Jantar', 'aveia', 'Aveia em flocos', '40');
  p.ctx.navigator.onLine = false;
  button(p.doc.body, 'Sair').click();
  await flush();
  assert.equal(p.draft().meal, 'Jantar');
  assert.equal(p.draft().items[0].food, 'Aveia em flocos');
  assert.equal(p.draft().items[0].qty, '40');
  assert.equal(own.loadLastMeal(today(), catalog), null);
  assert.equal(other.loadLastMeal(today(), catalog).meal, 'Jantar');
  assert.equal(p.posts.length, 1);
});

for (const scenario of ['expired', 'switched', 'corrupt offline catalog']) {
  test('cold start clears only the previous meal shortcut and keeps the draft: ' + scenario, async () => {
    const cached = scenario === 'corrupt offline catalog' ? { v: 999 } : workoutCatalog();
    const storage = storageWith({ [SESSION_KEY]: { account: 'demo', catalog: cached } });
    const own = C.draftStore(storage, 'standalone:demo');
    const other = C.draftStore(storage, 'standalone:other');
    other.saveLastMeal({ date: today(), meal: 'Almoço', items: [{ description: 'Macarrão' }] });
    own.saveLastMeal({ date: today(), meal: 'Jantar', items: [{ description: 'Sopa' }] });
    const catalog = C.normalizeCatalog(nutritionCatalog(), true);
    assert.ok(own.loadLastMeal(today(), catalog));
    own.saveFood({ date: today(), meal: 'Almoço', items: [{ kind: 'description', description: 'Arroz' }] });
    const draft = storage.getItem(own.foodKey);
    assert.ok(draft);
    await bootStandalone({ storage, fetch: async url => {
      if (scenario === 'expired') return jsonRes(401, { code: 'unauthorized' });
      if (scenario === 'corrupt offline catalog') throw new Error('offline');
      if (url === '/api/catalog') return jsonRes(200, { account: 'other', catalog: workoutCatalog() });
      return jsonRes(404, {});
    } });
    const session = JSON.parse(storage.getItem(SESSION_KEY));
    if (scenario === 'switched') assert.equal(session.account, 'other');
    else assert.equal(session.locked, true);
    assert.equal(own.loadLastMeal(today(), catalog), null);
    assert.equal(other.loadLastMeal(today(), catalog).meal, 'Almoço');
    assert.equal(storage.getItem(own.foodKey), draft);
  });
}

test('standalone nutrition 5.1: reopening restores only the latest confirmed meal for this account today or yesterday', async () => {
  const p = await repeatMealPilot();
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '100');
  await submitTestMeal(p);
  addFoodOnTab(p, 'Jantar', 'aveia', 'Aveia em flocos', '40');
  await submitTestMeal(p);
  assert.equal(p.posts.length, 2);
  for (const offset of [0, 1]) {
    const resumed = await repeatMealPilot({ storage: storageWith(Object.fromEntries(p.storage.map)) });
    if (offset) resumed.doc.querySelectorAll('.date-chip')[offset].click();
    const repeat = resumed.view.querySelector('#repeat-meal');
    assert.ok(repeat, 'repeat available after reopening');
    repeat.click();
    assert.equal(resumed.draft().meal, 'Jantar');
    assert.equal(resumed.draft().date, daysAgo(offset));
    assert.deepEqual(resumed.view.querySelectorAll('.plate-name').map(el => el.textContent), ['Aveia em flocos']);
    assert.equal(resumed.posts.length, 0);
  }
  const other = await repeatMealPilot({ storage: p.storage, account: 'other' });
  assert.equal(other.view.querySelector('#repeat-meal'), null);
  const back = await repeatMealPilot({ storage: p.storage });
  assert.equal(back.view.querySelector('#repeat-meal'), null);
});

test('standalone nutrition 5.1: changed source needs a fresh tap, mixed portions can be edited before saving', async () => {
  const storage = storageWith();
  const store = C.draftStore(storage, 'standalone:demo');
  store.saveLastMeal({ date: today(), meal: 'Almoço', items: [{ description: 'Sopa' }] });
  const p = await repeatMealPilot({ storage });
  const stale = p.view.querySelector('#repeat-meal');
  store.saveLastMeal({ date: daysAgo(1), meal: 'Jantar', items: [
    { favorite: 'Shake pós-treino', portions: 1 },
    { description: 'Pão', qty: 2, unit: 'un' },
    { description: 'Salada' },
  ] });
  stale.click();
  assert.match(p.doc.getElementById('say').textContent, /última refeição mudou/);
  assert.equal(p.view.querySelector('.plate-item'), null);
  const updated = p.view.querySelector('#repeat-meal');
  assert.match(updated.textContent, /Jantar de ontem/);
  updated.click();
  button(p.view.querySelector('.mini-step'), '+').click();
  typeInput(p.view.querySelector('.plate-qty-input'), '3');
  assert.equal(p.posts.length, 0);
  await submitTestMeal(p);
  assert.deepEqual(p.posts[0].body.args.items, [
    { favorite: 'Shake pós-treino', portions: 1.5 },
    { description: 'Pão', qty: 3, unit: 'un' },
    { description: 'Salada' },
  ]);
});

test('standalone nutrition 5.1: a stale repeat button cannot overwrite an occupied plate', async () => {
  const p = await repeatMealPilot();
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '100');
  await submitTestMeal(p);
  const stale = p.view.querySelector('#repeat-meal');
  assert.ok(stale);
  addFoodOnTab(p, 'Jantar', 'aveia', 'Aveia em flocos', '50');
  const before = p.draft();
  assert.equal(p.view.querySelector('#repeat-meal'), null);
  stale.click();
  assert.deepEqual(p.draft(), before);
  assert.deepEqual(p.view.querySelectorAll('.plate-name').map(el => el.textContent), ['Aveia em flocos']);
  assert.equal(p.posts.length, 1);
});

test('standalone nutrition 5.1: an unconfirmed POST does not unlock repeat on an empty plate', async () => {
  const p = await repeatMealPilot({ onMeal: () => jsonRes(200, { status: 'pending' }) });
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '100');
  await submitTestMeal(p);
  assert.equal(p.posts.length, 1);
  // Simulate discarding the unsaved draft, keeping any saved meal history.
  p.storage.removeItem('shape-miniapp:v2:f:' + encodeURIComponent('standalone:demo'));
  const resumed = await repeatMealPilot({ storage: p.storage });
  assert.equal(resumed.view.querySelector('.plate-item'), null);
  assert.equal(resumed.view.querySelector('#repeat-meal'), null);
});

test('standalone nutrition: POST /api/water saves water delta, prevents double submit and refreshes Hoje vs. Meta', async () => {
  const acct = 'luan';
  let dayState = { k: 600, p: 45, c: 70, g: 15, w: 1 };
  let resolveWater;
  const waterCalls = [];

  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') {
        return jsonRes(200, { account: acct, catalog: nutritionCatalog({ day: dayState }) });
      }
      if (url === '/api/water' && init.method === 'POST') {
        waterCalls.push({ body: JSON.parse(init.body), headers: init.headers, credentials: init.credentials });
        return new Promise((resolve) => { resolveWater = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();

  // Add +500 ml and open water review
  button(p.view, '+500 ml').click();
  assert.match(p.view.textContent, /1,5 L \/ 3 L/);
  p.view.querySelector('#water-send').click();
  p.timers.run(400);
  assert.equal(p.review.hidden, false);
  assert.equal(p.doc.getElementById('dock-primary').textContent, 'Salvar água');

  // Double-click prevention
  p.press();
  p.press();
  await flush(2);
  assert.equal(waterCalls.length, 1);
  assert.equal(p.doc.getElementById('dock-primary').disabled, true);

  const sent = waterCalls[0];
  assert.equal(sent.credentials, 'same-origin');
  assert.equal(sent.headers['X-Shape-Account'], acct);
  assert.equal(sent.headers['Content-Type'], 'application/json');
  assert.equal(sent.body.v, 1);
  assert.equal(sent.body.t, 'water');
  assert.match(sent.body.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(sent.body.args, { date: today(), waterDeltaL: 0.5 });

  dayState = { k: 600, p: 45, c: 70, g: 15, w: 1.5 };
  resolveWater(jsonRes(200, { status: 'saved' }));
  await flush(8);

  assert.equal(p.review.hidden, true);
  assert.match(p.view.textContent, /Água salva na planilha/);
  assert.match(p.view.textContent, /1,5 L \/ 3 L/);
  assert.equal(p.view.querySelector('#water-send'), null, 'pending water delta cleared after save');
});

test('standalone nutrition: offline prevents network call and preserves meal draft and submission id', async () => {
  const acct = 'luan';
  let postCount = 0;
  const p = await bootStandalone({
    online: true,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      if (url === '/api/meals' && init.method === 'POST') {
        postCount++;
        return jsonRes(200, { status: 'saved' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '150');
  p.press();
  p.timers.run(400);

  // Go offline before tapping save
  p.ctx.navigator.onLine = false;
  p.press();
  await flush();
  assert.equal(postCount, 0, 'no POST attempted while offline');
  assert.equal(p.review.hidden, false);
  const errEl = p.review.querySelector('.standalone-nutrition-error');
  assert.ok(errEl, 'offline alert shown in review');
  assert.match(errEl.textContent, /Sem conexão/i);

  // Draft and id are persisted in localStorage
  const foodDraftKey = `shape-miniapp:v2:f:${encodeURIComponent('standalone:' + acct)}`;
  const savedDraft = JSON.parse(p.storage.getItem(foodDraftKey));
  assert.ok(savedDraft && /^[0-9a-f]{32}$/.test(savedDraft.id));
  assert.equal(savedDraft.items.length, 1);

  // Coming back online and retrying sends the same id
  p.ctx.navigator.onLine = true;
  p.press();
  await flush(8);
  assert.equal(postCount, 1);
  const sent = JSON.parse(p.calls.find((c) => c.url === '/api/meals').body);
  assert.equal(sent.id, savedDraft.id, 'offline retry reuses original submission id');
});

test('standalone nutrition: timeout and 503 preserve draft and retry idempotently with same submission id', async () => {
  const acct = 'luan';
  const sentIds = [];
  let attempt = 0;

  const p = await bootStandalone({
    online: true,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      if (url === '/api/meals' && init.method === 'POST') {
        attempt++;
        sentIds.push(JSON.parse(init.body).id);
        if (attempt === 1) return new Promise(() => {}); // triggers 35s timeout
        if (attempt === 2) return jsonRes(503, { status: 'uncertain' });
        return jsonRes(200, { status: 'saved' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();
  addFoodOnTab(p, 'Jantar', 'aveia', 'Aveia em flocos', '60');
  p.press();
  p.timers.run(400);

  // Attempt 1: timeout
  p.press();
  p.timers.run(36000);
  await flush();
  assert.equal(p.review.hidden, false);
  assert.match(p.review.querySelector('.standalone-nutrition-error').textContent, /Não foi possível confirmar/i);
  assert.equal(p.doc.getElementById('dock-primary').textContent, 'Tentar novamente');

  // Attempt 2: 503 uncertain
  p.press();
  await flush();
  assert.match(p.review.querySelector('.standalone-nutrition-error').textContent, /Não foi possível confirmar/i);

  // Attempt 3: 200 saved (durable receipt)
  p.press();
  await flush(8);
  assert.equal(sentIds.length, 3);
  assert.equal(sentIds[0], sentIds[1], '503 retry reuses exact same submission id');
  assert.equal(sentIds[1], sentIds[2], 'confirmed retry reuses exact same submission id');
  assert.equal(p.review.hidden, true);
  assert.match(p.view.textContent, /Refeição salva na planilha/);
});

test('standalone nutrition: 401, 403 and 409 account lock standalone and preserve food draft', async () => {
  for (const [label, status, body, expectedMsg] of [
    ['401', 401, { status: 'rejected', code: 'session' }, /sessão expirou/i],
    ['403', 403, { status: 'rejected', code: 'origin' }, /sessão expirou/i],
    ['409 account', 409, { status: 'rejected', code: 'account' }, /outra conta/i],
  ]) {
    const acct = 'luan';
    const storage = storageWith();
    const p = await bootStandalone({
      storage,
      fetch: async (url, init) => {
        if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
        if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
        if (url === '/api/meals' && init.method === 'POST') return jsonRes(status, body);
        throw new Error('unexpected ' + url);
      },
    });

    p.doc.getElementById('tab-food').click();
    await flush();
    addFoodOnTab(p, 'Almoço', 'frango', 'Peito de frango grelhado', '180');
    p.press();
    p.timers.run(400);
    p.press();
    await flush();

    assert.match(p.view.textContent, expectedMsg, `${label} locks standalone with expected message`);
    assert.ok(p.view.querySelector('#standalone-code'), `${label} shows login screen`);
    assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).locked, true, label + ' blocks offline restore');

    const foodDraftKey = `shape-miniapp:v2:f:${encodeURIComponent('standalone:' + acct)}`;
    const preserved = JSON.parse(storage.getItem(foodDraftKey));
    assert.ok(preserved, `${label} preserves food draft in localStorage`);
    assert.equal(preserved.meal, 'Almoço');
    assert.equal(preserved.items[0].food, 'Peito de frango grelhado');
  }
});

test('standalone nutrition: 422 sheet_rejected and 409 submission_conflict show recoverable feedback and rotate id', async () => {
  const acct = 'luan';
  const sentIds = [];
  let attempt = 0;

  const p = await bootStandalone({
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      if (url === '/api/meals' && init.method === 'POST') {
        attempt++;
        sentIds.push(JSON.parse(init.body).id);
        if (attempt === 1) return jsonRes(422, { status: 'rejected', code: 'sheet_rejected' });
        if (attempt === 2) return jsonRes(409, { status: 'uncertain', code: 'submission_conflict' });
        return jsonRes(200, { status: 'saved' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();
  addFoodOnTab(p, 'Almoço', 'arroz', 'Arroz branco cozido', '100');
  p.press();
  p.timers.run(400);

  // Attempt 1: 422 sheet_rejected -> shows error & rotates ID
  p.press();
  await flush();
  assert.match(p.review.querySelector('.standalone-nutrition-error').textContent, /planilha recusou/i);

  // Attempt 2: 409 submission_conflict -> uses new ID, then rotates ID again
  p.press();
  await flush();
  assert.notEqual(sentIds[1], sentIds[0], '422 sheet_rejected rotated submission id');
  assert.match(p.review.querySelector('.standalone-nutrition-error').textContent, /código de envio já foi usado/i);

  // Attempt 3: succeeds with newly rotated ID
  p.press();
  await flush(8);
  assert.notEqual(sentIds[2], sentIds[1], '409 submission_conflict rotated submission id');
  assert.match(p.view.textContent, /Refeição salva na planilha/);
});

test('standalone nutrition: catalog load error (offline / 502) allows retry and 401/account mismatch locks standalone', async () => {
  const acct = 'luan';
  let catalogAttempts = 0;

  const p = await bootStandalone({
    online: true,
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') {
        catalogAttempts++;
        if (catalogAttempts === 1) return jsonRes(502, { status: 'rejected', code: 'catalog_unavailable' });
        return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(catalogAttempts, 1);
  assert.match(p.view.textContent, /indisponível/i);
  assert.equal(p.doc.getElementById('dock-primary').hidden, true, 'primary dock hidden while catalog is in error state');

  // Retry succeeds
  button(p.view, 'Tentar novamente').click();
  await flush();
  assert.equal(catalogAttempts, 2);
  assert.match(p.view.textContent, /Hoje vs\. meta/);
  assert.equal(p.doc.getElementById('dock-primary').hidden, false);

  // Account mismatch on nutrition catalog locks standalone
  const pMismatch = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'other', catalog: nutritionCatalog() });
      throw new Error('unexpected ' + url);
    },
  });
  pMismatch.doc.getElementById('tab-food').click();
  await flush();
  assert.match(pMismatch.view.textContent, /outra conta/i);
  assert.ok(pMismatch.view.querySelector('#standalone-code'));
  assert.equal(JSON.parse(pMismatch.storage.getItem(SESSION_KEY)).locked, true);
});

test('standalone nutrition: failed post-save silent refresh followed by refreshStandaloneCatalog never leaves Refeição empty or stuck', async () => {
  const acct = 'luan';
  const workoutSubId = 'f'.repeat(32);
  let nutFetches = 0;
  let nutShouldFail = false;

  const p = await bootStandalone({
    storage: storageWith(standaloneDraft(acct, today(), SAMPLE.next, { id: workoutSubId, complete: true, cards: [] })),
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') {
        nutFetches++;
        if (nutShouldFail) return jsonRes(502, { status: 'rejected', code: 'catalog_unavailable' });
        return jsonRes(200, { account: acct, catalog: nutritionCatalog({ day: { k: 600, p: 45, c: 70, g: 15, w: 1.5 } }) });
      }
      if (url === '/api/water' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      if (url === '/api/workouts' && init.method === 'POST') return jsonRes(200, { status: 'saved' });
      throw new Error('unexpected ' + url);
    },
  });

  // 1. Open Refeição -> loads nutrition catalog
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(nutFetches, 1);

  // 2. Save water, but post-save silent nutrition refresh fails (502), leaving nutritionCache empty
  nutShouldFail = true;
  button(p.view, '+500 ml').click();
  p.view.querySelector('#water-send').click();
  p.timers.run(400);
  p.press(); // "Salvar água"
  await flush(8);
  assert.equal(nutFetches, 2, 'silent post-save refresh attempted and failed');

  // 3. Switch to Treino and save workout -> triggers refreshStandaloneCatalog (GET /api/catalog)
  p.doc.getElementById('tab-workout').click();
  await flush();
  p.press(); // "Revisar treino"
  p.timers.run(400);
  p.press(); // "Salvar treino"
  await flush(8);
  button(p.view, 'Voltar à ficha').click();
  await flush();

  // 4. Return to Refeição while nutrition endpoint is still failing -> shows retryable error (never empty/stuck)
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(nutFetches, 3);
  const retryBtn = button(p.view, 'Tentar novamente');
  assert.ok(retryBtn, 'Refeição offers retry instead of rendering empty/broken form');

  // 5. Retry after backend recovers -> full food catalog & Hoje vs. meta restored
  nutShouldFail = false;
  retryBtn.click();
  await flush();
  assert.equal(nutFetches, 4);
  assert.match(p.view.textContent, /Hoje vs\. meta/);
  assert.ok(p.view.querySelector('input[type="search"]'), 'food search catalog available again');
});

test('standalone nutrition: shows clear feedback when standaloneBusy is active and warns about duplicates on 503 water', async () => {
  const acct = 'luan';
  const queuedWorkoutId = 'e'.repeat(32);
  let waterCalls = 0;
  let resolveWorkout;
  const storage = storageWith();

  const p = await bootStandalone({
    storage,
    online: true,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      if (url === '/api/workouts' && init.method === 'POST') {
        return new Promise((resolve) => { resolveWorkout = resolve; });
      }
      if (url === '/api/water' && init.method === 'POST') {
        waterCalls++;
        return jsonRes(503, { status: 'uncertain' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Open Refeição and enter water review
  p.doc.getElementById('tab-food').click();
  await flush();
  button(p.view, '+250 ml').click();
  p.view.querySelector('#water-send').click();
  p.timers.run(400);
  assert.equal(p.review.hidden, false);

  // Trigger a workout queue sync in flight (sets standaloneBusy = true)
  const queuedPayload = C.serializePayload('workout', { date: today(), session: SAMPLE.next, exercises: [], complete: true }, queuedWorkoutId).json;
  storage.setItem(
    `shape-standalone:queue:v1:${encodeURIComponent(acct)}:${queuedWorkoutId}`,
    JSON.stringify({ id: queuedWorkoutId, json: queuedPayload, queued: true, created: 1 }),
  );
  p.pageEvent('online');
  await flush(2);

  // Attempting to save water while workout sync is active gives explicit pt-BR feedback and does not POST
  p.press();
  await flush(2);
  assert.equal(waterCalls, 0, 'water POST blocked while workout sync is active');
  assert.match(p.say(), /Aguarde a sincronização de treinos terminar/i);

  // Finish workout sync, return to Refeição water review, and verify 503 warns about duplicate water
  resolveWorkout(jsonRes(200, { status: 'saved' }));
  await flush(8);
  button(p.view, 'Voltar à ficha').click();
  await flush();
  p.doc.getElementById('tab-food').click();
  await flush();
  button(p.view, '+250 ml').click();
  p.view.querySelector('#water-send').click();
  p.timers.run(400);
  p.press();
  await flush();
  assert.equal(waterCalls, 1);
  const errEl = p.review.querySelector('.standalone-nutrition-error');
  assert.ok(errEl);
  assert.match(errEl.textContent, /pode já ter sido gravado/i);
  assert.match(errEl.textContent, /duplicidade/i);
});

test('standalone multi-user login: discovers capabilities, remembers lastUser, sends {user, code} and isolates accounts', async () => {
  const storage = storageWith();
  let currentAccount = '';
  const loginBodies = [];
  const luanCatalog = workoutCatalog({ next: 'A', sessions: ['A'] });
  const brenoCatalog = workoutCatalog({ next: 'B', sessions: ['B'] });

  const p = await bootStandalone({
    storage,
    online: true,
    fetch: async (url, init) => {
      if (url === '/api/capabilities') {
        return jsonRes(200, {
          authMode: 'multi',
          features: { plan: true, progress: true, checkins: true, customFoods: true },
        });
      }
      if (url === '/api/session' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        loginBodies.push(body);
        currentAccount = body.user;
        return jsonRes(200, { status: 'signed_in' });
      }
      if (url === '/api/session' && init.method === 'DELETE') {
        currentAccount = '';
        return jsonRes(200, { status: 'signed_out' });
      }
      if (url === '/api/catalog') {
        if (!currentAccount) return jsonRes(401, { status: 'rejected', code: 'session' });
        return jsonRes(200, {
          account: currentAccount,
          catalog: currentAccount === 'luan' ? luanCatalog : brenoCatalog,
        });
      }
      if (url === '/api/profile') {
        return jsonRes(200, {
          today: today(),
          profile: { name: currentAccount },
          objective: { analysisType: 'manutencao', name: 'Manutenção' },
          routine: { strengthPerWeek: 4 },
          goals: { kcal: 2200, protein: 160, waterL: 3 },
          onboarding: { needsOnboarding: false, completed: true, dismissed: false, missingFields: [] },
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Capabilities resolved to multi -> #standalone-user rendered above #standalone-code
  const userInput = p.doc.getElementById('standalone-user');
  const codeInput = p.doc.getElementById('standalone-code');
  assert.ok(userInput, 'multi-user login renders #standalone-user');
  assert.ok(codeInput, 'multi-user login renders #standalone-code');
  assert.equal(userInput.getAttribute('autocomplete'), 'username');
  assert.equal(userInput.getAttribute('autocapitalize'), 'none');
  assert.equal(userInput.getAttribute('spellcheck'), 'false');
  assert.equal(userInput.getAttribute('aria-label'), 'Usuário');

  // Sign in as Luan (with uppercase + spaces to verify normalization)
  userInput.value = '  Luan  ';
  codeInput.value = '  secret-luan  ';
  p.view.querySelector('.standalone-login').submit();
  await flush(8);

  assert.deepEqual(loginBodies[0], { user: 'luan', code: 'secret-luan' });
  assert.equal(storage.getItem('shape.lastUser'), 'luan');

  // Pre-seed a non-empty workout draft for Luan on another session key so saveDraft() preserves it
  const luanDraftKey = `shape-miniapp:v2:w:${encodeURIComponent('standalone:luan')}:${today()}:Outro`;
  storage.setItem(
    luanDraftKey,
    JSON.stringify({ v: 1, savedAt: 1, date: today(), session: 'Outro', complete: false, cards: [{ name: 'Supino', work: [{ kg: '80', reps: '8' }] }] }),
  );
  button(p.doc.body, 'Sair').click();
  await flush(6);

  // An explicit sign-out on a shared device must not expose the last username
  const userInput2 = p.doc.getElementById('standalone-user');
  assert.ok(userInput2);
  assert.equal(userInput2.value, '');

  // Switch to Breno
  userInput2.value = 'breno';
  p.doc.getElementById('standalone-code').value = 'secret-breno';
  p.view.querySelector('.standalone-login').submit();
  await flush(8);

  assert.deepEqual(loginBodies[1], { user: 'breno', code: 'secret-breno' });
  assert.equal(storage.getItem('shape.lastUser'), 'breno');
  // Luan's draft remains preserved in localStorage under standalone:luan
  assert.ok(storage.getItem(luanDraftKey), 'Luan draft preserved in isolated storage key');
  // Active session snapshot belongs to Breno
  assert.equal(JSON.parse(storage.getItem(SESSION_KEY)).account, 'breno');
});

test('standalone login falls back gracefully to single mode on 404 or single capabilities', async () => {
  for (const mode of ['404', 'single']) {
    const loginBodies = [];
    const p = await bootStandalone({
      online: true,
      fetch: async (url, init) => {
        if (url === '/api/capabilities') {
          if (mode === '404') return jsonRes(404, { error: 'not_found' });
          return jsonRes(200, {
            authMode: 'single',
            features: { plan: false, progress: false, checkins: false, customFoods: false },
          });
        }
        if (url === '/api/catalog') return jsonRes(401, { status: 'rejected', code: 'session' });
        if (url === '/api/session' && init.method === 'POST') {
          loginBodies.push(JSON.parse(init.body));
          return jsonRes(401, { status: 'rejected', code: 'code' });
        }
        throw new Error('unexpected ' + url);
      },
    });
    assert.equal(p.doc.getElementById('standalone-user'), null, `mode=${mode} must not render #standalone-user`);
    p.doc.getElementById('standalone-code').value = 'legacy-code';
    p.view.querySelector('.standalone-login').submit();
    await flush(6);
    assert.deepEqual(loginBodies[0], { code: 'legacy-code' });
  }
});

test('standalone login revalidates /api/capabilities across single -> multi -> single transitions without reload', async () => {
  const storage = storageWith();
  let serverAuthMode = 'single';
  let currentAccount = '';
  let capCalls = 0;
  const loginBodies = [];
  const cat = workoutCatalog({ next: 'A', sessions: ['A'] });

  const p = await bootStandalone({
    storage,
    online: true,
    fetch: async (url, init) => {
      if (url === '/api/capabilities') {
        capCalls += 1;
        return jsonRes(200, {
          authMode: serverAuthMode,
          features: {
            plan: serverAuthMode === 'multi',
            progress: serverAuthMode === 'multi',
            checkins: serverAuthMode === 'multi',
            customFoods: serverAuthMode === 'multi',
          },
        });
      }
      if (url === '/api/session' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        loginBodies.push(body);
        currentAccount = body.user || 'legacy';
        return jsonRes(200, { status: 'signed_in' });
      }
      if (url === '/api/session' && init.method === 'DELETE') {
        currentAccount = '';
        return jsonRes(200, { status: 'signed_out' });
      }
      if (url === '/api/catalog') {
        if (!currentAccount) return jsonRes(401, { status: 'rejected', code: 'session' });
        return jsonRes(200, { account: currentAccount, catalog: cat });
      }
      if (url === '/api/profile') {
        return jsonRes(200, {
          today: today(),
          profile: { name: currentAccount },
          objective: { analysisType: 'manutencao', name: 'Manutenção' },
          routine: { strengthPerWeek: 4 },
          goals: { kcal: 2200, protein: 160, waterL: 3 },
          onboarding: { needsOnboarding: false, completed: true, dismissed: false, missingFields: [] },
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Initial mode: single -> no #standalone-user
  assert.equal(capCalls, 1);
  assert.equal(p.doc.getElementById('standalone-user'), null);
  p.doc.getElementById('standalone-code').value = 'single-code';
  p.view.querySelector('.standalone-login').submit();
  await flush(8);
  assert.deepEqual(loginBodies[0], { code: 'single-code' });

  // Server switches to multi before user logs out (no tab reload)
  serverAuthMode = 'multi';
  button(p.doc.body, 'Sair').click();
  await flush(8);
  assert.equal(capCalls, 2);
  const userInput = p.doc.getElementById('standalone-user');
  assert.ok(userInput, 'single -> multi transition renders #standalone-user on reopen');
  userInput.value = 'luan';
  p.doc.getElementById('standalone-code').value = 'multi-code';
  p.view.querySelector('.standalone-login').submit();
  await flush(8);
  assert.deepEqual(loginBodies[1], { user: 'luan', code: 'multi-code' });

  // Server rolls back to single before user logs out again (no tab reload)
  serverAuthMode = 'single';
  button(p.doc.body, 'Sair').click();
  await flush(8);
  assert.equal(capCalls, 3);
  assert.equal(p.doc.getElementById('standalone-user'), null, 'multi -> single transition removes #standalone-user on reopen');
  assert.equal(p.view.querySelector('label[for="standalone-user"]'), null);
  p.doc.getElementById('standalone-code').value = 'rollback-code';
  p.view.querySelector('.standalone-login').submit();
  await flush(8);
  assert.deepEqual(loginBodies[2], { code: 'rollback-code' });
});

test('standalone login awaits in-flight /api/capabilities before submitting POST /api/session', async () => {
  const storage = storageWith();
  let resolveCaps;
  let capCalls = 0;
  const loginBodies = [];
  let currentAccount = '';
  const cat = workoutCatalog({ next: 'A', sessions: ['A'] });

  const p = await bootStandalone({
    storage,
    online: true,
    fetch: async (url, init) => {
      if (url === '/api/capabilities') {
        capCalls += 1;
        if (capCalls === 1) {
          return new Promise((resolve) => {
            resolveCaps = resolve;
          });
        }
        return jsonRes(200, {
          authMode: 'multi',
          features: { plan: true, progress: true, checkins: true, customFoods: true },
        });
      }
      if (url === '/api/session' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        loginBodies.push(body);
        currentAccount = body.user || 'legacy';
        return jsonRes(200, { status: 'signed_in' });
      }
      if (url === '/api/catalog') {
        if (!currentAccount) return jsonRes(401, { status: 'rejected', code: 'session' });
        return jsonRes(200, { account: currentAccount, catalog: cat });
      }
      if (url === '/api/profile') {
        return jsonRes(200, {
          today: today(),
          profile: { name: currentAccount },
          objective: { analysisType: 'manutencao', name: 'Manutenção' },
          routine: { strengthPerWeek: 4 },
          goals: { kcal: 2200, protein: 160, waterL: 3 },
          onboarding: { needsOnboarding: false, completed: true, dismissed: false, missingFields: [] },
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Capabilities is still in-flight; #standalone-user is not rendered yet
  assert.equal(capCalls, 1);
  assert.equal(p.doc.getElementById('standalone-user'), null);

  // User types code and submits while capabilities is still in-flight
  const codeInput = p.doc.getElementById('standalone-code');
  codeInput.value = 'secret-luan';
  p.view.querySelector('.standalone-login').submit();
  await flush(4);

  // Must NOT have sent POST /api/session yet
  assert.equal(loginBodies.length, 0);

  // Resolve capabilities to multi -> must reveal #standalone-user and NOT send {code} without user
  resolveCaps(
    jsonRes(200, {
      authMode: 'multi',
      features: { plan: true, progress: true, checkins: true, customFoods: true },
    }),
  );
  await flush(6);

  assert.equal(loginBodies.length, 0, 'must not send {code} when in-flight discovery resolves to multi');
  const userInput = p.doc.getElementById('standalone-user');
  assert.ok(userInput, '#standalone-user rendered after in-flight capabilities resolves to multi');
  assert.equal(codeInput.value, 'secret-luan', 'code preserved so user only needs to enter username');

  // Now user fills username and submits -> sends {user, code}
  userInput.value = 'luan';
  p.view.querySelector('.standalone-login').submit();
  await flush(8);
  assert.deepEqual(loginBodies[0], { user: 'luan', code: 'secret-luan' });
});

test('standalone food portions: alias and typo search, portion chips fill grams, gated by features.foodPortions', async () => {
  const acct = 'luan';
  const fx = [
    [0, 'arroz|arroz cozido', [['1 colher de sopa cheia', 25], ['4 colheres de sopa', 100]]],
    [1, 'galeto|frango', []],
  ];
  for (const foodPortions of [true, false]) {
    const mealCalls = [];
    const p = await bootStandalone({
      fetch: async (url, init) => {
        if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { foodPortions } });
        if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
        if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
        if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog({ fx }) });
        if (url === '/api/meals' && init.method === 'POST') {
          mealCalls.push(JSON.parse(init.body));
          return jsonRes(200, { status: 'saved' });
        }
        throw new Error('unexpected ' + url);
      },
    });
    p.doc.getElementById('tab-food').click();
    await flush();
    button(p.view, 'Almoço').click();
    const search = p.view.querySelector('input[type="search"]');
    typeInput(search, 'galeto'); // alias
    assert.ok(button(p.view, 'Peito de frango grelhado'), 'alias finds the food');
    typeInput(search, 'frnago'); // one swapped letter, 6 letters
    assert.ok(button(p.view, 'Peito de frango grelhado'), 'one typo still finds the food');
    typeInput(search, 'arroz');
    button(p.view, 'Arroz branco cozido').click();

    const chip = button(p.view, '1 colher de sopa cheia · 25 g');
    if (!foodPortions) {
      assert.equal(chip, undefined, 'no portion chips without features.foodPortions');
      continue;
    }
    assert.ok(chip, 'portion chip rendered with its grams');
    assert.equal(chip.getAttribute('aria-pressed'), 'false');
    chip.click();
    assert.equal(p.view.querySelector('.qty-row input').value, '25', 'chip fills the grams');
    assert.equal(button(p.view, '1 colher de sopa cheia · 25 g').getAttribute('aria-pressed'), 'true');
    // The grams field stays editable after a chip.
    typeInput(p.view.querySelector('.qty-row input'), '30');
    button(p.view, 'Pôr no prato').click();
    p.press();
    p.timers.run(400);
    p.press();
    await flush(8);
    assert.equal(mealCalls.length, 1);
    assert.deepEqual(mealCalls[0].args.items, [{ food: 'Arroz branco cozido', qty: 30, unit: 'g' }]);
    assert.equal('source' in mealCalls[0].args, false, 'typed plate is manual (field omitted)');
  }
});

test('standalone Refeição shows the TACO / USDA source attribution as plain text', async () => {
  const acct = 'luan';
  const p = await bootStandalone({
    fetch: async (url) => {
      if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { foodPortions: true } });
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog: workoutCatalog() });
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: acct, catalog: nutritionCatalog() });
      throw new Error('unexpected ' + url);
    },
  });
  p.doc.getElementById('tab-food').click();
  await flush();
  const credit = p.view.querySelector('.food-source-credit');
  assert.ok(credit, 'attribution line rendered in the food view');
  assert.equal(credit.textContent, 'Base nutricional: TACO 4ª ed. (NEPA/Unicamp) e USDA FoodData Central.');
  assert.match(credit.textContent, /TACO/);
  assert.match(credit.textContent, /NEPA\/Unicamp/);
  assert.match(credit.textContent, /USDA/);
});

// Load progression suggestion (spec bloco 2, section 3) -------------------------------------------

const daysAgo = (n) => new Date(Date.parse(today()) - n * 86400000).toISOString().slice(0, 10);

function suggestionCatalog(last) {
  const plan = SAMPLE.plan.map((row, i) => (i === 0 ? { ...row, lastWork: last } : row));
  return workoutCatalog({ plan, today: today() });
}

const suggestionPilot = (last, opts = {}) => bootStandalone({
  ...opts,
  fetch: async (url) => (url.startsWith('/api/catalog')
    ? jsonRes(200, { account: 'luan', catalog: suggestionCatalog(last) })
    : jsonRes(404, { error: 'not_found' })),
});

const NEXT = { kg: 62.5, reps: 8, kind: 'load', why: '10 reps com RIR 2 nas duas últimas sessões' };

test('the suggestion chip fills series 1 on tap and never sends anything', async () => {
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  const chip = button(p.view, 'Subir carga62,5 kg × 8');
  assert.ok(chip, p.view.textContent);
  assert.equal(p.view.querySelector('.suggest-why').textContent,
    'Treino de ' + C.shortDate(daysAgo(3)) + ' · ' + NEXT.why);
  const field = (label) => p.view.querySelectorAll('input').find((i) => i.getAttribute('aria-label') === label);
  assert.equal(field('kg da série 1').getAttribute('value') || field('kg da série 1').value, '');

  const before = p.calls.length;
  chip.click();
  const value = (label) => field(label).getAttribute('value') || field(label).value;
  assert.equal(value('kg da série 1'), '62,5');
  assert.equal(value('reps da série 1'), '8');
  assert.equal(p.calls.length, before, 'filling is not saving');
});

test('× hides the suggestion until the exercise has a newer session', async () => {
  const storage = storageWith();
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT }, { storage });
  const hide = p.view.querySelectorAll('button')
    .find((b) => b.getAttribute('aria-label') === `Esconder sugestão de ${SAMPLE.plan[0].e}`);
  hide.click();
  assert.equal(p.view.querySelector('.suggest'), null);

  const same = await suggestionPilot({ date: daysAgo(3), next: NEXT }, { storage });
  assert.equal(same.view.querySelector('.suggest'), null);
  const newer = await suggestionPilot({ date: daysAgo(1), next: NEXT }, { storage });
  assert.ok(newer.view.querySelector('.suggest'));
});

test('no chip for a stale cached suggestion, one logged today or a malformed one', async () => {
  for (const last of [
    undefined,
    { date: daysAgo(22), next: NEXT },
    { date: today(), next: NEXT },
    { date: daysAgo(3), next: { ...NEXT, kg: '62' } },
    { date: daysAgo(3), next: { ...NEXT, reps: 0 } },
  ]) {
    const p = await suggestionPilot(last);
    assert.equal(p.view.querySelector('.suggest'), null, JSON.stringify(last));
  }
});

test('the Telegram page ignores a suggestion in its catalog', async () => {
  const p = await boot({ catalog: suggestionCatalog({ date: daysAgo(3), next: NEXT }) });
  assert.equal(p.doc.querySelector('.suggest'), null);
});

test('no chip while logging a past date; it comes back on today', async () => {
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  const chips = () => p.doc.querySelectorAll('.date-chip');
  const openFirstCard = () => {
    if (!p.view.querySelector('.card.is-open')) p.view.querySelector('.card-head').click();
    assert.ok(p.view.querySelector('.card.is-open'), 'the first exercise card is open');
  };
  openFirstCard();
  assert.ok(p.view.querySelector('.suggest'));

  chips()[1].click(); // yesterday
  openFirstCard();
  assert.equal(p.view.querySelector('.suggest'), null);

  chips()[0].click();
  openFirstCard();
  assert.ok(p.view.querySelector('.suggest'));
});

// Progression in the card and in the focus view ----------------------------------------------------

const inputOf = (root, label) => root.querySelectorAll('input').find((i) => i.getAttribute('aria-label') === label);
const typeInto = (input, value) => {
  input.value = value;
  input.dispatchEvent({ type: 'input', bubbles: false, target: input });
};
const suggestBox = (root) => root.querySelector('.suggest');
const chipText = (root) => suggestBox(root).querySelector('.suggest-chip').textContent;
/** Collapse and reopen the first card: a fresh render of it. */
const rerenderFirstCard = (p) => {
  p.view.querySelector('.card-head').click();
  p.view.querySelector('.card-head').click();
  assert.ok(p.view.querySelector('.card.is-open'), 'the first card is open again');
};

// The fake DOM has no dialog, layout or comment nodes; just enough of them to open the focus view.
const FOCUS_PRELUDE = ['focus-prelude.js', `
  (function () {
    var proto = Element.prototype;
    proto.getBoundingClientRect = function () { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; };
    proto.before = function (node) { this.parentNode.insertBefore(node, this); };
    proto.replaceWith = function (node) { this.parentNode.replaceChild(node, this); };
    proto.remove = function () { if (this.parentNode) this.parentNode.removeChild(this); };
    proto.toggleAttribute = function (k, force) {
      var on = force === undefined ? !this.hasAttribute(k) : !!force;
      if (on) this.setAttribute(k, ''); else this.removeAttribute(k);
      return on;
    };
    proto.showModal = function () { this.open = true; };
    proto.close = function () { this.open = false; };
    document.createComment = function () { return document.createElement('x-comment'); };
    var app = document.createElement('div');
    app.setAttribute('id', 'app');
    document.body.appendChild(app);
  })();
`];
const focusPilot = (last, opts = {}) => suggestionPilot(last, { ...opts, dialogs: true, prelude: [FOCUS_PRELUDE] });
const openFocus = (p) => {
  p.view.querySelector('.focus-enter').click();
  const dialog = p.doc.querySelector('dialog');
  assert.ok(dialog && dialog.open, 'the focus view is open');
  return dialog;
};

test('core: kind, bodyweight target and where series 1 stands', () => {
  const last = (next) => ({ date: '2026-12-10', next });
  assert.equal(C.loadSuggestion(last({ kg: 62.5, reps: 8, kind: 'load' })).kind, 'load');
  assert.equal(C.loadSuggestion(last({ kg: 60, reps: 9, kind: 'reps' })).kind, 'reps');
  assert.equal(C.loadSuggestion(last({ kg: 60, reps: 9 })).kind, '', 'a cache without kind makes no claim');
  assert.equal(C.loadSuggestion(last({ kg: 60, reps: 9, kind: 'deload' })).kind, '');
  assert.equal(C.loadSuggestion(last({ kg: 0, reps: 9, kind: 'load' })), null, 'more weight to 0 kg is contradictory');

  const text = (next) => C.suggestionText(C.loadSuggestion(last(next)));
  assert.deepEqual(text({ kg: 62.5, reps: 8, kind: 'load', why: ' 10 reps ' }),
    { action: 'Subir carga', target: '62,5 kg × 8', date: 'Treino de 10/12', why: '10 reps' });
  assert.equal(text({ kg: 60, reps: 9, kind: 'reps' }).action, 'Mesma carga, +reps');
  assert.deepEqual(text({ kg: 0, reps: 9, kind: 'reps' }),
    { action: 'Mais repetições', target: '9 reps', date: 'Treino de 10/12', why: '' });
  assert.equal(text({ kg: 0, reps: 1 }).target, '1 rep');
  assert.equal(text({ kg: 60, reps: 9 }).action, 'Sugestão');

  const next = C.loadSuggestion(last({ kg: 62.5, reps: 8, kind: 'load' }));
  const state = (sets, pain, confirmed) => C.suggestionState({ sets, pain }, next, confirmed);
  const blankSet = { kg: '', reps: '', rir: '' };
  assert.equal(state([]), 'ready');
  assert.equal(state([{ kg: '', reps: '', rir: '2' }]), 'ready', 'an RIR alone stays and takes the fill');
  assert.equal(state([{ kg: '62,5', reps: '8', rir: '' }]), 'applied');
  assert.equal(state([{ kg: '60', reps: '', rir: '' }]), 'filled');
  assert.equal(state([{ kg: '', reps: '8', rir: '' }]), 'filled');
  assert.equal(state([{ kg: '62,5', reps: '8', rir: '' }], '', true), 'confirmed');
  assert.equal(state([blankSet], '3'), 'pain');
  assert.equal(state([blankSet], 'x'), 'pain', 'an unreadable pain value still suppresses');
  assert.equal(state([blankSet], '0'), 'ready', 'pain 0 is no pain');
  assert.equal(state([{ ...blankSet, type: 'dropset' }]), 'filled');
});

test('a tap fills series 1 only: no confirmation, rest or request, and a second tap changes nothing', async () => {
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  const name = SAMPLE.plan[0].e;
  assert.equal(suggestBox(p.view).querySelector('.suggest-chip').getAttribute('aria-label'),
    `Subir carga 62,5 kg × 8. Toque para preencher a série 1 de ${name}, sem confirmar.`);
  const before = p.calls.length;
  suggestBox(p.view).querySelector('.suggest-chip').click();

  const box = suggestBox(p.view);
  const chip = box.querySelector('.suggest-chip');
  assert.equal(box.getAttribute('data-state'), 'applied');
  assert.equal(chip.getAttribute('aria-label'), `Falta confirmar 62,5 kg × 8 na série 1 de ${name}.`);
  assert.equal(chip.textContent, 'Falta confirmar62,5 kg × 8');
  assert.equal(chip.getAttribute('aria-disabled'), 'true');
  assert.equal(p.doc.activeElement, chip, 'focus lands on the new state');
  assert.match(p.view.querySelector('.confirm-set-btn').textContent, /^Confirmar série 1 · inicia/);
  const bar = p.doc.getElementById('rest-bar');
  assert.ok(!bar || bar.hidden, 'no rest starts');

  typeInto(inputOf(p.view, 'kg da série 1'), '62,5'); // same value: still applied
  chip.click();
  assert.equal(inputOf(p.view, 'kg da série 1').value, '62,5');
  assert.equal(inputOf(p.view, 'reps da série 1').value, '8');
  assert.equal(p.calls.length, before, 'nothing is sent');
});

test('manual values in series 1 are never overwritten: the chip turns inert at once and leaves on the next render', async () => {
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  const box = suggestBox(p.view);
  typeInto(inputOf(p.view, 'kg da série 1'), '70');
  assert.equal(box.getAttribute('data-state'), 'filled');
  assert.equal(chipText(p.view), 'Sugestão pausadaJá preenchida');
  box.querySelector('.suggest-chip').click();
  assert.equal(inputOf(p.view, 'kg da série 1').value, '70');
  assert.equal(inputOf(p.view, 'reps da série 1').value, '');

  typeInto(inputOf(p.view, 'kg da série 1'), '');
  assert.equal(box.getAttribute('data-state'), 'ready', 'cleared again: offered again in place');
  typeInto(inputOf(p.view, 'reps da série 1'), '6');
  rerenderFirstCard(p);
  assert.equal(suggestBox(p.view), null);
});

test('pain on the card suppresses the suggestion in the card and in the focus view', async () => {
  const p = await focusPilot({ date: daysAgo(3), next: NEXT });
  button(p.view, 'Dor').click();
  typeInto(inputOf(p.view, 'dor de 0 a 10'), '0');
  assert.equal(suggestBox(p.view).getAttribute('data-state'), 'ready', 'pain 0 is no pain');
  typeInto(inputOf(p.view, 'dor de 0 a 10'), '2');
  assert.equal(suggestBox(p.view).getAttribute('data-state'), 'pain');
  assert.equal(chipText(p.view), 'Sugestão pausadaDor registrada');
  rerenderFirstCard(p);
  assert.equal(suggestBox(p.view), null);
  assert.equal(suggestBox(openFocus(p)), null);
});

test('confirming the filled series 1 retires the chip; it does not come back', async () => {
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  suggestBox(p.view).querySelector('.suggest-chip').click();
  p.view.querySelector('.confirm-set-btn').click();
  assert.equal(suggestBox(p.view).getAttribute('data-state'), 'confirmed');
  assert.equal(chipText(p.view), 'Sugestão pausadaJá confirmada');
  suggestBox(p.view).querySelector('.suggest-chip').click();
  assert.equal(inputOf(p.view, 'kg da série 1').value, '62,5');
  rerenderFirstCard(p);
  assert.equal(suggestBox(p.view), null);
});

test('same load with more reps, bodyweight and an old cache each say only what the server sent', async () => {
  const reps = await suggestionPilot({ date: daysAgo(2), next: { kg: 60, reps: 9, kind: 'reps', why: '8 reps na última sessão; a faixa vai até 10' } });
  assert.equal(chipText(reps.view), 'Mesma carga, +reps60 kg × 9');

  const bodyweight = await suggestionPilot({ date: daysAgo(2), next: { kg: 0, reps: 9, kind: 'reps', why: '8 reps na última sessão; tente mais uma' } });
  assert.equal(chipText(bodyweight.view), 'Mais repetições9 reps');
  assert.doesNotMatch(suggestBox(bodyweight.view).textContent, /\b0 ?kg/);
  suggestBox(bodyweight.view).querySelector('.suggest-chip').click();
  assert.equal(inputOf(bodyweight.view, 'kg da série 1').value, '0', 'the set still records its 0 kg');
  assert.equal(inputOf(bodyweight.view, 'reps da série 1').value, '9');
  assert.equal(chipText(bodyweight.view), 'Falta confirmar9 reps');

  const old = await suggestionPilot({ date: daysAgo(2), next: { kg: 62.5, reps: 8 } });
  assert.equal(chipText(old.view), 'Sugestão62,5 kg × 8');
  assert.equal(old.view.querySelector('.suggest-why').textContent, 'Treino de ' + C.shortDate(daysAgo(2)));
});

test('a running rest keeps going when the suggestion fills series 1', async () => {
  const p = await suggestionPilot({ date: daysAgo(3), next: NEXT });
  p.view.querySelector('.rest-chip').click();
  const bar = p.doc.getElementById('rest-bar');
  assert.equal(bar.hidden, false);
  const clock = bar.textContent;
  suggestBox(p.view).querySelector('.suggest-chip').click();
  assert.equal(p.doc.getElementById('rest-bar').hidden, false);
  assert.equal(p.doc.getElementById('rest-bar').textContent, clock);
});

test('focus view: series 1 shows the suggestion; a tap fills both views and confirms nothing', async () => {
  const p = await focusPilot({ date: daysAgo(3), next: NEXT });
  const dialog = openFocus(p);
  const box = () => suggestBox(dialog);
  const basis = 'Treino de ' + C.shortDate(daysAgo(3)) + ' · ' + NEXT.why;
  assert.equal(chipText(dialog), 'Subir carga62,5 kg × 8' + basis, 'date and reason inside the chip');
  assert.equal(box().querySelector('.suggest-chip').getAttribute('aria-label'),
    `Subir carga 62,5 kg × 8. Toque para preencher a série 1 de ${SAMPLE.plan[0].e}, sem confirmar. ${basis}.`);
  assert.equal(box().querySelector('.btn-x'), null, 'hiding stays in the card');

  const before = p.calls.length;
  box().querySelector('.suggest-chip').click();
  assert.equal(inputOf(dialog, 'Carga da série 1').value, '62,5');
  assert.equal(inputOf(dialog, 'Repetições da série 1').value, '8');
  assert.equal(inputOf(p.view, 'kg da série 1').value, '62,5', 'the card follows');
  assert.equal(box().getAttribute('data-state'), 'applied');
  assert.equal(p.doc.activeElement, box().querySelector('.suggest-chip'));
  assert.equal(dialog.querySelector('.focus-confirm').textContent, 'Confirmar série 1');
  assert.equal(dialog.querySelector('.focus-break'), null, 'no rest');
  assert.equal(p.calls.length, before);

  const plus = dialog.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === 'Mais 2,5 em Carga da série 1');
  plus.click();
  assert.equal(inputOf(dialog, 'Carga da série 1').value, '65');
  assert.equal(box().getAttribute('data-state'), 'filled', 'inert in place while adjusting');
  box().querySelector('.suggest-chip').click();
  assert.equal(inputOf(dialog, 'Carga da série 1').value, '65');
});

test('focus view: no suggestion for a dismissed one or past series 1', async () => {
  const p = await focusPilot({ date: daysAgo(3), next: NEXT });
  p.view.querySelector('.repeat').click(); // series 1 and 2 from the last session (manual values)
  assert.equal(suggestBox(openFocus(p)), null);

  const q = await focusPilot({ date: daysAgo(3), next: NEXT });
  suggestBox(q.view).querySelector('.btn-x').click();
  assert.equal(suggestBox(openFocus(q)), null);
});

// Superset loads in focus mode ---------------------------------------------------------------------

test('remember login is opt-in and only offered by a compatible multi-account server', async () => {
  for (const [supported, checked] of [[true, true], [true, false], [false, true]]) {
    const p = await bootStandalone({
      fetch: async url => url === '/api/capabilities'
        ? jsonRes(200, { authMode: 'multi', features: { rememberLogin: supported } })
        : jsonRes(401, { code: 'session' }),
    });
    const label = p.view.querySelector('.remember-login');
    assert.equal(!!label.hidden, !supported);
    const input = label.querySelector('input');
    assert.ok(!input.checked);
    input.checked = checked;
    p.doc.getElementById('standalone-user').value = 'demo';
    p.doc.getElementById('standalone-code').value = 'example';
    p.view.querySelector('.standalone-login').submit();
    await flush();
    const request = p.calls.find(c => c.method === 'POST' && c.url === '/api/session');
    assert.equal(JSON.parse(request.body).remember, supported && checked ? true : undefined);
  }
});

async function webRestPage(letter, options = {}) {
  const prelude = [['rest-delivery.js', `
    window.sent = [];
    window.notificationId = '${letter}'.repeat(32);
    window.ShapeRestDelivery = {
      native: () => false, available: key => key === 'testkey', makeId: () => window.notificationId,
      send: async (item, key, req, current) => {
        if (window.notificationId[0] === 'b') await new Promise(resolve => { window.resume = resolve; });
        if (!current()) return false;
        sent.push('post:' + item.id);
        return true;
      },
      cancel: async item => { sent.push('stop:' + item.id); },
    };
    window.Notification = { permission: 'granted', requestPermission() { throw Error('asked'); } };
    navigator.serviceWorker = { getRegistration: async () => ({ active: {}, showNotification() {} }) };
  `]];
  const storage = options.storage || storageWith();
  if (!options.storage) {
    storage.setItem('shape:rest-push:demo', 'on');
    storage.setItem('shape:rest-notice:demo', 'on');
  }
  if (options.permission) prelude.push(['permission.js', 'window.Notification.permission = ' + JSON.stringify(options.permission)]);
  return bootStandalone({ prelude, storage, sessionStorage: options.sessionStorage, now: options.now || 0,
    fetch: async url => {
      if (url === '/api/capabilities') {
        if (options.capabilities) return options.capabilities;
        return jsonRes(200, { authMode: 'multi', features: {}, restPushPublicKey: 'testkey' });
      }
      return jsonRes(200, { account: 'demo', catalog: workoutCatalog() });
    },
  });
}

test('rest delivery: replacing a closed tab cancels its different ID before the next subscription lookup', async () => {
  const a = await webRestPage('a');
  startMinuteRest(a);
  await flush();
  assert.deepEqual([...a.ctx.sent], ['post:' + a.ctx.notificationId]);
  a.pageEvent('pagehide');
  const b = await webRestPage('b', { storage: a.storage });
  startMinuteRest(b);
  await flush();
  assert.deepEqual([...b.ctx.sent], ['stop:' + a.ctx.notificationId]);
  restBar(b).querySelector('.rest-push').click();
  await flush();
  assert.equal(b.storage.getItem('shape:rest-delivery:v1:demo'), null);
  assert.ok(b.ctx.sent.includes('stop:' + b.ctx.notificationId));
  b.ctx.resume();
  await flush();
  assert.ok(!b.ctx.sent.some(entry => entry.startsWith('post:')));
});

test('rest delivery: reload keeps the active ID until the server confirms whether push is available', async () => {
  for (const supported of [true, false]) {
    const a = await webRestPage('a');
    startMinuteRest(a);
    await flush();
    a.pageEvent('pagehide');
    const storage = a.storage, sessionStorage = a.sessionStorage;
    const savedId = () => JSON.parse(sessionStorage.getItem('shape-standalone:rest:v1')).deliveryId;
    let finish;
    const capabilities = new Promise(resolve => { finish = resolve; });
    const b = await webRestPage('c', { storage, sessionStorage, capabilities, now: 500 });
    assert.equal(savedId(), a.ctx.notificationId);
    assert.deepEqual([...b.ctx.sent], []);
    finish(jsonRes(200, { authMode: 'multi', features: {}, restPushPublicKey: supported ? 'testkey' : '' }));
    await flush();
    assert.equal(savedId(), supported ? a.ctx.notificationId : undefined);
    assert.equal(b.ctx.sent.length, supported ? 0 : 1);
    if (supported) {
      assert.equal(restBar(b).querySelector('.rest-push').getAttribute('aria-pressed'), 'true');
      restBar(b).querySelector('.rest-skip').click();
      await flush();
    }
    assert.deepEqual([...b.ctx.sent], ['stop:' + a.ctx.notificationId]);
  }
});

test('rest delivery: reset browser permission cancels a stored push on reload without prompting', async () => {
  for (const permission of ['default', 'denied']) {
    const a = await webRestPage('a');
    startMinuteRest(a);
    await flush();
    a.pageEvent('pagehide');
    const b = await webRestPage('c', { storage: a.storage, sessionStorage: a.sessionStorage, permission, now: 1000 });
    assert.deepEqual([...b.ctx.sent], ['stop:' + a.ctx.notificationId]);
    assert.equal(b.storage.getItem('shape:rest-delivery:v1:demo'), null);
    assert.equal(JSON.parse(b.sessionStorage.getItem('shape-standalone:rest:v1')).deliveryId, undefined);
    assert.equal(restBar(b).hidden, false, 'the in-app timer is still available');
  }
});

test('rest delivery: pending native schedule survives reload and skip cancels without waiting for the acknowledgement', async () => {
  const prelude = [['rest-delivery.js', `
    window.sent = [];
    window.ShapeRestDelivery = {
      native: () => true, available: () => false, makeId: () => 'a'.repeat(32),
      command: async () => true,
      send: item => new Promise(resolve => { window.ack = resolve; sent.push('start:' + item.id); }),
      cancel: async item => { sent.push('stop:' + item.id); },
    };
  `]];
  const p = await restPilot({ prelude });
  startMinuteRest(p);
  restBar(p).querySelector('.rest-notice').click();
  await flush();
  const key = 'shape-standalone:rest:v1';
  const saved = JSON.parse(p.sessionStorage.getItem(key));
  assert.equal(saved.deliveryPending, true);
  assert.equal(saved.deliveryId, 'a'.repeat(32));
  assert.equal(p.ctx.sent[0], 'start:' + saved.deliveryId);
  p.pageEvent('pagehide');
  const next = await restPilot({ prelude, storage: p.storage, sessionStorage: p.sessionStorage, now: 1000 });
  restBar(next).querySelector('.rest-skip').click();
  await flush();
  assert.deepEqual([...next.ctx.sent], ['stop:' + saved.deliveryId]);
  p.ctx.ack(true);
  await flush();
  assert.equal(p.sessionStorage.getItem(key), null, 'a late reply must not restore the skipped timer');
});

test('rest delivery: a lost native acknowledgement cancels by ID, retaining the in-app clock', async () => {
  const p = await restPilot({ prelude: [['rest-delivery.js', `
    window.sent = [];
    window.ShapeRestDelivery = {
      native: () => true, available: () => false, makeId: () => 'b'.repeat(32), command: async () => true,
      send: async item => { sent.push(item.id); return false; },
      cancel: async item => { sent.push('cancel:' + item.id); },
    };
  `]] });
  startMinuteRest(p);
  restBar(p).querySelector('.rest-notice').click();
  await flush();
  assert.equal(p.ctx.sent[1], 'cancel:' + 'b'.repeat(32));
  assert.equal(restBar(p).hidden, false);
  assert.equal(JSON.parse(p.sessionStorage.getItem('shape-standalone:rest:v1')).deliveryId, undefined);
});

test('rest delivery: revocation from a second tab clears pending or confirmed push even without a storage event', async () => {
  const prelude = [['rest-delivery.js', `
    window.sent = [];
    window.ShapeRestDelivery = {
      native: () => false, available: () => true, makeId: () => 'd'.repeat(32),
      subscribe: async () => true,
      send: async (item, key, request, current) => {
        await new Promise(r => { window.resume = r; });
        if (!current()) return false;
        sent.push('post:' + item.id); return true;
      },
      cancel: async item => { sent.push('stop:' + item.id); },
    };
    window.Notification = { permission: 'granted', requestPermission() { throw Error('asked'); } };
    navigator.serviceWorker = { getRegistration: async () => ({ active: {}, showNotification() {} }) };
  `]];
  for (const pending of [true, false]) {
    const p = await restPilot({ prelude });
    const other = await restPilot({ prelude, storage: p.storage });
    startMinuteRest(p);
    startMinuteRest(other);
    const tap = async (tab, q) => { restBar(tab).querySelector(q).click(); await flush(); };
    await tap(p, '.rest-notice');
    other.storageEvent('shape:rest-notice:luan');
    await tap(p, '.rest-push');
    const key = 'shape:rest-push:luan';
    if (!pending) { p.ctx.resume(); await flush(); }
    other.storageEvent(key);
    assert.equal(restBar(other).querySelector('.rest-push').getAttribute('aria-pressed'), 'true');
    await tap(other, '.rest-push');
    assert.equal(p.storage.getItem(key), 'off');
    assert.equal(p.storage.getItem('shape:rest-delivery:v1:luan'), null);
    assert.deepEqual([...other.ctx.sent], ['stop:' + 'd'.repeat(32)]);
    if (pending) { p.ctx.resume(); await flush(); }
    assert.equal(p.ctx.sent.filter(s => s.startsWith('post:')).length, pending ? 0 : 1);
    p.storageEvent(key);
    await flush();
    assert.equal(restBar(p).querySelector('.rest-push').getAttribute('aria-pressed'), 'false');
    assert.equal(JSON.parse(p.sessionStorage.getItem('shape-standalone:rest:v1')).deliveryId, undefined);
  }
});

test('native rest reminders require consent, replace a deadline and cancel a skipped timer by ID', async () => {
  const p = await restPilot({ prelude: [['rest-delivery.js', `
    window.sent = [];
    window.ShapeRestDelivery = {
      native: () => true, available: () => false,
      makeId: () => (sent.length + 1).toString(16).padStart(32, '0'),
      command: async action => { sent.push(action); return true; },
      send: async item => { sent.push(['schedule', item.id, item.endAt]); return true; },
      cancel: async item => { sent.push(['cancel', item.id]); }
    };
  `]] });
  startMinuteRest(p);
  const bar = restBar(p), sent = p.ctx.sent;
  const notice = bar.querySelector('.rest-notice');
  assert.equal(sent.length, 0);
  notice.click();
  await flush();
  assert.equal(sent[0], 'enable');
  assert.equal(sent[1][0], 'schedule');
  const saved = JSON.parse(p.sessionStorage.getItem('shape-standalone:rest:v1'));
  assert.equal(saved.deliveryId, sent[1][1]);
  bar.querySelector('.rest-plus').click();
  await flush();
  assert.equal(sent[2][0], 'cancel');
  assert.equal(sent[2][1], saved.deliveryId);
  assert.equal(sent[3][2] - sent[1][2], 15000);
  assert.notEqual(sent[3][1], saved.deliveryId);
  bar.querySelector('.rest-skip').click();
  await flush();
  assert.equal(sent[4][0], 'cancel');
  assert.equal(sent[4][1], sent[3][1]);
  startMinuteRest(p);
  await flush();
  notice.click();
  await flush();
  assert.equal(sent.at(-1), 'disable');
  assert.equal(notice.getAttribute('aria-pressed'), 'false');
});

test('an accepted Web Push still has local fallback, rapid adjustments coalesce, and displayed IDs do not buzz twice', async () => {
  let displayed = [], currentId = 0;
  const p = await bootStandalone({
    prelude: [['rest-delivery.js', `
      window.sent = [];
      window.ShapeRestDelivery = {
        native: () => false, available: key => key === 'synthetic', subscribe: async () => true,
        makeId: () => (sent.length + 1).toString(16).padStart(32, '0'),
        send: async item => { sent.push(['schedule', item.id]); return true; },
        cancel: async item => { sent.push(['cancel', item.id]); }
      };
    `]],
    fetch: async url => url === '/api/capabilities'
      ? jsonRes(200, { authMode: 'multi', features: {}, restPushPublicKey: 'synthetic' })
      : jsonRes(200, { account: 'demo', catalog: workoutCatalog() }),
  });
  p.ctx.Notification = { permission: 'granted', requestPermission() { throw Error('unexpected'); } };
  p.ctx.navigator.serviceWorker = { async getRegistration() {
    return { active: {}, showNotification: (title, opts) => displayed.push([title, opts]),
      getNotifications: async () => currentId ? [{ data: { id: currentId } }] : [] };
  } };
  startMinuteRest(p);
  const bar = restBar(p), sent = p.ctx.sent;
  bar.querySelector('.rest-notice').click();
  await flush();
  assert.equal(sent.length, 0);
  bar.querySelector('.rest-push').click();
  await flush();
  assert.equal(sent[0][0], 'schedule');
  for (let i = 0; i < 3; i++) bar.querySelector('.rest-plus').click();
  p.timers.run(500);
  await flush();
  assert.deepEqual(Array.from(sent, row => row[0]), ['schedule', 'cancel', 'schedule']);
  p.timers.run(105000);
  await flush();
  assert.equal(displayed.length, 1);
  assert.equal(displayed[0][1].tag, 'shape-rest');
  assert.equal(displayed[0][1].data.id, sent[2][1]);
  startMinuteRest(p);
  await flush();
  currentId = sent.at(-1)[1];
  p.timers.run(61000);
  await flush();
  assert.equal(displayed.length, 1);
});

test('rest notices require a tap and permission, respect skip and never disclose the exercise', async () => {
  const p = await restPilot();
  const notifications = [];
  let prompts = 0;
  p.ctx.Notification = { permission: 'default', async requestPermission() {
    prompts++;
    return this.permission = 'granted';
  } };
  p.ctx.navigator.serviceWorker = { async getRegistration() {
    return { active: {}, showNotification: (title, opts) => notifications.push({ title, opts }) };
  } };
  startMinuteRest(p);
  const toggle = restBar(p).querySelector('.rest-notice');
  assert.equal(prompts, 0);
  toggle.click();
  await flush();
  assert.equal(prompts, 1);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  restBar(p).querySelector('.rest-skip').click();
  p.timers.run(61000);
  await flush();
  assert.equal(notifications.length, 0);
  startMinuteRest(p);
  p.timers.run(61000);
  await flush();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].opts.body, 'Descanso concluído. Hora da próxima série!');
  startMinuteRest(p);
  toggle.click();
  p.timers.run(61000);
  await flush();
  assert.equal(notifications.length, 1);
});

test('denied notification permission leaves the in-app rest alert working', async () => {
  const p = await restPilot();
  let requests = 0;
  p.ctx.Notification = { permission: 'denied', requestPermission() { requests++; } };
  p.ctx.navigator.serviceWorker = { getRegistration() { requests++; } };
  startMinuteRest(p);
  restBar(p).querySelector('.rest-notice').click();
  await flush();
  assert.match(restBar(p).querySelector('.rest-notice-status').textContent, /sem permissão/);
  p.timers.run(61000);
  assert.equal(requests, 0);
  assert.equal(p.doc.getElementById('rest-alert').hidden, false);
});

test('extended workout: adding a manual set after repeating one row still confirms them separately', async () => {
  const plan = SAMPLE.plan.map(row => ({ ...row, p: '2×8', l: '45 kg × 7' }));
  const storage = cachedWorkout();
  storage.setItem(SESSION_KEY, JSON.stringify({ account: 'luan', loginId: 'test-login', catalog: workoutCatalog({ plan }) }));
  const p = await bootStandalone({ storage, online: false });
  const card = () => p.view.querySelector('.card');
  card().querySelector('.repeat').click();
  card().querySelectorAll('.set-pill')[1].click();
  const next = card().querySelectorAll('.work-row')[1].querySelectorAll('.step-input');
  typeInput(next[0], '40');
  typeInput(next[1], '8');
  const confirm = () => card().querySelector('.confirm-set-btn');
  assert.equal(confirm().textContent, 'Voltar à série 1');
  confirm().click();
  assert.match(confirm().textContent, /Confirmar série 1/);
  confirm().click();
  assert.equal(card().querySelectorAll('.set-pill').filter(b => b.classList.contains('is-done')).length, 1);
  assert.equal(card().querySelectorAll('.work-row')[1].hidden, false);
});

test('extended workout: entering a later set never advances past the unfinished first set', async () => {
  const p = await extendedWorkout();
  const card = () => p.view.querySelector('.card');
  const rows = () => card().querySelectorAll('.work-row');
  const confirm = () => card().querySelector('.confirm-set-btn');
  card().querySelectorAll('.set-pill')[1].click();
  const next = rows()[1].querySelectorAll('.step-input');
  typeInput(next[0], '30');
  typeInput(next[1], '9');
  assert.equal(confirm().textContent, 'Voltar à série 1');
  confirm().click();
  assert.equal(rows()[0].hidden, false);
  assert.equal(restBar(p).hidden, true);
  const current = rows()[0].querySelectorAll('.step-input');
  typeInput(current[0], '40');
  typeInput(current[1], '8');
  p.doc.activeElement = null;
  p.timers.run(2000);
  assert.match(confirm().textContent, /Confirmar série 1/);
  assert.match(p.say(), /[Cc]onfirm.*série 1/);
  confirm().click();
  assert.equal(card().querySelectorAll('.set-pill').filter(b => b.classList.contains('is-done')).length, 1);
  assert.equal(rows()[0].hidden, true, 'S1 is complete; only show the pending set');
  assert.equal(rows()[1].querySelector('.step-input').value, '30');
  assert.equal(rows()[1].hidden, false);
});

async function extendedWorkout(reps = 2) {
  const catalog = workoutCatalog({ today: today(), next: 'A', sessions: ['A'],
    workoutLimits: { sets: 20, exercises: 30, bytes: 65536, techniques: true },
    plan: [{ s: 'A', e: 'Supino', g: 'Peito', p: reps + '×8', l: '' }] });
  return bootStandalone({ dialogs: true, prelude: [FOCUS_PRELUDE],
    fetch: async url => url === '/api/catalog' ? jsonRes(200, { account: 'demo', catalog }) : jsonRes(404, {}) });
}

test('extended workout: selecting a technique or adding drops never hides the row being edited', async () => {
  const page = await extendedWorkout();
  const first = () => page.view.querySelector('.card');
  const rows = () => first().querySelectorAll('.work-row');
  const second = selector => rows()[1].querySelector(selector);
  const select = (control, value) => {
    control.value = value;
    control.dispatchEvent({ type: 'change', target: control });
  };
  first().querySelectorAll('.set-pill')[1].click();
  assert.equal(rows()[1].hidden, false);
  select(second('.set-technique'), 'failure');
  assert.equal(rows()[1].hidden, false, 'the edited row must remain reachable after selecting a type');
  assert.ok(page.doc.activeElement === second('.set-technique'));
  select(second('.drop-count'), '2');
  assert.equal(rows().length, 4);
  assert.equal(rows()[1].hidden, false);
  assert.equal(second('.series-extra').open, true);
  assert.ok(page.doc.activeElement === second('.drop-count'));
  assert.equal(first().querySelector('.confirm-set-btn').textContent, 'Voltar à série 1');
  first().querySelector('.confirm-set-btn').click();
  assert.equal(rows()[0].hidden, false);
  assert.equal(rows()[1].hidden, true);
  assert.equal(restBar(page).hidden, true);
  assert.equal(first().querySelectorAll('.set-pill').some(b => b.classList.contains('is-done')), false);
});

test('extended workout: an extra partial set still needs a confirmation on the card and in focus', async () => {
  const p = await extendedWorkout(1);
  const card = () => p.view.querySelector('.card');
  const rows = () => card().querySelectorAll('.work-row');
  const field = (j, k) => rows()[j].querySelectorAll('.step-input')[k];
  const confirm = () => card().querySelector('.confirm-set-btn');
  button(card(), 'Série 2').click();
  typeInput(field(1, 0), '20');
  card().querySelectorAll('.set-pill')[0].click();
  typeInput(field(0, 0), '40');
  typeInput(field(0, 1), '8');
  assert.match(confirm().textContent, /^Confirmar série 1/);
  assert.equal(rows()[1].hidden, true);
  confirm().click();
  assert.equal(restBar(p).hidden, false);
  restBar(p).querySelector('.rest-skip').click();
  assert.equal(card().getAttribute('data-incomplete'), 'true');
  assert.equal(rows()[1].hidden, false);
  assert.equal(field(1, 0).value, '20');
  assert.match(p.doc.getElementById('daily-entry').textContent, /Série 2 de 2/);
  const dialog = openFocus(p);
  assert.equal(inputOf(dialog, 'Carga da série 2').value, '20');
  dialog.querySelector('.focus-exit').click();
  typeInput(field(1, 1), '9');
  assert.equal(confirm().textContent, 'Concluir exercício');
  confirm().click();
  assert.equal(card().getAttribute('data-incomplete'), null);
  assert.equal(p.calls.filter(c => c.method === 'POST').length, 0);
});

test('extended workout: new controls get focus even when another set is still pending', async () => {
  const p = await extendedWorkout();
  for (const [name, target] of [
    ['Série 2', '.work-row'], ['Aquecimento', '.set-warmup'], ['Feeder', '.set-feeder'],
    ['Dor', '.pain-row'], ['Nota', '.textarea'],
  ]) {
    button(p.view.querySelector('.work-extras'), name).click();
    const rows = p.view.querySelectorAll(target), row = rows.at(-1);
    assert.ok(row && !row.hidden, name);
    assert.ok(p.doc.activeElement === (name === 'Nota' ? row : row.querySelector('.step-input')), name);
  }
  assert.equal(restBar(p).hidden, true);
  assert.deepEqual(queuedKeys(p.storage), []);
});

test('extended workout: editing RIR keeps existing buttons and the correct series visible', async () => {
  const p = await extendedWorkout();
  const before = p.view.querySelectorAll('.set-pill');
  typeInput(p.view.querySelector('.series-extra .step-input'), '2');
  const after = p.view.querySelectorAll('.set-pill');
  assert.equal(after.length, before.length);
  assert.ok(after.every((pill, i) => pill === before[i]), 'no new DOM for unchanged trail labels');
  assert.equal(after[0].getAttribute('aria-current'), 'step');
});

test('drop count picker keeps two drops after the final planned set and preserves entered values', async () => {
  const catalog = workoutCatalog({ today: today(), next: 'A', sessions: ['A'],
    workoutLimits: { sets: 8, exercises: 20, bytes: 16384, techniques: true },
    plan: [{ s: 'A', e: 'Supino', g: 'Peito', p: '1×8', l: '' }] });
  const p = await bootStandalone({ dialogs: true, prelude: [FOCUS_PRELUDE],
    fetch: async url => url === '/api/catalog' ? jsonRes(200, { account: 'demo', catalog }) : jsonRes(404, {}) });
  const select = (picker, n) => {
    picker.value = String(n);
    picker.dispatchEvent({ type: 'change', target: picker });
  };
  select(p.view.querySelector('.drop-count'), 1);
  assert.equal(p.view.querySelector('.drop-count').value, '1');
  const dialog = openFocus(p);
  typeInto(inputOf(dialog, 'Carga da série 1'), '40');
  select(dialog.querySelector('.focus-drop'), 2);
  assert.equal(inputOf(dialog, 'Carga da série 1').value, '40');
  for (let n = 1; n <= 3; n++) {
    assert.equal(dialog.querySelector('.focus-break'), null);
    typeInto(inputOf(dialog, 'Carga da série ' + n), String(50 - n * 10));
    typeInto(inputOf(dialog, 'Repetições da série ' + n), '8');
    dialog.querySelector('.focus-confirm').click();
  }
  const raw = p.storage.getItem('shape-miniapp:v2:w:standalone%3Ademo:' + today() + ':A');
  const sets = JSON.parse(raw).cards[0].sets;
  assert.deepEqual(sets.map(s => [s.kg, s.type]), [['40', undefined], ['30', 'dropset'], ['20', 'dropset']]);
});

test('superset focus loads: pairing via .pair-picker keeps distinct weights independent across alternation, reload and payload', async () => {
  const acct = 'demo';
  const firstName = 'Supino reto com barra';
  const secondName = 'Remada curvada';
  const catalog = workoutCatalog({
    today: today(),
    next: 'Superior A',
    sessions: ['Superior A'],
    workoutLimits: { sets: 8, exercises: 20, bytes: 16384, techniques: true },
    plan: [
      {
        s: 'Superior A',
        e: firstName,
        g: 'Peito',
        p: '2×8 RIR 1',
        l: '40 kg × 8 · 40 kg × 8',
        lastWork: { date: daysAgo(3), next: { kg: 42.5, reps: 8, kind: 'load', why: '8 reps com RIR 1 na última sessão' } },
      },
      {
        s: 'Superior A',
        e: secondName,
        g: 'Costas',
        p: '2×10 RIR 1',
        l: '',
      },
    ],
  });
  const posted = [];
  const storage = storageWith();
  const bootPair = (opts = {}) => bootStandalone({
    dialogs: true,
    prelude: [FOCUS_PRELUDE],
    storage,
    ...opts,
    fetch: async (url, init) => {
      if (url === '/api/catalog') return jsonRes(200, { account: acct, catalog });
      if (url === '/api/workouts' && init && init.method === 'POST') {
        posted.push(JSON.parse(init.body));
        return jsonRes(200, { status: 'saved' });
      }
      return jsonRes(404, { error: 'not_found' });
    },
  });

  const p = await bootPair();
  const picker = p.view.querySelectorAll('.card')[0].querySelector('.pair-picker');
  assert.ok(picker, '.pair-picker rendered on the open card');
  picker.value = secondName;
  picker.dispatchEvent({ type: 'change', bubbles: true, target: picker });

  const pairedCards = p.view.querySelectorAll('.card');
  assert.ok(pairedCards[0].querySelector('.work-extras').open);
  assert.match(pairedCards[0].querySelector('.pair-link').textContent, /Editar carga de Remada curvada/);
  assert.equal(pairedCards[0].querySelector('.pair-tag').textContent, `Supersérie · ${secondName}`);
  assert.equal(pairedCards[1].querySelector('.pair-tag').textContent, `Supersérie · ${firstName}`);

  // Round 1: exercise 1 with 40 kg × 8
  const dialog = openFocus(p);
  assert.equal(dialog.querySelector('.focus-title').textContent, firstName);
  typeInto(inputOf(dialog, 'Carga da série 1'), '40');
  typeInto(inputOf(dialog, 'Repetições da série 1'), '8');
  dialog.querySelector('.focus-confirm').click();

  // Alternation switches immediately to exercise 2 without rest or contamination from 40 / 42,5 kg
  assert.equal(dialog.querySelector('.focus-break'), null);
  assert.equal(dialog.querySelector('.focus-title').textContent, secondName);
  assert.equal(dialog.getAttribute('aria-label'), `Modo foco · ${secondName}`);
  assert.equal(suggestBox(dialog), null, 'exercise 1 suggestion must not appear on exercise 2');
  const secondKg1 = inputOf(dialog, 'Carga da série 1');
  const secondReps1 = inputOf(dialog, 'Repetições da série 1');
  assert.equal(secondKg1.value, '', 'exercise 2 starts with empty load');
  assert.equal(secondKg1.getAttribute('placeholder'), '–', 'exercise 1 load does not leak into exercise 2 placeholder');
  assert.equal(secondReps1.value, '');
  assert.equal(secondReps1.getAttribute('placeholder'), '–');

  // Confirming blank exercise 2 must fail instead of adopting exercise 1's 40 kg
  dialog.querySelector('.focus-confirm').click();
  assert.equal(dialog.querySelector('.focus-error').textContent, 'Confira a carga em kg.');
  assert.equal(dialog.querySelector('.focus-title').textContent, secondName);

  // Fill exercise 2 with 12 kg × 10 and confirm -> triggers rest before round 2 on exercise 1
  typeInto(secondKg1, '12');
  typeInto(secondReps1, '10');
  dialog.querySelector('.focus-confirm').click();

  assert.ok(dialog.querySelector('.focus-break'), 'rest starts only after both exercises finish round 1');
  assert.equal(dialog.querySelector('.focus-title').textContent, firstName);
  assert.match(dialog.querySelector('.focus-next').textContent, /Série 2 de 2 · 40 kg × 8/);

  // Skip rest -> round 2 on exercise 1 keeps its own 40 kg × 8 reference
  restBar(p).querySelector('.rest-skip').click();
  assert.equal(dialog.querySelector('.focus-title').textContent, firstName);
  assert.equal(inputOf(dialog, 'Carga da série 2').value, '');
  assert.equal(inputOf(dialog, 'Carga da série 2').getAttribute('placeholder'), '40');
  assert.equal(inputOf(dialog, 'Repetições da série 2').getAttribute('placeholder'), '8');
  dialog.querySelector('.focus-confirm').click();

  // Alternation to round 2 on exercise 2 keeps its own 12 kg × 10 reference (not 40 kg)
  assert.equal(dialog.querySelector('.focus-break'), null);
  assert.equal(dialog.querySelector('.focus-title').textContent, secondName);
  const secondKg2 = inputOf(dialog, 'Carga da série 2');
  const secondReps2 = inputOf(dialog, 'Repetições da série 2');
  assert.equal(secondKg2.value, '');
  assert.equal(secondKg2.getAttribute('placeholder'), '12');
  assert.equal(secondReps2.getAttribute('placeholder'), '10');
  dialog.querySelector('.focus-confirm').click();
  dialog.querySelector('.focus-exit').click();

  // Draft persistence in localStorage
  const draftKey = Object.keys(standaloneDraft(acct, today(), 'Superior A'))[0];
  const savedDraft = JSON.parse(storage.getItem(draftKey));
  assert.ok(savedDraft, 'superset draft persisted');
  assert.equal(savedDraft.cards[0].supersetWith, secondName);
  assert.equal(savedDraft.cards[1].supersetWith, firstName);
  assert.deepEqual(savedDraft.cards[0].sets.map((s) => ({ kg: s.kg, reps: s.reps })), [
    { kg: '40', reps: '8' },
    { kg: '40', reps: '8' },
  ]);
  assert.deepEqual(savedDraft.cards[1].sets.map((s) => ({ kg: s.kg, reps: s.reps })), [
    { kg: '12', reps: '10' },
    { kg: '12', reps: '10' },
  ]);

  // Reload from persisted storage preserves pairing and independent loads
  const reloaded = await bootPair();
  const reloadedCards = reloaded.view.querySelectorAll('.card');
  assert.equal(reloadedCards[0].querySelector('.pair-tag').textContent, `Supersérie · ${secondName}`);
  assert.equal(reloadedCards[1].querySelector('.pair-tag').textContent, `Supersérie · ${firstName}`);
  assert.equal(reloadedCards[0].querySelector('.card-summary').textContent, '40×8  40×8');
  assert.equal(reloadedCards[1].querySelector('.card-summary').textContent, '12×10  12×10');
  if (!reloadedCards[0].classList.contains('is-open')) reloadedCards[0].querySelector('.card-head').click();
  assert.equal(reloaded.view.querySelectorAll('.card')[0].querySelector('.pair-picker').value, secondName);

  // Submitted payload keeps independent loads and bidirectional supersetWith
  submitWorkout(reloaded);
  await flush(8);
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].args.exercises, [
    { name: firstName, supersetWith: secondName, work: [{ kg: 40, reps: 8 }, { kg: 40, reps: 8 }] },
    { name: secondName, supersetWith: firstName, work: [{ kg: 12, reps: 10 }, { kg: 12, reps: 10 }] },
  ]);
});

test('superset focus loads: own history reference on the second exercise is never overwritten by typing on the first', async () => {
  const acct = 'demo';
  const firstName = 'Supino reto com barra';
  const secondName = 'Remada curvada';
  const catalog = workoutCatalog({
    today: today(),
    next: 'Superior A',
    sessions: ['Superior A'],
    workoutLimits: { sets: 8, exercises: 20, bytes: 16384, techniques: true },
    plan: [
      { s: 'Superior A', e: firstName, g: 'Peito', p: '2×8 RIR 1', l: '40 kg × 8 · 40 kg × 8' },
      { s: 'Superior A', e: secondName, g: 'Costas', p: '2×10 RIR 1', l: '12 kg × 10 · 12 kg × 10' },
    ],
  });
  const p = await bootStandalone({
    dialogs: true,
    prelude: [FOCUS_PRELUDE],
    fetch: async (url) => (url === '/api/catalog'
      ? jsonRes(200, { account: acct, catalog })
      : jsonRes(404, { error: 'not_found' })),
  });

  const picker = p.view.querySelectorAll('.card')[0].querySelector('.pair-picker');
  picker.value = secondName;
  picker.dispatchEvent({ type: 'change', bubbles: true, target: picker });

  const dialog = openFocus(p);
  typeInto(inputOf(dialog, 'Carga da série 1'), '45');
  typeInto(inputOf(dialog, 'Repetições da série 1'), '8');
  dialog.querySelector('.focus-confirm').click();

  // Exercise 2 keeps its own 12 kg × 10 reference, unaffected by the 45 kg typed on exercise 1
  assert.equal(dialog.querySelector('.focus-title').textContent, secondName);
  assert.equal(inputOf(dialog, 'Carga da série 1').value, '');
  assert.equal(inputOf(dialog, 'Carga da série 1').getAttribute('placeholder'), '12');
  assert.equal(inputOf(dialog, 'Repetições da série 1').getAttribute('placeholder'), '10');
  // Confirming from hint uses exercise 2's own 12 kg × 10
  dialog.querySelector('.focus-confirm').click();

  const draftKey = Object.keys(standaloneDraft(acct, today(), 'Superior A'))[0];
  const savedDraft = JSON.parse(p.storage.getItem(draftKey));
  assert.deepEqual(savedDraft.cards[0].sets.map((s) => ({ kg: s.kg, reps: s.reps })), [{ kg: '45', reps: '8' }]);
  assert.deepEqual(savedDraft.cards[1].sets.map((s) => ({ kg: s.kg, reps: s.reps })), [{ kg: '12', reps: '10' }]);
});
