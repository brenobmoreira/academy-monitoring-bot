'use strict';
/** Auth V4 Elite Entry Screen UI tests (2-tempo Welcome + Draggable Sheet + Shaping reactions). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { storageWith, SAMPLE, C } = require('./app_harness');

const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const AVATAR = fs.readFileSync(path.join(__dirname, '..', 'src', 'avatar.js'), 'utf8');

const MULTI_SIGNUP_CAPS = {
  authMode: 'multi',
  features: {
    signup: true,
    changePassword: true,
  },
};

const SINGLE_CAPS = {
  authMode: 'single',
  features: {
    signup: false,
    changePassword: false,
  },
};

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

async function flush(turns = 16) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function bootAuthV4(opts = {}) {
  const calls = [];
  const replacedUrls = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  let perfClock = 1000;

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

  function matchesSimple(el, sel) {
    let rest = sel.trim();
    const attrMatches = [];
    rest = rest.replace(/\[([^=\]]+)(?:="([^"]*)")?\]/g, (_, k, v) => {
      attrMatches.push([k, v]);
      return '';
    });
    const m = /^([a-z0-9-]*)((?:\.[\w-]+)*)(?:#([\w-]+))?$/i.exec(rest);
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const classes = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    if (m[2] && !m[2].split('.').filter(Boolean).every((c) => classes.includes(c))) return false;
    if (m[3] && el.getAttribute('id') !== m[3]) return false;
    for (const [k, v] of attrMatches) {
      if (!el.hasAttribute(k)) return false;
      if (v !== undefined && el.getAttribute(k) !== v) return false;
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
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = { transform: '', setProperty() {}, removeProperty() {} };
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.type = '';
      this.classList = {
        add: (...cs) => {
          const set = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean));
          cs.forEach((c) => set.add(c));
          this.setAttribute('class', [...set].join(' '));
        },
        remove: (...cs) => {
          const set = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean));
          cs.forEach((c) => set.delete(c));
          this.setAttribute('class', [...set].join(' '));
        },
        toggle: (c, f) => {
          const has = this.classList.contains(c);
          const next = f === undefined ? !has : !!f;
          if (next) this.classList.add(c); else this.classList.remove(c);
          return next;
        },
        contains: (c) => (this.getAttribute('class') || '').split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'value') this.value = String(v);
      if (k === 'type') this.type = String(v);
      if (k === 'hidden') this.hidden = true;
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    get id() { return this.getAttribute('id') || ''; }
    set id(v) { this.setAttribute('id', v); }
    get className() { return this.getAttribute('class') || ''; }
    set className(v) { this.setAttribute('class', v); }
    closest(sel) {
      for (let n = this; n && n instanceof FakeElement; n = n.parentNode) {
        if (matches(n, sel)) return n;
      }
      return null;
    }
    setPointerCapture() {}
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter((x) => x !== fn));
    }
    dispatchEvent(ev) {
      ev.target = ev.target || this;
      ev.currentTarget = this;
      if (typeof ev.preventDefault !== 'function') ev.preventDefault = () => { ev.defaultPrevented = true; };
      if (typeof ev.stopPropagation !== 'function') ev.stopPropagation = () => {};
      (this.listeners.get(ev.type) || []).slice().forEach((fn) => fn.call(this, ev));
      return !ev.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', bubbles: true });
    }
    focus(focusOpts) {
      this.ownerDocument.activeElement = this;
      this.lastFocusOpts = focusOpts;
      this.dispatchEvent({ type: 'focus' });
    }
    blur() {
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
      this.dispatchEvent({ type: 'blur' });
    }
    replaceChildren(...nodes) {
      this.childNodes.forEach((c) => { c.parentNode = null; });
      this.childNodes = [];
      nodes.forEach((n) => {
        if (n === null || n === undefined || n === false) return;
        this.appendChild(typeof n === 'string' ? new FakeText(this.ownerDocument, n) : n);
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (matches(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    get innerHTML() { return this.textContent; }
    set innerHTML(v) {
      this.textContent = '';
      if (typeof v === 'string' && v.includes('dt-gaze')) {
        const svg = new FakeElement(this.ownerDocument, 'svg');
        const gaze = new FakeElement(this.ownerDocument, 'g');
        gaze.setAttribute('class', 'dt-gaze');
        svg.appendChild(gaze);
        this.appendChild(svg);
      }
    }
  }

  const docListeners = new Map();
  const doc = {
    activeElement: null,
    hidden: false,
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) { return new FakeElement(doc, tag); },
    createTextNode(t) { return new FakeText(doc, t); },
    getElementById(id) { return doc.body.querySelector('#' + id); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (list) docListeners.set(type, list.filter((x) => x !== fn));
    },
    dispatchEvent(ev) {
      if (typeof ev.preventDefault !== 'function') ev.preventDefault = () => { ev.defaultPrevented = true; };
      (docListeners.get(ev.type) || []).slice().forEach((fn) => fn.call(doc, ev));
      return !ev.defaultPrevented;
    },
    listenerCount(type) { return (docListeners.get(type) || []).length; },
  };
  doc.documentElement = new FakeElement(doc, 'html');
  doc.head = new FakeElement(doc, 'head');
  doc.body = new FakeElement(doc, 'body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const mk = (tag, attrs, parent) => {
    const e = doc.createElement(tag);
    Object.keys(attrs).forEach((k) => e.setAttribute(k, attrs[k]));
    (parent || doc.body).appendChild(e);
    return e;
  };
  mk('meta', { name: 'shape-mode', content: 'standalone' }, doc.head);
  mk('p', { id: 'preview-banner' }).hidden = true;
  const coach = mk('header', { class: 'coach' });
  mk('button', { id: 'shape', class: 'shape', type: 'button', 'aria-label': 'Shaping: toque para uma dica', 'aria-describedby': 'say' }, coach);
  const bubble = mk('div', { class: 'bubble' }, coach);
  mk('span', { class: 'bubble-name' }, bubble).textContent = 'Shaping';
  mk('p', { class: 'bubble-text', id: 'say' }, bubble);
  const nav = mk('nav', { class: 'tabs' });
  mk('button', { class: 'tab', id: 'tab-workout', 'data-view': 'workout' }, nav);
  mk('button', { class: 'tab', id: 'tab-food', 'data-view': 'food' }, nav);
  mk('div', { id: 'dates' });
  mk('main', { id: 'view' });
  mk('section', { id: 'review' }).hidden = true;
  const dock = mk('div', { id: 'dock' });
  dock.hidden = true;
  mk('button', { id: 'dock-secondary' }, dock).hidden = true;
  mk('button', { id: 'dock-primary' }, dock);
  mk('div', { id: 'sheet-backdrop' }).hidden = true;
  mk('div', { id: 'sheet' }).hidden = true;

  const locationObj = {
    protocol: 'https:',
    origin: 'https://shape.example.test',
    pathname: '/shape/',
    search: opts.search || '',
    hash: opts.hash || '',
  };

  const historyObj = {
    replaceState(_state, _title, url) {
      replacedUrls.push(String(url));
      const u = new URL(String(url), 'https://shape.example.test');
      locationObj.pathname = u.pathname;
      locationObj.search = u.search;
      locationObj.hash = u.hash;
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const parsedBody = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body: parsedBody });
    if (opts.onFetch) return opts.onFetch(url, method, parsedBody);
    return jsonRes(404, { code: 'not_found' });
  };

  const win = {
    document: doc,
    location: locationObj,
    history: historyObj,
    navigator: { onLine: true },
    localStorage: storage,
    sessionStorage,
    fetch: fetchImpl,
    Element: FakeElement,
    HTMLElement: FakeElement,
    Node: FakeNode,
    URLSearchParams,
    ShapeCore: C,
    performance: { now: () => perfClock },
    setTimeout(fn, ms) {
      const id = setTimeout(fn, ms);
      if (id && typeof id.unref === 'function') id.unref();
      return id;
    },
    clearTimeout,
    queueMicrotask,
    scrollTo() {},
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: !!opts.reducedMotion, addEventListener() {} }),
  };
  win.window = win;
  win.globalThis = win;
  win.self = win;

  const ctx = vm.createContext(win);
  if (opts.withAvatar !== false) vm.runInContext(AVATAR, ctx, { filename: 'avatar.js' });
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(20);

  return {
    doc,
    win,
    calls,
    replacedUrls,
    storage,
    advancePerf(ms) { perfClock += ms; },
  };
}

test('Auth V4 Tempo 1 Welcome renders headline and actions when signup=true without error/invite', async () => {
  const env = await bootAuthV4({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      return jsonRes(404, {});
    },
  });

  const root = env.doc.querySelector('.auth-v4');
  assert.ok(root, 'expected .auth-v4 root');
  assert.equal(root.getAttribute('data-step'), 'welcome');
  assert.equal(env.doc.body.classList.contains('is-auth-v4'), true);
  assert.equal(env.doc.getElementById('auth-v4-headline').textContent, 'Treine.Fale.Evolua.');
  assert.match(env.doc.getElementById('auth-v4-subline').textContent, /Seu diário de treino e dieta/);

  const goSignup = env.doc.getElementById('auth-v4-go-signup');
  const goLogin = env.doc.getElementById('auth-v4-go-login');
  assert.equal(goSignup.textContent, 'Começar com convite');
  assert.equal(goLogin.textContent, 'Já tenho conta');

  // Clicking "Começar com convite" opens Tempo 2 in Signup mode
  goSignup.click();
  assert.equal(root.getAttribute('data-step'), 'auth');
  assert.ok(env.doc.querySelector('form.standalone-signup'));
  assert.equal(env.doc.getElementById('auth-v4-vip-pass').hidden, true);
  assert.equal(env.doc.getElementById('auth-v4-invite-wrap').hidden, false);

  // Clicking "← Voltar" returns to Tempo 1 Welcome
  env.doc.getElementById('auth-v4-back').click();
  assert.equal(root.getAttribute('data-step'), 'welcome');

  // Clicking "Já tenho conta" opens Tempo 2 in Login mode
  goLogin.click();
  assert.equal(root.getAttribute('data-step'), 'auth');
  assert.ok(env.doc.querySelector('form.standalone-login'));
  assert.equal(env.doc.querySelector('form.standalone-signup'), null);
});

test('Auth V4 #invite= jumps directly to Tempo 2 Signup with masked VIP banner and cleans URL', async () => {
  const env = await bootAuthV4({
    hash: '#invite=SHAPE-6H9K2M',
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      return jsonRes(404, {});
    },
  });

  assert.deepEqual(env.replacedUrls, ['/shape/']);
  assert.equal(env.win.location.hash, '');

  const root = env.doc.querySelector('.auth-v4');
  assert.equal(root.getAttribute('data-step'), 'auth');
  assert.ok(env.doc.querySelector('form.standalone-signup'));

  const vip = env.doc.getElementById('auth-v4-vip-pass');
  assert.equal(vip.hidden, false);
  assert.match(vip.textContent, /Convite beta aplicado/);
  assert.match(vip.textContent, /SHAPE-6H••••/);
  assert.doesNotMatch(vip.textContent, /SHAPE-6H9K2M/, 'full invite code must not be exposed in banner');

  // Hidden invite input keeps full code ready for POST /api/signup
  assert.equal(env.doc.getElementById('auth-v4-invite-wrap').hidden, true);
  assert.equal(env.doc.getElementById('standalone-invite').value, 'SHAPE-6H9K2M');
});

test('Auth V4 live password rules and Shaping eye reactions (gaze, shy, peek, err) work in Signup', async () => {
  const env = await bootAuthV4({
    hash: '#invite=SHAPE-TEST1234',
    onFetch(url, method) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      if (url === '/api/signup' && method === 'POST') {
        return jsonRes(403, { status: 'rejected', code: 'invalid_invite' });
      }
      return jsonRes(404, {});
    },
  });

  const eyes = env.doc.querySelector('.auth-v4-mascot-eyes');
  assert.ok(eyes, 'expected Shaping eyes element');

  // Gaze follows username length
  const userInput = env.doc.getElementById('standalone-signup-user');
  userInput.focus();
  userInput.value = 'luan_dev_123456789';
  userInput.dispatchEvent({ type: 'input' });
  assert.equal(eyes.style.transform, 'translate(4.5px, 5px)');

  // Password focus -> is-shy; Mostrar click -> is-peek
  const passInput = env.doc.getElementById('standalone-password');
  const eyeBtn = env.doc.getElementById('auth-v4-eye-signup');
  passInput.focus();
  assert.equal(eyes.classList.contains('is-shy'), true);

  eyeBtn.click();
  assert.equal(passInput.type, 'text');
  assert.equal(eyeBtn.textContent, 'Ocultar');
  assert.equal(eyes.classList.contains('is-peek'), true);

  // Live password rules: 8+ chars and edge whitespace
  const rLen = env.doc.getElementById('auth-v4-r-len');
  const rWs = env.doc.getElementById('auth-v4-r-ws');

  passInput.value = 'abc';
  passInput.dispatchEvent({ type: 'input' });
  assert.equal(rLen.classList.contains('is-ok'), false);
  assert.equal(rWs.classList.contains('is-ok'), true);
  assert.equal(rWs.classList.contains('is-bad'), false);

  passInput.value = 'senha-forte ';
  passInput.dispatchEvent({ type: 'input' });
  assert.equal(rLen.classList.contains('is-ok'), true);
  assert.equal(rWs.classList.contains('is-bad'), true);

  passInput.value = 'senha-forte-123';
  passInput.dispatchEvent({ type: 'input' });
  assert.equal(rLen.classList.contains('is-ok'), true);
  assert.equal(rWs.classList.contains('is-ok'), true);
  assert.equal(rWs.classList.contains('is-bad'), false);

  // Server 403 invalid_invite triggers is-err, shakes invite field, and reveals hidden invite input
  env.doc.getElementById('standalone-display-name').value = 'Luan';
  env.doc.getElementById('standalone-password-confirm').value = 'senha-forte-123';
  env.doc.querySelector('form.standalone-signup').dispatchEvent({ type: 'submit' });
  await flush(20);

  assert.equal(eyes.classList.contains('is-err'), true);
  assert.equal(env.doc.getElementById('auth-v4-vip-pass').hidden, true);
  assert.equal(env.doc.getElementById('auth-v4-invite-wrap').hidden, false);
  assert.equal(env.doc.getElementById('standalone-invite').classList.contains('is-bad'), true);
  const alertEl = env.doc.querySelector('form.standalone-signup [role="alert"]');
  assert.equal(alertEl.hidden, false);
  assert.match(alertEl.textContent, /Código de convite inválido/);
});

test('Auth V4 drag-to-dismiss closes sheet to Welcome and is blocked while submit is busy', async () => {
  const pendingLogin = deferred();
  const env = await bootAuthV4({
    onFetch(url, method) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      if (url === '/api/session' && method === 'POST') return pendingLogin.promise;
      return jsonRes(404, {});
    },
  });

  const root = env.doc.querySelector('.auth-v4');
  const dragZone = env.doc.getElementById('auth-v4-drag-zone');
  const sheet = env.doc.getElementById('auth-v4-sheet');

  // Open Login sheet
  env.doc.getElementById('auth-v4-go-login').click();
  assert.equal(root.getAttribute('data-step'), 'auth');

  // Short slow drag (< 76px) snaps back
  dragZone.dispatchEvent({ type: 'pointerdown', clientY: 100, pointerId: 1 });
  env.advancePerf(300);
  dragZone.dispatchEvent({ type: 'pointermove', clientY: 140, pointerId: 1 });
  assert.equal(sheet.style.transform, 'translateY(40px)');
  dragZone.dispatchEvent({ type: 'pointerup', clientY: 140, pointerId: 1 });
  assert.equal(root.getAttribute('data-step'), 'auth');
  assert.equal(sheet.style.transform, '');

  // Drag > 76px closes to Welcome
  dragZone.dispatchEvent({ type: 'pointerdown', clientY: 100, pointerId: 2 });
  env.advancePerf(120);
  dragZone.dispatchEvent({ type: 'pointermove', clientY: 210, pointerId: 2 });
  dragZone.dispatchEvent({ type: 'pointerup', clientY: 210, pointerId: 2 });
  assert.equal(root.getAttribute('data-step'), 'welcome');

  // Reopen Login sheet and start an in-flight submit
  env.doc.getElementById('auth-v4-go-login').click();
  env.doc.getElementById('standalone-user').value = 'luan';
  env.doc.getElementById('standalone-code').value = 'minha-senha';
  env.doc.querySelector('form.standalone-login').dispatchEvent({ type: 'submit' });
  await flush(4);

  // Drag while busy MUST NOT close the sheet
  dragZone.dispatchEvent({ type: 'pointerdown', clientY: 100, pointerId: 3 });
  env.advancePerf(80);
  dragZone.dispatchEvent({ type: 'pointermove', clientY: 260, pointerId: 3 });
  dragZone.dispatchEvent({ type: 'pointerup', clientY: 260, pointerId: 3 });
  assert.equal(root.getAttribute('data-step'), 'auth', 'drag-to-dismiss must be blocked while submitting');

  pendingLogin.resolve(jsonRes(401, { code: 'invalid_credentials' }));
  await flush(16);
});

test('Auth V4 single legacy mode and expired-session notice open directly on Tempo 2 Login', async () => {
  // 1. Single legacy mode (features.signup = false)
  const singleEnv = await bootAuthV4({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, SINGLE_CAPS);
      return jsonRes(404, {});
    },
  });
  const singleRoot = singleEnv.doc.querySelector('.auth-v4');
  assert.equal(singleRoot.getAttribute('data-step'), 'auth');
  assert.ok(singleEnv.doc.getElementById('standalone-code'));
  assert.equal(singleEnv.doc.getElementById('standalone-user'), null);
  assert.equal(singleEnv.doc.getElementById('auth-v4-back').hidden, true);
  assert.equal(singleEnv.doc.getElementById('auth-v4-switch').hidden, true);

  // 2. Multi + signup=true, but expired session (cached account in storage) -> opens directly on Login with notice
  const expiredStorage = storageWith({
    'shape-standalone:session:v1': { account: 'luan', catalog: SAMPLE },
  });
  const expiredEnv = await bootAuthV4({
    storage: expiredStorage,
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      return jsonRes(404, {});
    },
  });
  const expRoot = expiredEnv.doc.querySelector('.auth-v4');
  assert.equal(expRoot.getAttribute('data-step'), 'auth');
  const notice = expiredEnv.doc.querySelector('.standalone-panel .view-sub');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /sessão expirou/i);
});

test('Auth V4 zero flash for already authenticated users', async () => {
  const env = await bootAuthV4({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: SAMPLE });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      if (url === '/api/profile') return jsonRes(404, {});
      return jsonRes(404, {});
    },
  });

  assert.equal(env.doc.querySelector('.auth-v4'), null);
  assert.equal(env.doc.body.classList.contains('is-auth-v4'), false);
  assert.equal(env.doc.getElementById('dock').hidden, false);
});

test('R1 A1 + B8: #invite stays masked after Back/drag-close and closing clears password fields', async () => {
  const env = await bootAuthV4({
    hash: '#invite=SHAPE-6H9K2M',
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      return jsonRes(404, {});
    },
  });

  const root = env.doc.querySelector('.auth-v4');
  assert.equal(root.getAttribute('data-step'), 'auth');
  env.doc.getElementById('standalone-password').value = 'segredo-123';
  env.doc.getElementById('standalone-password-confirm').value = 'segredo-123';

  // Click Back -> closes to Welcome, clears password fields, preserves masked invite
  env.doc.getElementById('auth-v4-back').click();
  assert.equal(root.getAttribute('data-step'), 'welcome');
  assert.equal(env.doc.getElementById('standalone-password').value, '');
  assert.equal(env.doc.getElementById('standalone-password-confirm').value, '');

  // Reopen via "Começar com convite" -> invite MUST stay masked and hidden
  env.doc.getElementById('auth-v4-go-signup').click();
  assert.equal(root.getAttribute('data-step'), 'auth');
  assert.equal(env.doc.getElementById('auth-v4-vip-pass').hidden, false);
  assert.match(env.doc.getElementById('auth-v4-vip-pass').textContent, /SHAPE-6H••••/);
  assert.doesNotMatch(env.doc.getElementById('auth-v4-vip-pass').textContent, /SHAPE-6H9K2M/);
  assert.equal(env.doc.getElementById('auth-v4-invite-wrap').hidden, true);
  assert.equal(env.doc.getElementById('standalone-invite').value, 'SHAPE-6H9K2M');

  // Drag-close and reopen via "Começar com convite" -> still masked
  const dragZone = env.doc.getElementById('auth-v4-drag-zone');
  dragZone.dispatchEvent({ type: 'pointerdown', clientY: 100, pointerId: 9 });
  env.advancePerf(100);
  dragZone.dispatchEvent({ type: 'pointermove', clientY: 220, pointerId: 9 });
  dragZone.dispatchEvent({ type: 'pointerup', clientY: 220, pointerId: 9 });
  assert.equal(root.getAttribute('data-step'), 'welcome');

  env.doc.getElementById('auth-v4-go-signup').click();
  assert.equal(env.doc.getElementById('auth-v4-vip-pass').hidden, false);
  assert.equal(env.doc.getElementById('auth-v4-invite-wrap').hidden, true);

  // Also verify login password is cleared on Escape close
  env.doc.getElementById('auth-v4-back').click();
  env.doc.getElementById('auth-v4-go-login').click();
  env.doc.getElementById('standalone-code').value = 'minha-senha-secreta';
  env.doc.getElementById('auth-v4-eye-login').click();
  assert.equal(env.doc.getElementById('standalone-code').type, 'text');
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(root.getAttribute('data-step'), 'welcome');
  assert.equal(env.doc.getElementById('standalone-code').value, '');
  assert.equal(env.doc.getElementById('standalone-code').type, 'password');
});

test('R1 A2: inert toggles, focus restores, Escape closes (blocked while busy, cleaned on login), signup blocked in single', async () => {
  const pendingLogin = deferred();
  let loggedIn = false;
  const env = await bootAuthV4({
    onFetch(url, method) {
      if (url === '/api/catalog') {
        return loggedIn ? jsonRes(200, { account: 'luan', catalog: SAMPLE }) : jsonRes(401, { code: 'session' });
      }
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      if (url === '/api/session' && method === 'POST') return pendingLogin.promise;
      if (url === '/api/profile') return jsonRes(404, {});
      return jsonRes(404, {});
    },
  });

  const root = env.doc.querySelector('.auth-v4');
  const welcomeDock = env.doc.getElementById('auth-v4-welcome-dock');
  const sheet = env.doc.getElementById('auth-v4-sheet');
  const goLogin = env.doc.getElementById('auth-v4-go-login');

  // Welcome step: welcomeDock active, sheet inert
  assert.equal(root.getAttribute('data-step'), 'welcome');
  assert.equal(welcomeDock.inert, false);
  assert.equal(welcomeDock.hasAttribute('inert'), false);
  assert.equal(sheet.inert, true);
  assert.equal(sheet.hasAttribute('inert'), true);
  assert.equal(sheet.getAttribute('aria-hidden'), 'true');

  // Open Login sheet: welcomeDock inert, sheet active, focus moved into form
  goLogin.click();
  assert.equal(root.getAttribute('data-step'), 'auth');
  assert.equal(welcomeDock.inert, true);
  assert.equal(welcomeDock.getAttribute('aria-hidden'), 'true');
  assert.equal(sheet.inert, false);
  assert.equal(sheet.hasAttribute('inert'), false);
  assert.equal(env.doc.activeElement && env.doc.activeElement.id, 'standalone-user');

  // Escape closes sheet and restores focus to trigger button
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(root.getAttribute('data-step'), 'welcome');
  assert.equal(env.doc.activeElement, goLogin);
  assert.equal(sheet.inert, true);
  assert.equal(welcomeDock.inert, false);

  // Reopen Login and submit -> Escape must be blocked while busy
  goLogin.click();
  env.doc.getElementById('standalone-user').value = 'luan';
  env.doc.getElementById('standalone-code').value = 'senha-123';
  env.doc.querySelector('form.standalone-login').dispatchEvent({ type: 'submit' });
  await flush(4);
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(root.getAttribute('data-step'), 'auth', 'Escape must not close sheet while busy');

  // Complete login -> auth keydown listener is cleaned up (count drops by 1)
  const keyListenersDuringAuth = env.doc.listenerCount('keydown');
  loggedIn = true;
  pendingLogin.resolve(jsonRes(200, { status: 'signed_in' }));
  await flush(20);
  assert.equal(env.doc.querySelector('.auth-v4'), null);
  assert.equal(
    env.doc.listenerCount('keydown'),
    keyListenersDuringAuth - 1,
    'Escape listener must be removed after leaving auth'
  );

  // Single mode: clicking go-signup must NOT open signup form
  const singleEnv = await bootAuthV4({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, SINGLE_CAPS);
      return jsonRes(404, {});
    },
  });
  singleEnv.doc.getElementById('auth-v4-go-signup').click();
  assert.equal(singleEnv.doc.querySelector('form.standalone-signup'), null);
  assert.ok(singleEnv.doc.querySelector('form.standalone-login'));
});

test('R1 M1 + M4: neutral loading step during pending capabilities prevents login flash and mirrors live announcements', async () => {
  const capsDef = deferred();
  const env = await bootAuthV4({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return capsDef.promise;
      return jsonRes(404, {});
    },
  });

  // While capabilities is in-flight: neutral loading state (NO login sheet flash, NO welcome buttons flash)
  const root = env.doc.querySelector('.auth-v4');
  const welcomeDock = env.doc.getElementById('auth-v4-welcome-dock');
  const sheet = env.doc.getElementById('auth-v4-sheet');
  const loadingHint = env.doc.getElementById('auth-v4-loading-hint');
  const liveEl = env.doc.getElementById('auth-v4-live');

  assert.equal(root.getAttribute('data-step'), 'loading');
  assert.equal(loadingHint.hidden, false);
  assert.equal(welcomeDock.inert, true);
  assert.equal(sheet.inert, true);
  assert.equal(liveEl.getAttribute('aria-live'), 'polite');
  assert.equal(liveEl.textContent, 'Verificando acesso…');

  // Resolve capabilities -> reveals Welcome cleanly
  capsDef.resolve(jsonRes(200, MULTI_SIGNUP_CAPS));
  await flush(16);
  assert.equal(root.getAttribute('data-step'), 'welcome');
  assert.equal(loadingHint.hidden, true);
  assert.equal(welcomeDock.inert, false);
  assert.equal(sheet.inert, true);
});

test('R1 B7: custom invite codes without SHAPE- prefix mask to at most 3 visible characters', async () => {
  for (const [code, expected] of [
    ['MEUCONVITE-1', 'MEU••••'],
    ['BETA2026', 'BET••••'],
    ['ABCD1', 'AB••••'],
    ['XYZ', '••••'],
  ]) {
    const env = await bootAuthV4({
      hash: '#invite=' + code,
      onFetch(url) {
        if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
        if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
        return jsonRes(404, {});
      },
    });
    const vipCode = env.doc.querySelector('#auth-v4-vip-pass code');
    assert.ok(vipCode, `expected masked code for ${code}`);
    assert.equal(vipCode.textContent, expected, `unexpected mask for ${code}`);
    assert.notEqual(vipCode.textContent, code);
  }
});

test('R1 M2, M3, B9, B10, B11 + R2 N1: CSS shell clip, welcome-scroll, 16px, contrast, reduced-motion and OFL', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(css, /\.auth-v4\s*\{[\s\S]*?overflow:\s*hidden;\s*overflow:\s*clip;/, 'N1: .auth-v4 must clip hidden sheet');
  assert.match(css, /\.auth-v4-shell\s*\{[\s\S]*?overflow:\s*hidden;\s*overflow:\s*clip;/, 'N1: .auth-v4-shell must clip hidden sheet');
  assert.match(css, /\.auth-v4-welcome-scroll\s*\{[\s\S]*?overflow-y:\s*auto;/, 'M2+N1: .auth-v4-welcome-scroll handles vertical scroll');
  assert.match(css, /@media\s*\(max-height:\s*520px\)\s*\{[\s\S]*?\.auth-v4-mascot-stage/, 'M2: compact landscape media query');
  assert.match(css, /\.auth-v4 #standalone-code,[\s\S]*?font:\s*500 16px\//, 'M3: 16px input font-size for iOS Safari');
  assert.match(css, /\.auth-v4-btn-primary\.is-ok\s*\{[\s\S]*?background:\s*#15803d;/, 'B9: WCAG AA green #15803d');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.auth-v4-atmo,[\s\S]*?transition-duration:\s*120ms !important;/, 'B11: reduced-motion CSS');

  const ofl = fs.readFileSync(path.join(__dirname, '..', 'assets', 'OFL.txt'), 'utf8');
  assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(ofl, /Plus Jakarta Sans/);

  // B11 runtime: reducedMotion renders welcome words immediately without landing animation
  const env = await bootAuthV4({
    reducedMotion: true,
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      return jsonRes(404, {});
    },
  });
  assert.equal(env.doc.querySelector('.auth-v4').getAttribute('data-step'), 'welcome');
  const words = env.doc.querySelectorAll('.auth-v4-word');
  assert.equal(words.length, 3);
  assert.ok(words.every((w) => w.classList.contains('is-in')), 'all headline words visible immediately under reduced motion');
  assert.equal(env.doc.getElementById('auth-v4-mascot').classList.contains('is-landing'), false);

  // N1 DOM structure: .auth-v4-welcome-scroll wraps hero + welcome-dock, and .auth-v4-sheet stays outside it
  const welcomeScroll = env.doc.querySelector('.auth-v4-welcome-scroll');
  assert.ok(welcomeScroll, 'expected .auth-v4-welcome-scroll');
  assert.ok(welcomeScroll.querySelector('#auth-v4-stage-hero'));
  assert.ok(welcomeScroll.querySelector('#auth-v4-welcome-dock'));
  assert.equal(welcomeScroll.querySelector('#auth-v4-sheet'), null, 'sheet must live outside .auth-v4-welcome-scroll');

  // N1 focus({ preventScroll: true }) on open and close
  const goLogin = env.doc.getElementById('auth-v4-go-login');
  goLogin.click();
  const userInput = env.doc.getElementById('standalone-user');
  assert.equal(userInput.lastFocusOpts && userInput.lastFocusOpts.preventScroll, true);
  env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(goLogin.lastFocusOpts && goLogin.lastFocusOpts.preventScroll, true);

  const goSignup = env.doc.getElementById('auth-v4-go-signup');
  goSignup.click();
  const invInput = env.doc.getElementById('standalone-invite');
  assert.equal(invInput.lastFocusOpts && invInput.lastFocusOpts.preventScroll, true);
});

test('R2 N2: live region updates when leaving loading for single/error and when logout fails offline', async () => {
  // 1. loading -> auth (single mode): #auth-v4-live must NOT stay stuck on "Verificando acesso…"
  const capsDef = deferred();
  const envSingle = await bootAuthV4({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return capsDef.promise;
      return jsonRes(404, {});
    },
  });
  assert.equal(envSingle.doc.getElementById('auth-v4-live').textContent, 'Verificando acesso…');
  capsDef.resolve(jsonRes(200, SINGLE_CAPS));
  await flush(16);
  assert.equal(envSingle.doc.querySelector('.auth-v4').getAttribute('data-step'), 'auth');
  assert.equal(
    envSingle.doc.getElementById('auth-v4-live').textContent,
    'Use seu código individual para abrir a ficha.'
  );

  // 2. Logout failure mirrors offline notice into #auth-v4-live
  const envLogout = await bootAuthV4({
    onFetch(url, method) {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: SAMPLE });
      if (url === '/api/capabilities') return jsonRes(200, MULTI_SIGNUP_CAPS);
      if (url === '/api/profile') return jsonRes(404, {});
      if (url === '/api/session' && method === 'DELETE') throw new TypeError('Failed to fetch');
      return jsonRes(404, {});
    },
  });
  const sairBtn = envLogout.doc.querySelectorAll('button').find((b) => b.textContent === 'Sair');
  assert.ok(sairBtn, 'expected Sair button');
  sairBtn.click();
  await flush(16);
  assert.equal(
    envLogout.doc.getElementById('auth-v4-live').textContent,
    'Sessão bloqueada neste dispositivo. O servidor está indisponível para concluir a saída.'
  );
});

test('Auth V4 CSS sizes .shape (92px/62px), disables duplicate .dt-anim/.dt-eyes, removes grain mix-blend-mode and word blur', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');

  assert.doesNotMatch(css, /\.pulso-host/, 'obsolete .pulso-host selector must be replaced by .shape');
  assert.match(
    css,
    /\.auth-v4-mascot-anim \.shape\s*\{[^}]*width:\s*92px;[^}]*height:\s*92px;[^}]*flex:\s*none;/,
    '.auth-v4-mascot-anim .shape must declare explicit 92px x 92px and flex: none'
  );
  assert.match(
    css,
    /@media\s*\(max-height:\s*520px\)\s*\{[\s\S]*?\.auth-v4-mascot-anim \.shape[\s\S]*?width:\s*62px;\s*height:\s*62px;/,
    'compact landscape media query must size .auth-v4-mascot-anim .shape to 62px x 62px'
  );
  assert.match(
    css,
    /\.auth-v4 \.auth-v4-mascot-anim \.shape\[data-state\] \.dt-anim,\s*\.auth-v4 \.auth-v4-mascot-anim \.shape\[data-state\] \.dt-eyes\s*\{\s*animation:\s*none;\s*\}/,
    'Auth V4 must disable internal .dt-anim and .dt-eyes CSS animations with (0,5,0) specificity across all states'
  );

  const grainMatch = /\.auth-v4-grain\s*\{([^}]*)\}/.exec(css);
  assert.ok(grainMatch, 'expected .auth-v4-grain rule');
  assert.doesNotMatch(grainMatch[1], /mix-blend-mode/, '.auth-v4-grain must not use mix-blend-mode');

  const wordMatch = /\.auth-v4-word\s*\{([^}]*)\}/.exec(css);
  assert.ok(wordMatch, 'expected .auth-v4-word rule');
  assert.doesNotMatch(wordMatch[1], /filter\s*:|blur\(/, '.auth-v4-word must not animate filter: blur');

  const wordInMatch = /\.auth-v4-word\.is-in\s*\{([^}]*)\}/.exec(css);
  assert.ok(wordInMatch, 'expected .auth-v4-word.is-in rule');
  assert.doesNotMatch(wordInMatch[1], /filter\s*:|blur\(/, '.auth-v4-word.is-in must not use filter: blur');
});
