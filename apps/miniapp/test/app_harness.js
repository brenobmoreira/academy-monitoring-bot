'use strict';
/**
 * Boots src/app.js in a vm with a tiny fake DOM, fake timers and a fake Telegram.WebApp, so tests
 * can drive the page (MainButton, tabs) without a browser. Only what app.js touches is modelled.
 */
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const C = require('../src/core.js');

const SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dev', 'sample-catalog.json'), 'utf8'));
const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');

class FakeNode {
  constructor(doc) { this.ownerDocument = doc; this.childNodes = []; this.parentNode = null; }
  get firstChild() { return this.childNodes[0] || null; }
  get children() { return this.childNodes.filter((n) => n instanceof FakeElement); }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const kids = this.parentNode.children;
    return kids[kids.indexOf(this) + 1] || null;
  }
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
    if (i < 0) throw new Error('not a child');
    if (next.parentNode) next.parentNode.removeChild(next);
    this.childNodes[i] = next;
    next.parentNode = this;
    old.parentNode = null;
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
  if (part.endsWith(':last-child')) {
    if (!el.parentNode || el.parentNode.children.at(-1) !== el) return false;
    part = part.slice(0, -11);
  }
  const attrs = [];
  part = part.replace(/\[([a-z0-9_-]+)="([^"]*)"\]/gi, (_, k, v) => { attrs.push([k, v]); return ''; });
  if (attrs.some(([k, v]) => el.getAttribute(k) !== v)) return false;
  const m = /^([a-z0-9-]*)((?:\.[\w-]+)*)(?:#([\w-]+))?$/i.exec(part);
  if (!m) throw new Error(`fake DOM: unsupported selector ${part}`);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  const classes = (el.getAttribute('class') || '').split(/\s+/);
  if (m[2] && !m[2].split('.').filter(Boolean).every((c) => classes.includes(c))) return false;
  if (m[3] && el.getAttribute('id') !== m[3]) return false;
  return true;
}

function matches(el, selector) {
  if (selector.includes(',')) {
    return selector.split(',').some((s) => matches(el, s.trim()));
  }
  if (selector.includes(' > ')) {
    const [parent, child] = selector.split(' > ');
    return matchesSimple(el, child) && el.parentNode instanceof FakeElement && matches(el.parentNode, parent);
  }
  const parts = selector.trim().split(/\s+/);
  if (!matchesSimple(el, parts[parts.length - 1])) return false;
  let i = parts.length - 2;
  for (let p = el.parentNode; p && i >= 0; p = p.parentNode) {
    if (p instanceof FakeElement && matchesSimple(p, parts[i])) i--;
  }
  return i < 0;
}

function parseMarkup(parent, html) {
  parent.textContent = '';
  if (!html) return;
  const stack = [parent];
  const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(String(html))) !== null) {
    const full = m[0];
    if (full.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = new FakeElement(parent.ownerDocument, m[1]);
    const attrRe = /([a-zA-Z0-9_:-]+)(?:="([^"]*)")?/g;
    let am;
    while ((am = attrRe.exec(m[2] || '')) !== null) {
      el.setAttribute(am[1], am[2] !== undefined ? am[2] : '');
    }
    stack[stack.length - 1].appendChild(el);
    if (m[3] !== '/') stack.push(el);
  }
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
    this.offsetWidth = 40;
    this._animations = [];
    this._rect = null;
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
  set innerHTML(v) { parseMarkup(this, v); }
  addEventListener(type, fn, opts) {
    const list = (this.listeners[type] = this.listeners[type] || []);
    // Capture listeners on a node run before its bubble listeners (enough for document-level ones).
    const captures = (this.captures = this.captures || {});
    const set = (captures[type] = captures[type] || new Set());
    if (opts === true || (opts && opts.capture)) {
      list.splice(list.filter((f) => set.has(f)).length, 0, fn);
      set.add(fn);
    } else list.push(fn);
  }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatchEvent(ev) {
    ev.currentTarget = this;
    if (ev.type === 'click' && typeof this.onclick === 'function') this.onclick.call(this, ev);
    if (!ev.stopImmediatePropagation) ev.stopImmediatePropagation = () => { ev._stopped = true; ev.bubbles = false; };
    for (const fn of (this.listeners[ev.type] || []).slice()) {
      if (ev._stopped) break;
      fn.call(this, ev);
    }
    if (ev.bubbles && this.parentNode) this.parentNode.dispatchEvent(ev);
    return true;
  }
  click() { this.dispatchEvent({ type: 'click', bubbles: true, target: this, preventDefault() {}, stopPropagation() { this.bubbles = false; } }); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() {}
  scrollIntoView() {}
  getBoundingClientRect() { return this._rect || { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  animate(frames, options) {
    const anim = {
      frames,
      options: typeof options === 'number' ? { duration: options } : (options || {}),
      playState: 'running',
      onfinish: null,
      oncancel: null,
      finish() { this.playState = 'finished'; if (typeof this.onfinish === 'function') this.onfinish(); },
      cancel() { this.playState = 'idle'; if (typeof this.oncancel === 'function') this.oncancel(); },
    };
    this._animations.push(anim);
    return anim;
  }
  matches(selector) { return matches(this, selector); }
  closest(selector) {
    for (let el = this; el instanceof FakeElement; el = el.parentNode) if (matches(el, selector)) return el;
    return null;
  }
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
    this.defaultView = null;
    this.activeElement = null;
    this.documentElement = this.appendChild(new FakeElement(this, 'html'));
    this.head = this.documentElement.appendChild(new FakeElement(this, 'head'));
    this.body = this.documentElement.appendChild(new FakeElement(this, 'body'));
  }
  createElement(tag) { return new FakeElement(this, tag); }
  createElementNS(ns, tag) { return new FakeElement(this, tag); }
  createTextNode(text) { return new FakeText(this, String(text)); }
  createRange() { return { selectNodeContents() {} }; }
  getElementById(id) { return this.querySelectorAll(`#${id}`)[0] || null; }
}

function page(doc) {
  const el = (tag, attrs, parent) => {
    const e = doc.createElement(tag);
    Object.keys(attrs).forEach((k) => e.setAttribute(k, attrs[k]));
    (parent || doc.body).appendChild(e);
    return e;
  };
  el('p', { id: 'preview-banner' }).hidden = true;
  const coach = el('header', { class: 'coach' });
  el('button', { id: 'shape', class: 'shape', type: 'button', 'aria-label': 'Shaping: toque para uma dica', 'aria-describedby': 'say' }, coach);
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
}

const AVATAR = fs.readFileSync(path.join(__dirname, '..', 'src', 'avatar.js'), 'utf8');
const STROLL = fs.readFileSync(path.join(__dirname, '..', 'src', 'stroll.js'), 'utf8');

function fakeTimers() {
  let now = 0;
  let next = 1;
  const queue = new Map();
  return {
    now() { return now; },
    setTimeout(fn, ms) { const id = next++; queue.set(id, { at: now + (ms || 0), fn }); return id; },
    clearTimeout(id) { queue.delete(id); },
    /** Runs every timer due within `ms`, in time order (the 8 s catalog timeout stays pending). */
    run(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...queue.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        queue.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}

function fakeTelegram() {
  const main = {
    params: {},
    handler: null,
    onClick(fn) { this.handler = fn; },
    setParams(p) { Object.assign(this.params, p); },
    setText(t) { this.params.text = t; },
    show() { this.params.is_visible = true; },
    hide() { this.params.is_visible = false; },
    enable() { this.params.is_active = true; },
    disable() { this.params.is_active = false; },
    showProgress() { this.progress = true; },
    hideProgress() { this.progress = false; },
  };
  return {
    platform: 'android',
    initData: '',
    colorScheme: 'light',
    sent: [],
    failSend: false,
    ready() {},
    expand() {},
    onEvent() {},
    isVersionAtLeast: () => true,
    setHeaderColor() {},
    setBackgroundColor() {},
    showConfirm(text, cb) { cb(true); },
    HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
    BackButton: { onClick(fn) { this.handler = fn; }, show() {}, hide() {} },
    MainButton: main,
    sendData(data) {
      if (this.failSend) throw new Error('WebAppDataInvalid');
      this.sent.push(data);
    },
  };
}

function storageWith(entries) {
  const m = new Map(Object.entries(entries || {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    map: m,
  };
}

function blob(catalog) {
  return zlib.deflateRawSync(Buffer.from(JSON.stringify(catalog), 'utf8'), { level: 9 }).toString('base64url');
}

/**
 * Starts the page inside "Telegram". opts: {view: 'workout'|'food', storage, catalog, globals, loadAvatar,
 * loadStroll, scripts: src/*.js files loaded before app.js, standalone: the installed PWA (no Telegram)}
 * (`globals`: extra page globals, or a function of the page context returning them).
 * Resolves once the catalog is decoded and the form rendered.
 */
async function boot(opts = {}) {
  const doc = new FakeDocument();
  page(doc);
  if (opts.standalone) {
    const meta = doc.createElement('meta');
    meta.setAttribute('name', 'shape-mode');
    meta.setAttribute('content', 'standalone');
    doc.head.appendChild(meta);
  }
  const timers = fakeTimers();
  const tg = opts.telegram === null ? null : (opts.telegram || fakeTelegram());
  const storage = opts.storage || storageWith();
  const catalog = opts.catalog || SAMPLE;
  const ctx = {
    document: doc,
    Element: FakeElement,
    location: {
      hash: opts.hash !== undefined ? opts.hash : (tg ? `#v=${opts.view || 'workout'}&c=${blob(catalog)}` : ''),
      search: '',
    },
    localStorage: storage,
    navigator: opts.navigator || {},
    fetch: opts.fetch,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    scrollTo() {},
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    confirm: () => true,
    console,
    ShapeCore: C,
    Telegram: tg ? { WebApp: tg } : undefined,
    __shapeNow: () => timers.now(),
  };
  doc.defaultView = ctx;
  Object.assign(ctx, typeof opts.globals === 'function' ? opts.globals(ctx) : opts.globals || {});
  ctx.window = ctx;
  vm.createContext(ctx);
  if (opts.loadAvatar) vm.runInContext(AVATAR, ctx, { filename: 'avatar.js' });
  if (opts.loadStroll) vm.runInContext(STROLL, ctx, { filename: 'stroll.js' });
  // Shared UI primitives that index.html always loads first.
  for (const file of ['slide-confirm.js', 'seg-pill.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'), ctx, { filename: file });
  }
  for (const file of opts.scripts || []) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'), ctx, { filename: file });
  }
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  // DecompressionStream completes off-thread. Count elapsed time rather than event-loop turns:
  // 500 immediates could elapse before zlib got CPU when the sheet suite ran concurrently.
  const deadline = Date.now() + 5000;
  const started = () => {
    if (opts.expectFatal) return !!doc.querySelector('#view .empty-plan');
    // An account without a plan starts with its own CTA and no review button.
    if (opts.standalone && doc.getElementById('dock-primary').hidden &&
        doc.querySelector('.first-plan') && doc.getElementById('btn-build-plan')) return true;
    return tg ? !!tg.MainButton.params.text : doc.getElementById('dock-primary').textContent !== '';
  };
  while (!started() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
  if (!started()) throw new Error(`the page did not start: ${doc.getElementById('say').textContent}`);
  return {
    doc,
    ctx,
    tg,
    timers,
    storage,
    review: doc.getElementById('review'),
    /** A Telegram MainButton tap (the client ignores taps while the button is inactive). */
    press() {
      if (tg) { if (tg.MainButton.params.is_active !== false) tg.MainButton.handler(); }
      else doc.getElementById('dock-primary').click();
    },
    tab(view) { doc.getElementById(`tab-${view}`).click(); },
    say() { return doc.getElementById('say').textContent; },
    focus(field) {
      const previous = doc.activeElement;
      doc.activeElement = field;
      if (previous) doc.dispatchEvent({ type: 'focusout', target: previous });
      if (field) doc.dispatchEvent({ type: 'focusin', target: field });
    },
    input(field, value) {
      field.value = value;
      field.dispatchEvent({ type: 'input', target: field, bubbles: true });
    },
  };
}

const today = (catalog) => C.todayIn((catalog || SAMPLE).tz, new Date());

/** A workout draft that is valid as is: the session marked done, no exercises. */
function doneWorkoutDraft(date, session) {
  const key = `shape-miniapp:v2:w:${encodeURIComponent(SAMPLE.client)}:${date}:${encodeURIComponent(session)}`;
  return { [key]: { v: 1, savedAt: 1, date, session, complete: true, cards: [] } };
}

/** A meal draft that is valid as is (a free description needs no catalog). */
function foodDraft(date, extra) {
  const item = { kind: 'description', description: 'pastel de feira', qty: '', unit: '', note: '' };
  return { [`shape-miniapp:v2:f:${encodeURIComponent(SAMPLE.client)}`]: Object.assign({ v: 1, savedAt: 1, date, meal: 'Almoço', items: [item] }, extra || {}) };
}

/**
 * Confirms a slide-to-confirm control the way a keyboard user does (End, then Enter at 100%).
 * `el`: the thumb (role="slider"), or any element containing one.
 */
function slide(el) {
  const thumb = el && el.getAttribute && el.getAttribute('role') === 'slider' ? el : el && el.querySelector('.slide-confirm-thumb');
  if (!thumb) throw new Error('slide: no slide-to-confirm thumb');
  thumb.dispatchEvent({ type: 'keydown', key: 'End', target: thumb, preventDefault() {} });
  thumb.dispatchEvent({ type: 'keydown', key: 'Enter', target: thumb, preventDefault() {} });
}

module.exports = { slide, boot, storageWith, doneWorkoutDraft, foodDraft, today, SAMPLE, C, FakeDocument, FakeElement, fakeTimers };
