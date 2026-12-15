'use strict';
/** Level 1 UI tests: invite-only signup (?invite= + replaceState), password change in Profile, feature gating & sessionGen safety. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { storageWith, SAMPLE, C } = require('./app_harness');

const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const PHASE5 = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase5-ui.js'), 'utf8');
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
    aiConnect: true,
    signup: true,
    changePassword: true,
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
    aiConnect: false,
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

async function flush(turns = 14) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

function findBtn(root, text) {
  return root.querySelectorAll('button').find((b) => b.textContent.trim() === text);
}

async function bootLevel1(opts = {}) {
  const calls = [];
  const toasts = [];
  const replacedUrls = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();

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
      this.style = { setProperty() {}, removeProperty() {} };
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attributes.get('data-' + String(k).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())),
        set: (_, k, v) => { this.setAttribute('data-' + String(k).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()), v); return true; },
      });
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
      this.hidden = false;
      this.disabled = false;
      this.value = '';
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    get id() { return this.getAttribute('id') || ''; }
    set id(v) { this.setAttribute('id', v); }
    get className() { return this.getAttribute('class') || ''; }
    set className(v) { this.setAttribute('class', v); }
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
    focus() { this.ownerDocument.activeElement = this; }
    blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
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
    set innerHTML(v) { this.textContent = v; }
  }

  const doc = {
    activeElement: null,
    hidden: false,
    documentElement: null,
    body: null,
    createElement(tag) { return new FakeElement(doc, tag); },
    createTextNode(t) { return new FakeText(doc, t); },
    getElementById(id) { return doc.body.querySelector('#' + id); },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = new FakeElement(doc, 'html');
  doc.body = new FakeElement(doc, 'body');
  doc.documentElement.appendChild(doc.body);

  const mk = (tag, attrs, parent) => {
    const e = doc.createElement(tag);
    Object.keys(attrs).forEach((k) => e.setAttribute(k, attrs[k]));
    (parent || doc.body).appendChild(e);
    return e;
  };
  if (!opts.telegram) {
    mk('meta', { name: 'shape-mode', content: 'standalone' });
  }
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
    calls.push({ url, method, body: parsedBody, headers: init.headers || {} });
    if (opts.onFetch) return opts.onFetch(url, method, parsedBody, init.headers || {});
    return jsonRes(404, { code: 'not_found' });
  };

  const listeners = new Map();
  function dispatchWindow(type) {
    for (const fn of listeners.get(type) || []) fn({ type });
  }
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
    ShapeMotion: {
      toast(msg) { toasts.push(String(msg)); },
      clearToasts() {},
      haptic() {},
    },
    setTimeout(fn, ms) {
      const id = setTimeout(fn, ms);
      if (id && typeof id.unref === 'function') id.unref();
      return id;
    },
    clearTimeout,
    queueMicrotask,
    scrollTo() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  if (opts.telegram) {
    win.Telegram = {
      WebApp: {
        initData: 'tg-init',
        initDataUnsafe: { user: { id: 1, first_name: 'Luan' } },
        colorScheme: 'dark',
        themeParams: {},
        MainButton: { setText() {}, show() {}, hide() {}, enable() {}, disable() {}, onClick() {} },
        BackButton: { show() {}, hide() {}, onClick() {} },
        ready() {},
        expand() {},
        onEvent() {},
        sendData() {},
        close() {},
      },
    };
  }
  win.window = win;
  win.globalThis = win;
  win.self = win;

  const ctx = vm.createContext(win);
  vm.runInContext(PHASE5, ctx, { filename: 'phase5-ui.js' });
  vm.runInContext(PHASE6, ctx, { filename: 'phase6-ui.js' });
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(20);
  return { doc, win, calls, toasts, replacedUrls, storage, dispatchWindow };
}

test('feature gating: signup and changePassword hidden in Sheet mode and Telegram', async () => {
  // Sheet mode (logged out): no signup switch button shown
  const sheetEnv = await bootLevel1({
    onFetch(url, method) {
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/capabilities') return jsonRes(200, SHEET_CAPS);
      return jsonRes(404, {});
    },
  });
  const switchBtn = sheetEnv.doc.querySelector('[data-auth-switch="signup"]');
  assert.ok(!switchBtn || switchBtn.hidden === true, 'signup switch must be hidden in sheet mode');

  // Sheet mode (logged in -> Profile): no Security / change password section
  const sheetProfile = await bootLevel1({
    onFetch(url) {
      if (url === '/api/catalog') return jsonRes(200, { account: 'sheet-acc', catalog: SAMPLE });
      if (url === '/api/capabilities') return jsonRes(200, SHEET_CAPS);
      if (url === '/api/profile') {
        return jsonRes(200, {
          profile: { name: 'Luan', objective: { analysisType: 'manutencao' }, goals: { kcal: 2400, protein: 150 } },
          onboarding: { needsOnboarding: false },
          supportsProfileWrite: true,
        });
      }
      return jsonRes(404, {});
    },
  });
  const profBtn = findBtn(sheetProfile.doc.body, 'Meu perfil');
  if (profBtn) {
    profBtn.click();
    await flush();
  }
  assert.equal(sheetProfile.doc.getElementById('p6-security-section'), null);

  // Telegram mode: no standalone signup or security section
  const tgEnv = await bootLevel1({ telegram: true });
  assert.equal(tgEnv.doc.querySelector('[data-auth-switch="signup"]'), null);
  assert.equal(tgEnv.doc.getElementById('p6-security-section'), null);
});

test('?invite=SHAPE-TEST1234 opens signup, cleans URL via replaceState, validates password confirm, and signs up', async () => {
  let signedUp = false;
  const env = await bootLevel1({
    search: '?invite=SHAPE-TEST1234',
    onFetch(url, method, body) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') {
        if (!signedUp) return jsonRes(401, { code: 'session' });
        return jsonRes(200, { account: 'acc-joao', catalog: SAMPLE });
      }
      if (url === '/api/signup' && method === 'POST') {
        signedUp = true;
        return jsonRes(201, { ok: true, account: body.user, displayName: body.displayName });
      }
      if (url === '/api/profile') {
        return jsonRes(200, {
          profile: { name: 'João', objective: null, goals: {} },
          onboarding: { needsOnboarding: true, missingFields: ['objective', 'goals.kcal', 'goals.protein'] },
          supportsProfileWrite: true,
        });
      }
      return jsonRes(404, {});
    },
  });

  // URL query string cleaned via replaceState
  assert.deepEqual(env.replacedUrls, ['/shape/']);
  assert.equal(env.win.location.search, '');

  // Signup form is active with invite pre-filled
  const inviteInput = env.doc.getElementById('standalone-invite');
  assert.ok(inviteInput, 'expected signup invite input');
  assert.equal(inviteInput.value, 'SHAPE-TEST1234');

  const userInput = env.doc.getElementById('standalone-signup-user');
  const nameInput = env.doc.getElementById('standalone-display-name');
  const passInput = env.doc.getElementById('standalone-password');
  const confirmInput = env.doc.getElementById('standalone-password-confirm');
  const form = env.doc.querySelector('form.standalone-signup');

  // Password confirmation mismatch blocks submission client-side
  userInput.value = 'joao';
  nameInput.value = 'João Silva';
  passInput.value = 'senha-forte-123';
  confirmInput.value = 'outra-senha-999';
  form.dispatchEvent({ type: 'submit' });
  await flush();
  assert.equal(env.calls.filter((c) => c.url === '/api/signup').length, 0);
  const errEl = env.doc.querySelector('form.standalone-signup .standalone-profile-error');
  assert.equal(errEl.textContent, 'As senhas não conferem.');

  // Matching passwords take the visitor straight to the first screen.
  confirmInput.value = 'senha-forte-123';
  form.dispatchEvent({ type: 'submit' });
  await flush(24);

  const signupCalls = env.calls.filter((c) => c.url === '/api/signup');
  assert.equal(signupCalls.length, 1);
  assert.deepEqual(signupCalls[0].body, {
    inviteCode: 'SHAPE-TEST1234',
    user: 'joao',
    displayName: 'João Silva',
    password: 'senha-forte-123',
  });
  assert.ok(!env.doc.querySelector('form.standalone-signup'));
  assert.ok(env.doc.querySelector('.onboarding-panel') || env.doc.querySelector('.card'));
  assert.ok(!env.toasts.includes('Conta criada! Bem-vindo ao Shape.'), 'no toast covering the initial action');
});

test('Profile change password: 401 invalid_credentials keeps session, success clears memory/toasts/restores focus, logout resets', async () => {
  let pwStep = 'wrong';
  const env = await bootLevel1({
    onFetch(url, method) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return jsonRes(200, { account: 'acc-luan', catalog: SAMPLE });
      if (url === '/api/profile') {
        return jsonRes(200, {
          profile: { name: 'Luan', objective: { analysisType: 'manutencao' }, goals: { kcal: 2400, protein: 150 } },
          onboarding: { needsOnboarding: false },
          supportsProfileWrite: true,
        });
      }
      if (url === '/api/tokens') return jsonRes(200, { tokens: [], mcpPath: '/mcp', maxActive: 10 });
      if (url === '/api/account/password' && method === 'POST') {
        if (pwStep === 'wrong') return jsonRes(401, { status: 'rejected', code: 'invalid_credentials' });
        if (pwStep === 'ok') return jsonRes(200, { ok: true });
      }
      if (url === '/api/session' && method === 'DELETE') return jsonRes(200, { status: 'signed_out' });
      return jsonRes(404, {});
    },
  });

  // Open Profile screen
  const profileBtn = findBtn(env.doc.body, 'Meu perfil');
  assert.ok(profileBtn, 'expected Meu perfil button');
  profileBtn.click();
  await flush(16);

  const secSection = env.doc.getElementById('p6-security-section');
  assert.ok(secSection, 'expected Security section in Profile');
  const openBtn = env.doc.getElementById('p6-pw-open-btn');
  assert.ok(openBtn);
  openBtn.click();
  await flush();

  // Fill form and trigger 401 invalid_credentials -> MUST NOT log out!
  const setVal = (id, val) => {
    const el = env.doc.getElementById(id);
    el.value = val;
    el.dispatchEvent({ type: 'input' });
  };
  setVal('p6-pw-current', 'errada-123');
  setVal('p6-pw-new', 'nova-senha-segura');
  setVal('p6-pw-confirm', 'nova-senha-segura');
  env.doc.querySelector('form.p6-pw-form').dispatchEvent({ type: 'submit' });
  await flush(16);

  // Still on Profile screen (NOT locked out to login!)
  assert.ok(env.doc.getElementById('p6-security-section'), 'session must remain active on invalid_credentials');
  assert.equal(env.doc.querySelector('form.standalone-login'), null);
  const errEl = env.doc.querySelector('#p6-security-section .p6-error');
  assert.equal(errEl.textContent, 'Senha atual incorreta.');

  // Now submit valid current password -> 200 OK
  pwStep = 'ok';
  setVal('p6-pw-current', 'senha-atual-correta');
  env.doc.querySelector('form.p6-pw-form').dispatchEvent({ type: 'submit' });
  await flush(16);

  // Form collapsed, toast shown, focus restored to Alterar senha button
  assert.equal(env.doc.querySelector('form.p6-pw-form'), null);
  assert.ok(env.toasts.includes('Senha atualizada. Outras sessões foram desconectadas.'));
  assert.equal(env.doc.activeElement && env.doc.activeElement.id, 'p6-pw-open-btn');

  // Reopening form has completely cleared password fields
  env.doc.getElementById('p6-pw-open-btn').click();
  await flush();
  assert.equal(env.doc.getElementById('p6-pw-current').value, '');
  assert.equal(env.doc.getElementById('p6-pw-new').value, '');
  assert.equal(env.doc.getElementById('p6-pw-confirm').value, '');

  // Logout clears state and returns to login screen
  env.storage.setItem('shape.lastUser', 'luan');
  const logoutBtn = findBtn(env.doc.body, 'Sair');
  assert.ok(logoutBtn);
  logoutBtn.click();
  await flush(16);
  assert.ok(env.doc.querySelector('form.standalone-login'));
  assert.equal(env.storage.getItem('shape.lastUser'), null);
});

const PROFILE_OK = {
  profile: { name: 'Luan', objective: { analysisType: 'manutencao' }, goals: { kcal: 2400, protein: 150 } },
  onboarding: { needsOnboarding: false },
  supportsProfileWrite: true,
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function bootProfile(onPassword, extra = {}) {
  const env = await bootLevel1({
    ...extra,
    onFetch(url, method, body) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return jsonRes(200, { account: 'acc-luan', catalog: SAMPLE });
      if (url === '/api/profile') return jsonRes(200, PROFILE_OK);
      if (url === '/api/tokens') return jsonRes(200, { tokens: [], mcpPath: '/mcp', maxActive: 10 });
      if (url === '/api/account/password' && method === 'POST') return onPassword(body);
      if (url === '/api/session' && method === 'DELETE') return jsonRes(200, { status: 'signed_out' });
      return jsonRes(404, {});
    },
  });
  findBtn(env.doc.body, 'Meu perfil').click();
  await flush(16);
  env.doc.getElementById('p6-pw-open-btn').click();
  await flush();
  env.setVal = (id, val) => {
    const el = env.doc.getElementById(id);
    el.value = val;
    el.dispatchEvent({ type: 'input' });
  };
  env.submitPw = async (cur, next, conf = next) => {
    env.setVal('p6-pw-current', cur);
    env.setVal('p6-pw-new', next);
    env.setVal('p6-pw-confirm', conf);
    env.doc.querySelector('form.p6-pw-form').dispatchEvent({ type: 'submit' });
    await flush(16);
  };
  env.pwCalls = () => env.calls.filter((c) => c.url === '/api/account/password');
  env.pwError = () => {
    const el = env.doc.querySelector('#p6-security-section .p6-error');
    return el ? el.textContent : '';
  };
  return env;
}

test('signup rejects a password with leading/trailing spaces (client and server 422)', async () => {
  let serverReply = null;
  const env = await bootLevel1({
    hash: '#invite=SHAPE-TEST1234',
    onFetch(url, method) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      if (url === '/api/signup' && method === 'POST') return serverReply;
      return jsonRes(404, {});
    },
  });
  const form = env.doc.querySelector('form.standalone-signup');
  env.doc.getElementById('standalone-signup-user').value = 'joao';
  env.doc.getElementById('standalone-display-name').value = 'João';
  for (const pw of [' senha-forte-123', 'senha-forte-123 ']) {
    env.doc.getElementById('standalone-password').value = pw;
    env.doc.getElementById('standalone-password-confirm').value = pw;
    form.dispatchEvent({ type: 'submit' });
    await flush();
    const errEl = env.doc.querySelector('form.standalone-signup .standalone-profile-error');
    assert.equal(errEl.textContent, 'A senha não pode começar nem terminar com espaços.');
  }
  assert.equal(env.calls.filter((c) => c.url === '/api/signup').length, 0);

  // Server-side rejection maps to the same clear message.
  serverReply = jsonRes(422, { status: 'rejected', code: 'password_whitespace' });
  env.doc.getElementById('standalone-password').value = 'senha-forte-123';
  env.doc.getElementById('standalone-password-confirm').value = 'senha-forte-123';
  form.dispatchEvent({ type: 'submit' });
  await flush(20);
  assert.equal(env.calls.filter((c) => c.url === '/api/signup').length, 1);
  const errEl = env.doc.querySelector('form.standalone-signup .standalone-profile-error');
  assert.equal(errEl.textContent, 'A senha não pode começar nem terminar com espaços.');
});

test('#invite= fragment opens signup and is removed (with ?invite=) preserving path and other params', async () => {
  const env = await bootLevel1({
    search: '?utm=x&invite=SHAPE-OLDQUERY',
    hash: '#invite=shape-frag1234&tab=1',
    onFetch(url) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      return jsonRes(404, {});
    },
  });
  assert.deepEqual(env.replacedUrls, ['/shape/?utm=x#tab=1']);
  assert.equal(env.win.location.search, '?utm=x');
  assert.equal(env.win.location.hash, '#tab=1');
  // Fragment (preferred format) wins and is normalized.
  assert.equal(env.doc.getElementById('standalone-invite').value, 'SHAPE-FRAG1234');

  const plain = await bootLevel1({
    hash: '#invite=SHAPE-ONLYHASH',
    onFetch(url) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
      return jsonRes(404, {});
    },
  });
  assert.deepEqual(plain.replacedUrls, ['/shape/']);
  assert.equal(plain.doc.getElementById('standalone-invite').value, 'SHAPE-ONLYHASH');
});

test('signup 201 followed by a failed catalog load goes to Entrar with user filled, not a signup error', async () => {
  let signedUp = false;
  const env = await bootLevel1({
    hash: '#invite=SHAPE-TEST1234',
    onFetch(url, method, body) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') {
        if (signedUp) throw new TypeError('Failed to fetch');
        return jsonRes(401, { code: 'session' });
      }
      if (url === '/api/signup' && method === 'POST') {
        signedUp = true;
        return jsonRes(201, { ok: true, account: body.user, displayName: body.displayName });
      }
      return jsonRes(404, {});
    },
  });
  env.doc.getElementById('standalone-signup-user').value = 'joao';
  env.doc.getElementById('standalone-display-name').value = 'João';
  env.doc.getElementById('standalone-password').value = 'senha-forte-123';
  env.doc.getElementById('standalone-password-confirm').value = 'senha-forte-123';
  env.doc.querySelector('form.standalone-signup').dispatchEvent({ type: 'submit' });
  await flush(30);

  assert.equal(env.calls.filter((c) => c.url === '/api/signup').length, 1);
  assert.equal(env.doc.querySelector('form.standalone-signup'), null);
  assert.ok(env.doc.querySelector('form.standalone-login'), 'expected the Entrar form');
  assert.equal(env.doc.querySelector('.standalone-panel .view-sub').textContent, 'Conta criada! Entre com seu usuário e senha.');
  assert.equal(env.doc.getElementById('standalone-user').value, 'joao');
  assert.ok(!env.doc.body.textContent.includes('Não foi possível criar a conta'));
});

test('an invite never opens a previous account or replays drafts until the visitor makes a choice', async () => {
  const key = 'shape-standalone:session:v1';
  const cached = JSON.stringify({ account: 'acc-luan', loginId: 'test-login', catalog: SAMPLE });
  for (const choice of ['keep', 'switch', 'changed', 'failed']) {
    const storage = storageWith();
    storage.setItem(key, cached);
    storage.setItem('shape.lastUser', 'luan');
    let signedOut = false;
    const env = await bootLevel1({
      storage, hash: '#invite=SHAPE-TEST1234',
      onFetch(url, method) {
        if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
        if (url === '/api/catalog') return signedOut ? jsonRes(401, { code: 'session' })
          : jsonRes(200, { account: 'acc-luan', catalog: SAMPLE });
        if (url === '/api/profile') return jsonRes(200, PROFILE_OK);
        if (url === '/api/session' && method === 'DELETE') {
          if (choice === 'failed') return jsonRes(503, {});
          signedOut = true;
          return jsonRes(200, { status: 'signed_out' });
        }
        return jsonRes(404, {});
      },
    });
    assert.equal(env.win.location.hash, '');
    assert.ok(!env.doc.querySelector('.card'));
    assert.doesNotMatch(env.doc.body.textContent, /SHAPE-TEST1234|acc-luan|Supino/i);
    assert.equal(env.calls.some(c => c.url === '/api/profile' || c.method !== 'GET'), false);
    assert.equal(storage.getItem(key), cached);
    let cleared = 0;
    env.win.ShapePlanShare = { consumeFromUrl() {}, clearPending() { cleared++; } };
    if (choice === 'changed') storage.setItem(key, JSON.stringify({ account: 'another', loginId: 'fresh' }));
    findBtn(env.doc.body, choice === 'keep' ? 'Continuar na conta atual' : 'Sair e usar convite').click();
    await flush(24);
    assert.equal(cleared, choice === 'switch' ? 1 : 0);
    if (choice === 'keep') {
      assert.ok(env.doc.querySelector('.card'));
      assert.equal(signedOut, false);
      findBtn(env.doc.body, 'Sair').click();
      await flush(16);
      assert.ok(!env.doc.querySelector('form.standalone-signup'));
      assert.ok(env.doc.querySelector('form.standalone-login'));
    } else if (choice === 'switch') {
      assert.equal(signedOut, true);
      assert.equal(JSON.parse(storage.getItem(key)).locked, true);
      assert.equal(storage.getItem('shape.lastUser'), null);
      assert.equal(env.doc.getElementById('standalone-invite').value, 'SHAPE-TEST1234');
      assert.ok(!env.doc.querySelector('.card'));
    } else {
      assert.equal(signedOut, false);
      assert.ok(!env.doc.querySelector('form.standalone-signup'));
      assert.ok(!env.doc.querySelector('.card'));
      if (choice === 'changed') {
        assert.equal(JSON.parse(storage.getItem(key)).loginId, 'fresh');
        assert.equal(env.calls.filter(c => c.method === 'DELETE').length, 0);
      } else {
        assert.equal(storage.getItem(key), cached);
        assert.match(env.doc.body.textContent, /tente novamente/i);
      }
    }
  }
});

test('invite links received in an open tab recheck the login and only switch with consent', async () => {
  for (const mode of ['signed-out', 'cancel', 'switch', 'replaced']) {
    let signedIn = mode !== 'signed-out';
    const env = await bootLevel1({
      onFetch(url, method) {
        if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
        if (url === '/api/catalog') return signedIn
          ? jsonRes(200, { account: 'acc-luan', catalog: SAMPLE })
          : jsonRes(401, { code: 'session' });
        if (url === '/api/profile') return jsonRes(200, PROFILE_OK);
        if (url === '/api/session' && method === 'DELETE') {
          signedIn = false;
          return jsonRes(200, {});
        }
        return jsonRes(404, {});
      },
    });
    let prompts = 0;
    env.win.confirm = () => {
      prompts++;
      if (mode === 'replaced') {
        env.storage.setItem('shape-standalone:session:v1', JSON.stringify({ account: 'another', loginId: 'new' }));
      }
      return mode !== 'cancel';
    };
    env.win.location.hash = '#invite=SHAPE-TEST1234';
    env.dispatchWindow('hashchange');
    await flush(24);
    assert.equal(env.win.location.hash, '');
    assert.equal(prompts, mode === 'signed-out' ? 0 : 1);
    assert.equal(env.calls.filter(c => c.method === 'DELETE').length, mode === 'switch' ? 1 : 0);
    if (mode === 'switch' || mode === 'signed-out') {
      assert.equal(env.doc.getElementById('standalone-invite').value, 'SHAPE-TEST1234');
      assert.ok(!env.doc.querySelector('.card'));
    } else {
      assert.ok(!env.doc.querySelector('form.standalone-signup'));
      if (mode === 'cancel') assert.ok(env.doc.querySelector('.card'));
      else assert.equal(JSON.parse(env.storage.getItem('shape-standalone:session:v1')).loginId, 'new');
    }
  }
});

test('a second invite during sign-out cannot replace the one being redeemed', async () => {
  const signout = deferred();
  let signedIn = true;
  const env = await bootLevel1({
    hash: '#invite=SHAPE-FIRST1234',
    onFetch(url, method) {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/catalog') return signedIn
        ? jsonRes(200, { account: 'acc-luan', catalog: SAMPLE })
        : jsonRes(401, { code: 'session' });
      if (url === '/api/session' && method === 'DELETE') return signout.promise;
      return jsonRes(404, {});
    },
  });
  findBtn(env.doc.body, 'Sair e usar convite').click();
  await flush(16);
  assert.equal(env.calls.filter(c => c.method === 'DELETE').length, 1);
  env.win.location.hash = '#invite=SHAPE-NEXT1234';
  env.dispatchWindow('hashchange');
  assert.equal(env.win.location.hash, '');
  signedIn = false;
  signout.resolve(jsonRes(200, {}));
  await flush(20);
  assert.ok(env.doc.querySelector('form.standalone-signup'));
  assert.equal(env.doc.getElementById('standalone-invite').value, 'SHAPE-FIRST1234');
  assert.equal(env.calls.filter(c => c.method !== 'GET').length, 1);
});

test('an invite during password rotation is discarded even when the session later expires', async () => {
  const pending = deferred();
  const env = await bootProfile(() => pending.promise);
  await env.submitPw('senha-atual-ok', 'nova-senha-segura');
  assert.equal(env.pwCalls().length, 1);
  let prompts = 0;
  env.win.confirm = () => { prompts++; return true; };
  env.win.location.hash = '#invite=SHAPE-TEST1234';
  env.dispatchWindow('hashchange');
  assert.equal(env.win.location.hash, '');
  assert.equal(prompts, 0);
  pending.resolve(jsonRes(401, { status: 'rejected', code: 'session_revoked' }));
  await flush(20);
  assert.ok(env.doc.querySelector('form.standalone-login'));
  assert.ok(!env.doc.querySelector('form.standalone-signup'));
  assert.equal(env.calls.some(c => c.method === 'DELETE'), false);
});

test('signup offers seven days only when the new capability exists and only sends an explicit opt-in', async () => {
  for (const [supported, optIn] of [[false, false], [true, false], [true, true]]) {
    const caps = { ...SQLITE_CAPS, features: { ...SQLITE_CAPS.features, rememberLogin: true, rememberSignup: supported } };
    const env = await bootLevel1({
      hash: '#invite=SHAPE-TEST1234',
      onFetch(url) {
        if (url === '/api/capabilities') return jsonRes(200, caps);
        if (url === '/api/catalog') return jsonRes(401, { code: 'session' });
        if (url === '/api/signup') return jsonRes(403, { code: 'invalid_invite' });
        return jsonRes(404, {});
      },
    });
    const form = env.doc.querySelector('form.standalone-signup');
    const input = form.querySelector('#standalone-remember-signup');
    assert.equal(!!input, supported);
    if (input) {
      assert.equal(!!input.checked, false);
      input.checked = optIn;
    }
    for (const [id, value] of [['signup-user', 'joao'], ['display-name', 'João'], ['password', 'senha-forte-123'],
      ['password-confirm', 'senha-forte-123']]) env.doc.getElementById('standalone-' + id).value = value;
    form.dispatchEvent({ type: 'submit' });
    await flush(12);
    const body = env.calls.find(c => c.url === '/api/signup').body;
    assert.equal(body.remember, optIn ? true : undefined);
    assert.equal(env.doc.getElementById('standalone-password').value, '');
    assert.match(form.textContent, /inválido, expirado ou esgotado/);
  }
});

test('password change in flight blocks Sair and the SW reload guard until it settles', async () => {
  const pending = deferred();
  const env = await bootProfile(() => pending.promise);
  const guardStates = [];
  env.win.__shapeUpdateGuard.subscribe((busy) => guardStates.push(busy));
  assert.equal(env.win.__shapeUpdateGuard.isBusy(), false);

  await env.submitPw('senha-atual-ok', 'nova-senha-segura');
  assert.equal(env.pwCalls().length, 1);
  assert.equal(env.win.__shapeUpdateGuard.isBusy(), true);
  assert.ok(guardStates.includes(true));

  const sair = findBtn(env.doc.body, 'Sair');
  assert.ok(sair.hasAttribute('disabled'), 'Sair must be disabled while busy');
  // Even a forced click (FakeElement.click ignores the attribute) must be a no-op while busy.
  sair.click();
  await flush();
  assert.equal(env.calls.filter((c) => c.url === '/api/session' && c.method === 'DELETE').length, 0);
  assert.ok(env.doc.getElementById('p6-security-section'), 'still on Profile');

  pending.resolve(jsonRes(200, { ok: true }));
  await flush(16);
  assert.equal(env.win.__shapeUpdateGuard.isBusy(), false);
  assert.equal(guardStates[guardStates.length - 1], false);
  assert.equal(findBtn(env.doc.body, 'Sair').hasAttribute('disabled'), false);
  assert.ok(env.toasts.includes('Senha atualizada. Outras sessões foram desconectadas.'));
});

test('leaving and returning to Profile during a password change never leaves the form stuck', async () => {
  for (const outcome of ['error', 'success']) {
    const pending = deferred();
    const env = await bootProfile(() => pending.promise);
    await env.submitPw('senha-atual-ok', 'nova-senha-segura');
    assert.equal(env.win.__shapeUpdateGuard.isBusy(), true);

    // Leave Profile and come back (new visit) while the request is pending.
    findBtn(env.doc.body, 'Meu perfil').click();
    await flush();
    assert.equal(env.doc.getElementById('p6-security-section'), null);
    findBtn(env.doc.body, 'Meu perfil').click();
    await flush(16);
    assert.ok(env.doc.getElementById('p6-security-section'));

    pending.resolve(outcome === 'error'
      ? jsonRes(422, { status: 'rejected', code: 'invalid_password' })
      : jsonRes(200, { ok: true }));
    await flush(16);

    const openBtn = env.doc.getElementById('p6-pw-open-btn');
    assert.ok(openBtn, outcome + ': expected the unlocked Alterar senha button');
    assert.equal(openBtn.hasAttribute('disabled'), false);
    assert.equal(openBtn.textContent, 'Alterar senha');
    assert.equal(env.pwError(), '', outcome + ': no stale error from the previous visit');
    openBtn.click();
    await flush();
    const saveBtn = findBtn(env.doc.body, 'Salvar nova senha');
    assert.ok(saveBtn && !saveBtn.hasAttribute('disabled'), outcome + ': form must not stay in "Salvando…"');
  }
});

test('password change: edge whitespace and network errors show clear guidance', async () => {
  let mode = 'network';
  const env = await bootProfile(() => {
    if (mode === 'network') throw new TypeError('Failed to fetch');
    return jsonRes(422, { status: 'rejected', code: 'password_whitespace' });
  });

  await env.submitPw('senha-atual-ok', ' nova-senha-segura');
  assert.equal(env.pwCalls().length, 0);
  assert.equal(env.pwError(), 'A senha não pode começar nem terminar com espaços.');

  await env.submitPw('senha-atual-ok', 'nova-senha-segura');
  assert.equal(env.pwCalls().length, 1);
  assert.equal(
    env.pwError(),
    'Não foi possível confirmar a alteração. Se a senha tiver sido atualizada, tente entrar com a nova senha.'
  );
  assert.equal(env.win.__shapeUpdateGuard.isBusy(), false);

  mode = 'server';
  await env.submitPw('senha-atual-ok', 'nova-senha-segura');
  assert.equal(env.pwError(), 'A senha não pode começar nem terminar com espaços.');
});

test('password change 401 session_revoked (concurrent logout) locks the app', async () => {
  const env = await bootProfile(() => jsonRes(401, { status: 'rejected', code: 'session_revoked' }));
  await env.submitPw('senha-atual-ok', 'nova-senha-segura');
  assert.ok(env.doc.querySelector('form.standalone-login'));
  assert.equal(env.win.__shapeUpdateGuard.isBusy(), false);
});
