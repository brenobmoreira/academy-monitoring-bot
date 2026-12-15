'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { boot: bootTelegram, SAMPLE } = require('./app_harness.js');

const ROOT = path.join(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'src', 'core.js'), 'utf8');
const AVATAR_SRC = fs.readFileSync(path.join(ROOT, 'src', 'avatar.js'), 'utf8');
const BODY_SRC = fs.readFileSync(path.join(ROOT, 'src', 'body.js'), 'utf8');
const STROLL_SRC = fs.readFileSync(path.join(ROOT, 'src', 'stroll.js'), 'utf8');
const PHASE5_SRC = fs.readFileSync(path.join(ROOT, 'src', 'phase5-ui.js'), 'utf8');
const PHASE6_SRC = fs.readFileSync(path.join(ROOT, 'src', 'phase6-ui.js'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function makeCatalog() {
  return {
    v: 1,
    client: 'Luan',
    today: '2026-12-08',
    next: 'Push A',
    sessions: ['Push A', 'Pull A', 'Legs A'],
    plan: [
      { s: 'Push A', n: 'Supino reto', p: '3×8–10', r: '2min', l: '80×8 / 80×8' },
      { s: 'Push A', n: 'Desenvolvimento halter', p: '3×10', r: '1m30', l: '22×10' },
      { s: 'Pull A', n: 'Puxada frente', p: '3×10', r: '1m30', l: '65×10' },
      { s: 'Legs A', n: 'Agachamento livre', p: '4×6–8', r: '2m30', l: '100×6' },
    ],
    ex: ['Supino reto', 'Desenvolvimento halter', 'Puxada frente', 'Agachamento livre'],
    wk: [['Peito', 6], ['Ombros', 4]],
    meals: ['Café da manhã', 'Almoço', 'Jantar'],
    foods: ['Frango grelhado', 'Arroz branco'],
    fv: [[0, 0, 100, 160, 32, 0, 3, null, null], [1, 0, 100, 130, 2.5, 28, 0.3, null, null]],
    fu: ['g'],
    units: ['g', 'un'],
    measures: ['colher'],
    favs: [],
    goal: { k: 2400, p: 170, c: 250, g: 70 },
    day: { k: 900, p: 65, c: 95, g: 24, w: 1.0 },
  };
}

function bootStandaloneV4(opts = {}) {
  const mem = new Map();
  const storage = {
    getItem(k) { return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { mem.set(k, String(v)); },
    removeItem(k) { mem.delete(k); },
    get length() { return mem.size; },
    key(i) { return Array.from(mem.keys())[i] || null; },
  };
  if (opts.storageInit) {
    Object.entries(opts.storageInit).forEach(([k, v]) => storage.setItem(k, v));
  }

  class FakeText {
    constructor(doc, data) { this.ownerDocument = doc; this.nodeType = 3; this._data = String(data); this.parentNode = null; }
    get textContent() { return this._data; }
    set textContent(v) { this._data = String(v); }
  }
  class FakeClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set((this.el.attrs.class || '').split(/\s+/).filter(Boolean)); }
    _write(s) { this.el.attrs.class = Array.from(s).join(' '); }
    add(...ns) { const s = this._set(); ns.forEach((n) => s.add(n)); this._write(s); }
    remove(...ns) { const s = this._set(); ns.forEach((n) => s.delete(n)); this._write(s); }
    toggle(n, force) { const s = this._set(); const on = force !== undefined ? !!force : !s.has(n); if (on) s.add(n); else s.delete(n); this._write(s); return on; }
    contains(n) { return this._set().has(n); }
  }
  class FakeElement {
    constructor(doc, tag, ns) {
      this.ownerDocument = doc;
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.namespaceURI = ns || null;
      this.attrs = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.style = {
        _props: {},
        setProperty(k, v) { this._props[k] = String(v); },
        getPropertyValue(k) { return this._props[k] || ''; },
      };
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.value = '';
      this.scrollTop = 0;
      this.classList = new FakeClassList(this);
    }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get firstChild() { return this.children[0] || null; }
    get childNodes() { return this.children; }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'disabled') this.disabled = true;
      if (k === 'hidden') this.hidden = true;
      if (k === 'open') this.open = true;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'disabled') this.disabled = false;
      if (k === 'hidden') this.hidden = false;
      if (k === 'open') this.open = false;
    }
    set innerHTML(html) {
      this.children = [];
      if (html && /<svg\b/i.test(String(html))) {
        const svg = this.ownerDocument.createElement('svg');
        const cls = /class="([^"]+)"/.exec(String(html));
        if (cls) svg.setAttribute('class', cls[1]);
        svg.setAttribute('aria-hidden', 'true');
        this.appendChild(svg);
      }
    }
    get innerHTML() { return ''; }
    get textContent() { return this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children = v === '' || v === null || v === undefined ? [] : [new FakeText(this.ownerDocument, v)]; }
    appendChild(c) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      if (!ref) return this.appendChild(c);
      if (c.parentNode) c.parentNode.removeChild(c);
      const i = this.children.indexOf(ref);
      c.parentNode = this;
      if (i < 0) this.children.push(c);
      else this.children.splice(i, 0, c);
      return c;
    }
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; }
      return c;
    }
    replaceChildren(...nodes) {
      this.children.forEach((c) => { c.parentNode = null; });
      this.children = [];
      nodes.forEach((n) => this.appendChild(typeof n === 'string' ? new FakeText(this.ownerDocument, n) : n));
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(ev) {
      ev.target = ev.target || this;
      ev.currentTarget = this;
      ev.preventDefault = ev.preventDefault || (() => { ev.defaultPrevented = true; });
      ev.stopPropagation = ev.stopPropagation || (() => { ev._stopped = true; });
      let cur = this;
      while (cur) {
        const list = (cur.listeners.get(ev.type) || []).slice();
        list.forEach((fn) => fn.call(cur, ev));
        if (ev._stopped) break;
        cur = cur.parentNode;
      }
      return !ev.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click' });
    }
    focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
    blur() { if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
    contains(other) {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    }
    getBoundingClientRect() { return { top: 0, bottom: 54, left: 0, right: 390, width: 390, height: 54 }; }
    matches(sel) {
      return sel.split(',').some((raw) => {
        const s = raw.trim();
        if (!s) return false;
        const parts = s.split(/\s+/);
        const simple = parts[parts.length - 1];
        const tag = /^([a-z0-9_-]+)/i.exec(simple);
        if (tag && this.tagName !== tag[1].toUpperCase()) return false;
        const id = /#([a-z0-9_-]+)/i.exec(simple);
        if (id && this.id !== id[1]) return false;
        const classes = [...simple.matchAll(/\.([a-z0-9_-]+)/gi)].map((m) => m[1]);
        if (classes.some((c) => !this.classList.contains(c))) return false;
        const attrs = [...simple.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
        for (const [, k, v] of attrs) {
          if (v === undefined) { if (!this.hasAttribute(k)) return false; }
          else if (this.getAttribute(k) !== v) return false;
        }
        return true;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        node.children.forEach((c) => {
          if (c.nodeType !== 1) return;
          if (c.matches(sel)) out.push(c);
          walk(c);
        });
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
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
    Object.keys(attrs || {}).forEach((k) => e.setAttribute(k, attrs[k]));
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
  el('div', { class: 'rest-bar', id: 'rest-bar' }).hidden = true;
  el('div', { id: 'dates' });
  el('main', { id: 'view' });
  el('section', { id: 'voice-panel' }).hidden = true;
  el('section', { id: 'review' }).hidden = true;
  const dock = el('div', { class: 'dock', id: 'dock' });
  dock.hidden = true;
  const dockRow = el('div', { class: 'dock-row', id: 'dock-row' }, dock);
  el('button', { id: 'dock-secondary', class: 'dock-secondary' }, dockRow).hidden = true;
  el('button', { id: 'dock-primary', class: 'dock-primary' }, dockRow);
  el('button', { id: 'dock-mic', class: 'dock-mic' }, dockRow).hidden = true;
  const nav = el('nav', { class: 'tabs', id: 'tab-bar', role: 'tablist' }, dock);
  el('button', { class: 'tab', id: 'tab-workout', 'data-view': 'workout', 'aria-selected': 'true' }, nav).textContent = 'Treino';
  el('button', { class: 'tab', id: 'tab-food', 'data-view': 'food', 'aria-selected': 'false' }, nav).textContent = 'Refeição';
  el('div', { id: 'sheet-backdrop' }).hidden = true;
  el('div', { id: 'sheet' }).hidden = true;

  const catalog = opts.catalog || makeCatalog();
  const features = opts.features || { plan: true, progress: true, customFoods: true, leagues: true, planTemplates: true };
  const fetchImpl = async (url, init) => {
    if (opts.offline && url.indexOf('/api/catalog') >= 0) {
      throw new Error('offline');
    }
    if (url.indexOf('/api/capabilities') >= 0) {
      return jsonRes(200, { authMode: 'multi', backend: 'sqlite', features });
    }
    if (url.indexOf('/api/catalog') >= 0) {
      return jsonRes(200, { account: 'luan', catalog });
    }
    if (url.indexOf('/api/profile') >= 0) {
      return jsonRes(200, opts.profile || { name: 'Luan', onboarding: { needsOnboarding: false } });
    }
    if (url.indexOf('/api/plan') >= 0) {
      return jsonRes(200, { sessions: [] });
    }
    if (url.indexOf('/api/custom-foods') >= 0) {
      return jsonRes(200, { foods: [], favorites: [] });
    }
    if (url.indexOf('/api/progress') >= 0) {
      return jsonRes(200, { summary: { workoutsLast7: 3, streakWeeks: 4 }, weeklyWorkouts: [2, 3, 4, 3], prs: [] });
    }
    if (url.indexOf('/api/leagues') >= 0) {
      return jsonRes(200, { leagues: [] });
    }
    if (url.indexOf('/api/logout') >= 0 && init && init.method === 'POST') {
      return jsonRes(200, { ok: true });
    }
    return jsonRes(200, { ok: true });
  };

  let nextTimer = 1;
  const ctx = {
    document: doc,
    Element: FakeElement,
    URLSearchParams,
    AbortController,
    location: { hash: '', search: '' },
    localStorage: storage,
    sessionStorage: storage,
    navigator: { onLine: opts.offline ? false : true },
    fetch: fetchImpl,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout(fn) { return nextTimer++; },
    clearTimeout() {},
    scrollTo() {},
    confirm: () => true,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    innerHeight: 844,
    innerWidth: 390,
  };
  ctx.window = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(CORE_SRC, ctx, { filename: 'core.js' });
  vm.runInContext(AVATAR_SRC, ctx, { filename: 'avatar.js' });
  vm.runInContext(BODY_SRC, ctx, { filename: 'body.js' });
  vm.runInContext(STROLL_SRC, ctx, { filename: 'stroll.js' });
  vm.runInContext(PHASE5_SRC, ctx, { filename: 'phase5-ui.js' });
  vm.runInContext(PHASE6_SRC, ctx, { filename: 'phase6-ui.js' });
  vm.runInContext(APP_SRC, ctx, { filename: 'app.js' });

  const flush = () => new Promise((r) => setTimeout(r, 25));
  return { doc, ctx, storage, flush };
}

test('V4 HTML & CSS: tab bar sits inside #dock, .date-chip centers vertically, and Shaping/font-display contracts hold', () => {
  // #tab-bar is inside #dock after #dock-row
  const dockBlock = /<div class="dock" id="dock"[\s\S]*?<\/div>\s*<div class="sheet-backdrop"/.exec(INDEX_HTML);
  assert.ok(dockBlock, 'expected #dock block in index.html');
  assert.match(dockBlock[0], /id="dock-row"/);
  assert.match(dockBlock[0], /<nav class="tabs" id="tab-bar"/);
  assert.ok(dockBlock[0].indexOf('id="dock-row"') < dockBlock[0].indexOf('id="tab-bar"'));

  // .date-chip uses align-items: center (fixes top-aligned text bug)
  const dateChipRule = /(?:^|\n)\.date-chip\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(dateChipRule);
  assert.match(dateChipRule[1], /align-items:\s*center/);

  // .bubble is editorial transparent without box-shadow
  const bubbleRule = /(?:^|\n)\.bubble\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(bubbleRule);
  assert.match(bubbleRule[1], /background:\s*transparent/);
  assert.match(bubbleRule[1], /box-shadow:\s*none/);

  // .view-title and .bubble-name use var(--font-display)
  assert.match(CSS, /\.bubble-name\s*\{[^}]*font-family:\s*var\(--font-display\)/);
  assert.match(CSS, /\.view-title\s*\{[^}]*font-family:\s*var\(--font-display\)/);

  // B4: --coach-h is 60px and .rest-bar / .rest-alert sticky top uses it
  assert.match(CSS, /--coach-h:\s*60px;/);
  assert.match(CSS, /\.rest-bar\s*\{[^}]*top:\s*calc\(var\(--safe-top\) \+ var\(--coach-h\)\);/);
  assert.match(CSS, /\.rest-alert\s*\{[^}]*top:\s*calc\(var\(--safe-top\) \+ var\(--coach-h\)\);/);
});

test('V4 Header & Account Avatar: compact #coach hosts circular avatar popover with live status outside hidden popover, Escape and focusout close', async () => {
  const { doc, flush } = bootStandaloneV4();
  await flush();

  const coach = doc.getElementById('coach');
  const controls = coach.querySelector('.standalone-controls');
  assert.ok(controls, '.standalone-controls must live inside #coach');
  assert.ok(doc.getElementById('shape'), '#shape preserved');
  assert.ok(doc.getElementById('say'), '#say preserved');

  const avatarBtn = doc.getElementById('btn-account-menu');
  const menu = doc.getElementById('account-menu');
  assert.ok(avatarBtn, 'expected #btn-account-menu avatar button');
  assert.ok(menu, 'expected #account-menu popover');
  assert.equal(avatarBtn.getAttribute('aria-haspopup'), null, 'B2: simple popover avoids aria-haspopup=menu');
  assert.equal(menu.getAttribute('role'), null, 'B2: simple popover avoids role=menu');
  assert.equal(avatarBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(menu.hidden, true, 'account menu starts closed');
  assert.equal(avatarBtn.querySelector('.account-avatar-circle').textContent, 'L');

  // B2: role="status" lives outside the hidden popover so connection changes are announced
  const liveStatus = controls.querySelector('.standalone-connection-live');
  assert.ok(liveStatus, 'expected live status node outside #account-menu');
  assert.equal(liveStatus.getAttribute('role'), 'status');
  assert.equal(menu.contains(liveStatus), false, 'role=status must not be inside hidden popover');
  assert.equal(menu.querySelector('.standalone-connection').getAttribute('role'), null);

  // #btn-profile, #btn-logout and .standalone-connection remain in DOM for compatibility (without role=menuitem)
  assert.ok(controls.querySelector('#btn-profile'));
  assert.equal(controls.querySelector('#btn-profile').getAttribute('role'), null);
  assert.ok(controls.querySelector('#btn-logout'));
  assert.equal(controls.querySelector('#btn-logout').getAttribute('role'), null);
  assert.ok(controls.querySelector('.standalone-connection'));

  // Open menu on click
  avatarBtn.click();
  assert.equal(avatarBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(menu.hidden, false);

  // Close menu with Escape and restore focus to avatar button
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(avatarBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, avatarBtn);

  // Open again and close on outside click
  avatarBtn.click();
  assert.equal(menu.hidden, false);
  doc.getElementById('view').click();
  assert.equal(menu.hidden, true);

  // Safari can blur the previous button with no target before delivering a tap.
  avatarBtn.click();
  controls.dispatchEvent({ type: 'focusout', relatedTarget: null });
  assert.equal(menu.hidden, false);
  doc.dispatchEvent({ type: 'focusin', target: doc.getElementById('view') });
  assert.equal(menu.hidden, true);

  // B2: Open again and close on focusout leaving .standalone-controls
  avatarBtn.click();
  assert.equal(menu.hidden, false);
  controls.dispatchEvent({ type: 'focusout', relatedTarget: doc.getElementById('view') });
  assert.equal(menu.hidden, true);
  assert.equal(avatarBtn.getAttribute('aria-expanded'), 'false');
});

test('V4 Bottom Tab Bar: 4 real tabs in standalone (Treino, Refeição, Progresso, Ligas) and only 2 in Telegram', async () => {
  const { doc, flush } = bootStandaloneV4();
  await flush();

  const dock = doc.getElementById('dock');
  const tabBar = doc.getElementById('tab-bar');
  assert.equal(dock.hidden, false);
  assert.equal(tabBar.parentNode, dock);
  assert.equal(tabBar.getAttribute('data-cols'), '4');

  const tabWorkout = doc.getElementById('tab-workout');
  const tabFood = doc.getElementById('tab-food');
  const tabProgress = doc.getElementById('btn-progress');
  const tabLeagues = doc.getElementById('btn-leagues');
  assert.ok(tabWorkout && tabFood && tabProgress && tabLeagues, 'expected all 4 tabs in standalone');
  assert.equal(tabProgress.parentNode, tabBar);
  assert.equal(tabLeagues.parentNode, tabBar);
  assert.equal(tabWorkout.getAttribute('aria-selected'), 'true');

  // B3: Progresso and Ligas tabs use aria-selected only (no aria-pressed on role=tab)
  assert.equal(tabProgress.getAttribute('role'), 'tab');
  assert.equal(tabProgress.getAttribute('aria-pressed'), null);
  assert.equal(tabLeagues.getAttribute('role'), 'tab');
  assert.equal(tabLeagues.getAttribute('aria-pressed'), null);

  // Switch to Progresso -> tab bar stays visible with Progresso active and dock-row/dockPrimary hidden
  tabProgress.click();
  await flush();
  assert.equal(tabBar.hidden, false, 'tab bar remains visible on Progresso screen');
  assert.equal(dock.hidden, false, 'dock remains visible on Progresso screen');
  assert.equal(doc.getElementById('dock-row').hidden, true, 'action dock-row hides on Progresso screen');
  assert.equal(doc.getElementById('dock-primary').hidden, true, 'dockPrimary hides on Progresso screen');
  assert.equal(tabProgress.getAttribute('aria-selected'), 'true');
  assert.equal(tabWorkout.getAttribute('aria-selected'), 'false');

  // Switch to Ligas -> Ligas active
  tabLeagues.click();
  await flush();
  assert.equal(tabBar.hidden, false);
  assert.equal(tabLeagues.getAttribute('aria-selected'), 'true');
  assert.equal(tabProgress.getAttribute('aria-selected'), 'false');

  // Tap Treino from Ligas -> returns directly to workout form
  tabWorkout.click();
  await flush();
  assert.equal(tabWorkout.getAttribute('aria-selected'), 'true');
  assert.equal(tabLeagues.getAttribute('aria-selected'), 'false');
  assert.equal(doc.getElementById('dock-row').hidden, false);

  // Telegram mode: only 2 tabs (#tab-workout, #tab-food), no Progresso/Ligas, tg.MainButton intact
  const tgApp = await bootTelegram({ catalog: SAMPLE });
  assert.equal(tgApp.doc.getElementById('btn-progress'), null);
  assert.equal(tgApp.doc.getElementById('btn-leagues'), null);
  assert.equal(tgApp.doc.querySelector('.tabs').getAttribute('data-cols'), '2');
  assert.equal(tgApp.tg.MainButton.params.is_visible, true);
});

test('V4 Workout First Fold: bodyPanel collapsed by default & session picker collapsed until Push A tapped', async () => {
  const { doc, flush } = bootStandaloneV4();
  await flush();

  // Músculos nos últimos 7 dias starts collapsed
  const bodyPanel = doc.getElementById('view').querySelector('.body-panel');
  assert.ok(bodyPanel, 'expected .body-panel');
  assert.equal(bodyPanel.open, false, 'bodyPanel must start collapsed by default');
  assert.ok(bodyPanel.querySelector('.body-summary-meta').textContent.includes('grupo'));

  // Expanding bodyPanel works
  bodyPanel.open = true;
  bodyPanel.dispatchEvent({ type: 'toggle' });
  assert.equal(bodyPanel.open, true);

  // Session picker button ("Push A") starts collapsed; .chip-row is hidden in DOM
  const pickerBtn = doc.getElementById('btn-session-picker');
  const chips = doc.getElementById('session-chips');
  assert.ok(pickerBtn, 'expected #btn-session-picker');
  assert.ok(chips, 'expected #session-chips');
  assert.equal(pickerBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(chips.hidden, true, 'session chips start collapsed when active session is set');

  // Tapping Push A expands session chips and restores focus to #btn-session-picker (B1)
  pickerBtn.click();
  assert.equal(doc.getElementById('btn-session-picker').getAttribute('aria-expanded'), 'true');
  assert.equal(doc.getElementById('session-chips').hidden, false);
  assert.equal(doc.activeElement, doc.getElementById('btn-session-picker'));

  // Escape closes session chips and restores focus to #btn-session-picker (B1)
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(doc.getElementById('btn-session-picker').getAttribute('aria-expanded'), 'false');
  assert.equal(doc.getElementById('session-chips').hidden, true);
  assert.equal(doc.activeElement, doc.getElementById('btn-session-picker'));

  // Re-open and choose Pull A -> switches session, collapses picker, and restores focus to #btn-session-picker (B1)
  doc.getElementById('btn-session-picker').click();
  const pullChip = doc.getElementById('session-chips').querySelectorAll('.chip').find((c) => c.textContent.includes('Pull A'));
  assert.ok(pullChip);
  pullChip.click();
  assert.equal(doc.getElementById('btn-session-picker').getAttribute('aria-expanded'), 'false');
  assert.equal(doc.getElementById('session-chips').hidden, true);
  assert.match(doc.getElementById('btn-session-picker').textContent, /Pull A/);
  assert.equal(doc.activeElement, doc.getElementById('btn-session-picker'));
});

test('V4 R1 [A1]: #dock stays hidden in profile, plan_editor, custom_foods and onboarding, and returns on form', async () => {
  const { doc, flush } = bootStandaloneV4();
  await flush();

  const dock = doc.getElementById('dock');
  assert.equal(dock.hidden, false, 'dock visible on workout form');

  // 1. Profile
  doc.getElementById('btn-profile').click();
  await flush();
  assert.equal(dock.hidden, true, '#dock must stay hidden in profile');
  assert.equal(doc.getElementById('dock-primary').hidden, true);
  // Return to form
  doc.getElementById('btn-profile').click();
  await flush();
  assert.equal(dock.hidden, false, '#dock returns when back to form');

  // 2. Plan editor ("Editar ficha")
  doc.getElementById('btn-edit-plan').click();
  await flush();
  assert.equal(dock.hidden, true, '#dock must stay hidden in plan_editor');
  assert.equal(doc.getElementById('dock-primary').hidden, true);
  // Return via back button in plan editor
  const backPlan = doc.getElementById('view').querySelector('.p5-back-btn');
  assert.ok(backPlan, 'expected back button in plan_editor');
  backPlan.click();
  await flush();
  assert.equal(dock.hidden, false, '#dock returns from plan_editor');

  // 3. Custom foods ("Meus alimentos")
  doc.getElementById('tab-food').click();
  await flush();
  doc.getElementById('btn-custom-foods').click();
  await flush();
  assert.equal(dock.hidden, true, '#dock must stay hidden in custom_foods');
  assert.equal(doc.getElementById('dock-primary').hidden, true);
  const backFoods = doc.getElementById('view').querySelector('.p5-back-btn');
  assert.ok(backFoods, 'expected back button in custom_foods');
  backFoods.click();
  await flush();
  assert.equal(dock.hidden, false, '#dock returns from custom_foods');

  // 4. Onboarding (auto-opened when profile.onboarding.needsOnboarding is true)
  const onboardEnv = bootStandaloneV4({
    profile: { name: 'Luan', onboarding: { needsOnboarding: true } },
  });
  await onboardEnv.flush();
  assert.equal(onboardEnv.doc.getElementById('dock').hidden, true, '#dock must stay hidden in onboarding');
  assert.equal(onboardEnv.doc.getElementById('dock-primary').hidden, true);
});

test('V4 R2: Escape after opening session picker and switching to Food does not overwrite Food view', async () => {
  const { doc, flush } = bootStandaloneV4();
  await flush();

  // Open session picker on Workout tab
  doc.getElementById('btn-session-picker').click();
  assert.equal(doc.getElementById('btn-session-picker').getAttribute('aria-expanded'), 'true');
  assert.equal(doc.getElementById('session-chips').hidden, false);

  // Switch to Food tab
  doc.getElementById('tab-food').click();
  await flush();
  assert.ok(doc.getElementById('daily-balance'), 'Food view rendered');

  // Press Escape -> must NOT call renderWorkout() or overwrite Food view
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.ok(doc.getElementById('daily-balance'), 'Food view remains intact after Escape');
  assert.equal(doc.getElementById('btn-session-picker'), null, 'Workout picker must not replace Food view');

  // Returning to Workout shows session picker closed
  doc.getElementById('tab-workout').click();
  await flush();
  assert.equal(doc.getElementById('btn-session-picker').getAttribute('aria-expanded'), 'false');
  assert.equal(doc.getElementById('session-chips').hidden, true);
});

test('V4 Offline badge: shows compact offline pill in header when running on cached snapshot offline', async () => {
  const cached = JSON.stringify({ account: 'luan', catalog: makeCatalog() });
  const { doc, flush } = bootStandaloneV4({
    offline: true,
    storageInit: { 'shape-standalone:session:v1': cached },
  });
  await flush();

  const pill = doc.getElementById('coach').querySelector('.standalone-offline-pill');
  assert.ok(pill, 'expected visible .standalone-offline-pill in header when offline');
  assert.equal(pill.textContent, 'Offline');
  assert.match(doc.querySelector('.standalone-connection').textContent, /offline/i);
});

test('V4.1 Polish: slim #dates microcopy, press feedback, iOS translucency, meal chip-row and contextual Shaping copy in progress/leagues', async () => {
  // 1. CSS contracts
  assert.match(CSS, /\.dates\s*\{[^}]*display:\s*inline-flex;[^}]*background:\s*transparent;/);
  assert.match(CSS, /\.dock-row > button:active/);
  assert.match(CSS, /\.water-chip:active/);
  assert.match(CSS, /\.water-send:active/);
  assert.match(CSS, /\.account-menu-item:active/);
  assert.match(CSS, /@supports\s*\(backdrop-filter:\s*blur\(16px\)\)\s*\{[\s\S]*?\.coach,\s*\.dock/);
  assert.match(CSS, /@media\s*\(min-resolution:\s*2dppx\)\s*\{[\s\S]*?border-bottom:\s*0\.5px solid var\(--line-strong\)/);
  assert.match(CSS, /\.water-chip\s*\{[^}]*border-radius:\s*999px;/);
  assert.match(CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.dock-row > button:active[\s\S]*?transform:\s*none;/);

  // 2. Runtime: #dates microcopy (Hoje · DD/MM, Ontem · DD/MM, full weekday in aria-label)
  const { doc, flush } = bootStandaloneV4();
  await flush();

  const dateChips = doc.getElementById('dates').querySelectorAll('.date-chip');
  assert.equal(dateChips.length, 2);
  assert.match(dateChips[0].textContent, /^Hoje · \d{2}\/\d{2}$/);
  assert.match(dateChips[1].textContent, /^Ontem · \d{2}\/\d{2}$/);
  assert.match(dateChips[0].getAttribute('aria-label') || '', /^Hoje, \S+ \d{2}\/\d{2}$/);
  assert.match(dateChips[1].getAttribute('aria-label') || '', /^Ontem, \S+ \d{2}\/\d{2}$/);

  // 3. Food tab uses horizontal .chip-row for meal chips
  doc.getElementById('tab-food').click();
  await flush();
  const mealGroup = doc.getElementById('view').querySelector('[role="radiogroup"][aria-label="Refeição"]');
  assert.ok(mealGroup && mealGroup.classList.contains('chip-row'), 'meal chips must use single-line .chip-row');

  // 4. Progress & Leagues: #dates hidden, contextual Shaping copy, redundant Voltar hidden with bottom tab bar
  doc.getElementById('btn-progress').click();
  await flush();
  assert.equal(doc.getElementById('dates').hidden, true);
  assert.match(doc.getElementById('say').textContent, /constância|histórico/i);
  assert.equal(doc.getElementById('view').querySelector('.p5-back-btn'), null, 'Voltar hidden on Progress when bottom tab bar is visible');

  doc.getElementById('btn-leagues').click();
  await flush();
  assert.equal(doc.getElementById('dates').hidden, true);
  assert.match(doc.getElementById('say').textContent, /ligas/i);
  assert.equal(doc.getElementById('view').querySelector('.p6-back-btn'), null, 'Voltar hidden on Leagues hub when bottom tab bar is visible');
});

test('V4.1 R2: .dates has no negative margin, .p5-head-actions aligns right, meal .chip-row centers active chip via scrollLeft, and --coach-h discounts safeTopPx', async () => {
  assert.match(CSS, /\.dates\s*\{[^}]*margin:\s*6px 0 2px;/, '.dates must use positive margin 6px 0 2px with no overlap');
  assert.match(CSS, /\.p5-head-actions\s*\{[^}]*justify-content:\s*flex-end;[^}]*flex:\s*0 0 auto;[^}]*margin-left:\s*auto;/);

  // 1. Meal .chip-row centers selected chip via scrollLeft when re-rendered
  const cat = makeCatalog();
  cat.meals = ['Café da manhã', 'Almoço', 'Lanche', 'Pré-treino', 'Jantar', 'Outro'];
  const { doc, ctx, flush } = bootStandaloneV4({ catalog: cat });
  await flush();

  let rafCb = null;
  ctx.requestAnimationFrame = (fn) => { rafCb = fn; return 1; };
  doc.getElementById('tab-food').click();
  await flush();
  const chips0 = doc.getElementById('view').querySelectorAll('[role="radiogroup"][aria-label="Refeição"] .chip');
  chips0[chips0.length - 1].click(); // Select "Outro"
  await flush();
  const row = doc.getElementById('view').querySelector('[role="radiogroup"][aria-label="Refeição"]');
  const active = row.querySelector('[aria-checked="true"]');
  row.scrollWidth = 620;
  row.clientWidth = 358;
  active.offsetLeft = 510;
  active.offsetWidth = 80;
  assert.ok(typeof rafCb === 'function', 'renderFood schedules rAF alignment for active meal chip');
  rafCb();
  assert.equal(row.scrollLeft, 262, 'active meal chip "Outro" must be scrolled into view via scrollLeft');

  // 2. --coach-h subtracts safeTopPx (paddingTop - 6) so --safe-top is never double-counted
  const setProps = new Map();
  let removedCoachH = false;
  doc.documentElement.style = {
    setProperty(k, v) { setProps.set(k, v); },
    removeProperty(k) { if (k === '--coach-h') { setProps.delete(k); removedCoachH = true; } },
  };
  const coach = doc.getElementById('coach');
  doc.getElementById('preview-banner').hidden = true;
  ctx.getComputedStyle = () => ({ paddingTop: '53px', getPropertyValue: () => '' }); // safe-top=47 + 6
  // Single-line coach with safe-top=47 -> offsetHeight=107 -> h=107-47=60 -> removes override (uses :root 60px)
  coach.offsetHeight = 107;
  doc.getElementById('btn-progress').click();
  await flush();
  assert.equal(removedCoachH, true, '107px coach with 47px safe-top must discount safeTopPx to 60px without doubling');
  assert.equal(setProps.has('--coach-h'), false);

  // Two-line coach with safe-top=47 -> offsetHeight=121 -> h=121-47=74px
  coach.offsetHeight = 121;
  doc.getElementById('btn-leagues').click();
  await flush();
  assert.equal(setProps.get('--coach-h'), '74px', '121px coach with 47px safe-top must set --coach-h to 74px');
});
