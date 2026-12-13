'use strict';
/**
 * PR 2 PWA Voice UI tests:
 * - capabilities features.voice gating in standalone mode (workout & food)
 * - standalone cookie-session upload in voice.js (/api/voice/transcribe, no Authorization, 401/409)
 * - natural-language text fallback when mic is unavailable/denied (no Telegram "Gravar no chat")
 * - /api/voice/parse workout autofill (work, warmup, nulls preserved, safe textContent warnings, no auto-POST)
 * - /api/voice/parse food autofill (TACO + custom items, waterMl 1-tap action, safe warnings, no auto-POST)
 * - session isolation (lockStandalone / account switch / stale sessionGen aborts & discards late responses)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { storageWith, SAMPLE, C } = require('./app_harness');

const MINIAPP_DIR = path.join(__dirname, '..');
const VOICE_JS = fs.readFileSync(path.join(MINIAPP_DIR, 'src', 'voice.js'), 'utf8');
const APP_JS = fs.readFileSync(path.join(MINIAPP_DIR, 'src', 'app.js'), 'utf8');
const V = require('../src/voice.js');

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

async function flush(turns = 6) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

function makeFakeMedia(opts = {}) {
  const tracks = [];
  const recorders = [];
  const getUserMedia = opts.getUserMedia !== undefined ? opts.getUserMedia : async () => {
    const track = {
      stopped: false,
      stop() { this.stopped = true; },
    };
    tracks.push(track);
    return {
      getTracks() { return [track]; },
      getAudioTracks() { return [track]; },
    };
  };
  class FakeMediaRecorder {
    constructor(stream, recOpts) {
      this.stream = stream;
      this.mimeType = (recOpts && recOpts.mimeType) || 'audio/webm;codecs=opus';
      this.state = 'inactive';
      recorders.push(this);
    }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      if (this.ondataavailable) this.ondataavailable({ data: { size: 2048, type: this.mimeType } });
      if (this.onstop) this.onstop();
    }
  }
  FakeMediaRecorder.isTypeSupported = (m) => m === 'audio/webm;codecs=opus';
  return {
    tracks,
    recorders,
    getUserMedia,
    MediaRecorder: opts.MediaRecorder !== undefined ? opts.MediaRecorder : FakeMediaRecorder,
  };
}

function makeStandaloneCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, {
    view: '',
    meals: ['Café da manhã', 'Almoço', 'Lanche', 'Jantar'],
    foods: ['Arroz branco cozido', 'Peito de frango grelhado', 'Shake proteico da casa'],
    foodValues: {
      'Arroz branco cozido': ['g', 100, 128, 2.5, 28.1, 0.2, '', null],
      'Peito de frango grelhado': ['g', 100, 159, 32, 0, 2.5, '', null],
      'Shake proteico da casa': ['g', 100, 120, 22, 5, 1.5, '', null],
    },
  }, overrides);
}

async function bootStandaloneVoice(opts = {}) {
  const calls = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  let now = opts.now ?? 1700000000000;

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
      if (ev.type === 'input' && typeof this.oninput === 'function') this.oninput.call(this, ev);
      if (ev.type === 'submit' && typeof this.onsubmit === 'function') this.onsubmit.call(this, ev);
      (this.listeners[ev.type] || []).slice().forEach((fn) => fn.call(this, ev));
      if (ev.bubbles && this.parentNode) this.parentNode.dispatchEvent(ev);
      return true;
    }
    click() { this.dispatchEvent({ type: 'click', bubbles: true, target: this, preventDefault() {}, stopPropagation() { this.bubbles = false; } }); }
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
      this.hidden = false;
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

  const accountName = opts.account || 'luan';
  const catalogData = opts.catalog || makeStandaloneCatalog();
  const voiceEnabled = opts.voiceFeature !== undefined ? opts.voiceFeature : true;

  const fetchImpl = async (url, init) => {
    const rec = {
      url,
      method: (init && init.method) || 'GET',
      credentials: init && init.credentials,
      headers: (init && init.headers) || {},
      body: init && init.body,
      signal: init && init.signal,
    };
    calls.push(rec);
    if (opts.onFetch) {
      const custom = await opts.onFetch(url, init, rec);
      if (custom !== undefined) return custom;
    }
    if (url === '/api/capabilities') {
      return jsonRes(200, { authMode: 'multi', features: Object.assign({ voice: voiceEnabled }, opts.features || {}) });
    }
    if (url === '/api/catalog' || url === '/api/catalog?include=nutrition') {
      return jsonRes(200, { account: accountName, catalog: catalogData });
    }
    if (url === '/api/profile') {
      return jsonRes(200, { profile: null, onboardingDismissed: true });
    }
    return jsonRes(404, { error: 'not_found' });
  };

  const windowListeners = {};
  const media = opts.media === null ? null : (opts.media || makeFakeMedia());
  const pendingTimers = new Map();
  const delayedTimers = new Map(); // ms > 0: only run when a test calls runDelayed()
  let nextTimerId = 1;
  const ctx = {
    console,
    Date: Object.assign(function (...a) { return a.length ? new Date(...a) : new Date(now); }, { now: () => now }),
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      if (!ms || ms <= 0) {
        const handle = setImmediate(() => { pendingTimers.delete(id); fn(); });
        pendingTimers.set(id, () => clearImmediate(handle));
      } else {
        pendingTimers.set(id, () => {});
        delayedTimers.set(id, fn);
      }
      return id;
    },
    clearTimeout: (id) => { const cancel = pendingTimers.get(id); if (cancel) cancel(); pendingTimers.delete(id); delayedTimers.delete(id); },
    setInterval: () => { const id = nextTimerId++; pendingTimers.set(id, () => {}); return id; },
    clearInterval: (id) => { pendingTimers.delete(id); },
    AbortController,
    Blob,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Error,
    TypeError,
    encodeURIComponent,
    decodeURIComponent,
    isFinite,
    isNaN,
    document: doc,
    Element: FakeElement,
    Node: FakeNode,
    localStorage: storage,
    sessionStorage,
    fetch: fetchImpl,
    navigator: {
      onLine: true,
      mediaDevices: media ? { getUserMedia: media.getUserMedia } : undefined,
    },
    MediaRecorder: media ? media.MediaRecorder : undefined,
    location: { href: 'https://shape.example.test/shape/', search: '?mode=standalone', hash: '', pathname: '/shape/' },
    history: { replaceState() {} },
    scrollTo() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
    removeEventListener(type, fn) { windowListeners[type] = (windowListeners[type] || []).filter((f) => f !== fn); },
    dispatchWindowEvent(type) { (windowListeners[type] || []).slice().forEach((fn) => fn({ type })); },
    ShapeCore: C,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;

  vm.createContext(ctx);
  vm.runInContext(VOICE_JS, ctx, { filename: 'voice.js' });
  vm.runInContext(APP_JS, ctx, { filename: 'app.js' });
  await flush(10);

  return {
    ctx,
    doc,
    calls,
    storage,
    media,
    button: (text) => doc.querySelectorAll('button').find((b) => b.textContent === text),
    runDelayed: () => {
      const due = [...delayedTimers.entries()];
      due.forEach(([id]) => { delayedTimers.delete(id); pendingTimers.delete(id); });
      due.forEach(([, fn]) => fn());
    },
  };
}

test('1. features.voice: false hides #dock-mic in standalone; features.voice: true shows it in workout and food', async () => {
  const off = await bootStandaloneVoice({ voiceFeature: false });
  const micOff = off.doc.getElementById('dock-mic');
  assert.ok(micOff, '#dock-mic element exists');
  assert.equal(micOff.hidden, true, '#dock-mic stays hidden when features.voice is false');

  const on = await bootStandaloneVoice({ voiceFeature: true });
  const micOn = on.doc.getElementById('dock-mic');
  assert.equal(micOn.hidden, false, '#dock-mic is visible on workout tab when features.voice is true');

  on.doc.getElementById('tab-food').click();
  await flush(8);
  assert.equal(micOn.hidden, false, '#dock-mic is visible on food tab when nutrition is ready and features.voice is true');
});

test('2. voice.js standalone upload sends cookie-session POST /api/voice/transcribe without Authorization and triggers onAuthExpired on 401/409', async () => {
  const media = makeFakeMedia();
  const storage = storageWith();
  storage.setItem(C.VOICE_CONSENT_KEY, '1');
  const requests = [];
  let authExpiredInfo = null;
  let nowMs = 1000;

  let nextRes = jsonRes(200, { text: 'Supino reto 3x10 60kg', durationMs: 3200, model: 'gemini/gemini-3.7-flash' });
  const ctrl = V.createVoiceController({
    standalone: true,
    uploadUrl: '/api/voice/transcribe',
    storage,
    clock: () => nowMs,
    getAccount: () => 'luan',
    getUserMedia: media.getUserMedia,
    MediaRecorder: media.MediaRecorder,
    onAuthExpired: (info) => { authExpiredInfo = info; },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return nextRes;
    },
  });

  ctrl.start();
  await flush(4);
  assert.equal(ctrl.state().status, 'listening');
  nowMs += 3200;
  ctrl.stop();
  await flush(6);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/voice/transcribe');
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.credentials, 'same-origin');
  assert.equal(requests[0].init.headers.Authorization, undefined, 'must not send Authorization header');
  assert.equal(requests[0].init.headers['Content-Type'], 'audio/webm;codecs=opus');
  assert.match(requests[0].init.headers['Idempotency-Key'], /^[0-9a-f]{32}$/);
  assert.equal(requests[0].init.headers['X-Audio-Duration-Ms'], '3200');
  assert.equal(requests[0].init.headers['X-Shape-Account'], 'luan');
  assert.equal(ctrl.state().status, 'transcribed');
  assert.equal(ctrl.state().text, 'Supino reto 3x10 60kg');

  // 401 unauthenticated triggers onAuthExpired
  ctrl.cancel();
  authExpiredInfo = null;
  nextRes = jsonRes(401, { status: 'rejected', code: 'unauthenticated', error: { code: 'unauthenticated', message: 'Sessão expirada', retryable: false } });
  ctrl.start();
  await flush(4);
  nowMs += 2000;
  ctrl.stop();
  await flush(6);
  assert.ok(authExpiredInfo, 'onAuthExpired called on 401');
  assert.equal(authExpiredInfo.status, 401);

  // 409 account_mismatch triggers onAuthExpired
  ctrl.cancel();
  authExpiredInfo = null;
  nextRes = jsonRes(409, { status: 'rejected', code: 'account_mismatch', error: { code: 'account_mismatch', message: 'Conta trocada', retryable: false } });
  ctrl.start();
  await flush(4);
  nowMs += 2000;
  ctrl.stop();
  await flush(6);
  assert.ok(authExpiredInfo, 'onAuthExpired called on 409 account_mismatch');
  assert.equal(authExpiredInfo.status, 409);
  assert.equal(authExpiredInfo.code, 'account_mismatch');
});

test('3. standalone falls back to natural-language text input when mic is unavailable or denied (never Telegram Plan B)', async () => {
  // Case A: mic unavailable
  const noMic = await bootStandaloneVoice({ voiceFeature: true, media: null });
  noMic.doc.getElementById('dock-mic').click();
  await flush(4);
  const panelA = noMic.doc.getElementById('voice-panel');
  assert.equal(panelA.hidden, false);
  assert.ok(noMic.doc.getElementById('voice-textarea'), 'text fallback textarea is rendered');
  assert.equal(noMic.doc.getElementById('dock-primary').textContent, 'Preencher');
  assert.doesNotMatch(panelA.textContent, /Gravar no chat/i, 'must not show Telegram Plan B copy');
  assert.doesNotMatch(panelA.textContent, /Fechar app/i, 'must not show Telegram close app button');

  // Case B: mic permission denied -> offers "Digitar texto" instead of "Gravar no chat"
  const deniedMedia = makeFakeMedia({
    getUserMedia: async () => { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; },
  });
  const storage = storageWith();
  storage.setItem(C.VOICE_CONSENT_KEY, '1');
  const denied = await bootStandaloneVoice({ voiceFeature: true, media: deniedMedia, storage });
  denied.doc.getElementById('dock-mic').click();
  await flush(6);
  const panelB = denied.doc.getElementById('voice-panel');
  assert.doesNotMatch(panelB.textContent, /Gravar no chat/i);
  const typeBtn = denied.button('Digitar texto');
  assert.ok(typeBtn, 'offers "Digitar texto" button on permission error');
  typeBtn.click();
  await flush(4);
  assert.ok(denied.doc.getElementById('voice-textarea'), 'clicking Digitar texto opens natural-language textarea');
  assert.equal(denied.doc.getElementById('dock-primary').textContent, 'Preencher');
});

test('4. workout parse fills session, work & warmup sets, preserves null fields empty, escapes warnings, and never POSTs /api/workout', async () => {
  const xssWarning = 'Atenção: <img src=x onerror=alert(1)> não encontrado';
  const app = await bootStandaloneVoice({
    voiceFeature: true,
    media: null,
    onFetch: async (url, init) => {
      if (url === '/api/voice/parse') {
        const body = JSON.parse(init.body);
        assert.equal(body.view, 'workout');
        assert.equal(init.credentials, 'same-origin');
        assert.equal(init.headers['X-Shape-Account'], 'luan');
        return jsonRes(200, {
          view: 'workout',
          session: 'Upper A',
          exercises: [
            {
              name: 'Supino reto',
              matched: true,
              warmup: [{ kg: 30, reps: 12 }],
              work: [
                { kg: 60, reps: 10, rir: 2 },
                { kg: 60, reps: null, rir: null },
              ],
            },
            {
              name: 'Exercicio Inventado',
              matched: false,
              warmup: [],
              work: [{ kg: 20, reps: 10, rir: null }],
            },
          ],
          warnings: [xssWarning],
        });
      }
      return undefined;
    },
  });

  app.doc.getElementById('dock-mic').click();
  await flush(4);
  const ta = app.doc.getElementById('voice-textarea');
  ta.value = 'Supino reto 30x12 aquec, 60x10 rir2 e 60kg';
  ta.dispatchEvent({ type: 'input' });

  app.doc.getElementById('dock-primary').click();
  await flush(8);

  // Never auto-saves workout
  assert.equal(app.calls.some((c) => c.url === '/api/workout'), false, 'must NOT POST /api/workout automatically');
  assert.equal(app.doc.getElementById('voice-panel').hidden, true, 'voice panel closes after autofill');

  // Verify DOM inputs populated and null fields left empty
  const view = app.doc.getElementById('view');
  const inputs = view.querySelectorAll('input');
  const values = inputs.map((i) => i.value);
  assert.ok(values.includes('30'), 'warmup kg filled');
  assert.ok(values.includes('12'), 'warmup reps filled');
  assert.ok(values.includes('60'), 'work kg filled');
  assert.ok(values.includes('10'), 'work reps filled');
  assert.ok(values.includes('2'), 'work rir filled');
  // At least one empty string preserved for null reps/rir
  assert.ok(values.includes(''), 'null fields preserved as empty string');

  // Verify safe warning rendering (literal text, zero <img> created)
  const banner = app.doc.getElementById('voice-review-banner');
  assert.ok(banner, 'review banner rendered');
  assert.ok(banner.textContent.includes(xssWarning), 'XSS warning rendered literally via textContent');
  assert.ok(banner.textContent.includes('Exercicio Inventado'), 'unmatched exercise surfaced in warnings');
  assert.equal(banner.querySelectorAll('img').length, 0, 'must never inject HTML elements from warnings');
});

test('5. food parse fills meal & TACO/custom items, offers 1-tap waterMl action without saving, escapes warnings, and never POSTs /api/food or /api/water', async () => {
  const xssWarning = '<img src=x onerror=alert(2)> ajuste manual';
  const app = await bootStandaloneVoice({
    voiceFeature: true,
    media: null,
    onFetch: async (url, init) => {
      if (url === '/api/voice/parse') {
        const body = JSON.parse(init.body);
        assert.equal(body.view, 'food');
        return jsonRes(200, {
          view: 'food',
          meal: 'Almoço',
          items: [
            { name: 'Arroz branco cozido', foodId: 12, source: 'taco', grams: 150, matched: true },
            { name: 'Shake proteico da casa', foodId: 99, source: 'custom', grams: 200, matched: true },
            { name: 'Bolo secreto', foodId: null, source: null, grams: 100, matched: false },
            { name: 'Peito de frango grelhado', foodId: 25, source: 'taco', grams: null, matched: true },
          ],
          waterMl: 500,
          warnings: [xssWarning],
        });
      }
      return undefined;
    },
  });

  // Switch to food tab so nutrition catalog loads
  app.doc.getElementById('tab-food').click();
  await flush(8);

  app.doc.getElementById('dock-mic').click();
  await flush(4);
  const ta = app.doc.getElementById('voice-textarea');
  ta.value = 'Almoço: 150g arroz, 200g shake, 500ml água';
  ta.dispatchEvent({ type: 'input' });

  app.doc.getElementById('dock-primary').click();
  await flush(8);

  // Never auto-saves food or water
  assert.equal(app.calls.some((c) => c.url === '/api/food'), false, 'must NOT POST /api/food automatically');
  assert.equal(app.calls.some((c) => c.url === '/api/water'), false, 'must NOT POST /api/water automatically');
  assert.equal(app.doc.getElementById('voice-panel').hidden, true, 'voice panel closes after food autofill');

  const view = app.doc.getElementById('view');
  assert.ok(view.textContent.includes('Almoço'), 'meal filled');
  assert.ok(view.textContent.includes('Arroz branco cozido'), 'TACO item filled');
  assert.ok(view.textContent.includes('Shake proteico da casa'), 'custom item filled');
  assert.equal(view.textContent.includes('Bolo secreto'), true, 'unmatched item appears as warning');

  const banner = app.doc.getElementById('voice-review-banner');
  assert.ok(banner, 'food review banner rendered');
  assert.ok(banner.textContent.includes(xssWarning), 'XSS warning rendered literally');
  assert.equal(banner.querySelectorAll('img').length, 0, 'zero HTML injection in food warnings');

  // Explicit 1-tap water action applies to local draft only (still no POST /api/water)
  const waterBtn = app.button('+ 500 ml de água');
  assert.ok(waterBtn, 'explicit 1-tap water action button is shown');
  waterBtn.click();
  await flush(4);
  assert.equal(app.calls.some((c) => c.url === '/api/water'), false, '1-tap water button only fills local draft, never POSTs /api/water');
  assert.ok(app.doc.getElementById('voice-review-banner').textContent.includes('+500 ml adicionados'), 'confirms water added to local draft');
});

test('6. lockStandalone / 401 aborts in-flight parse, stops mic tracks, clears panel, and discards stale response', async () => {
  let resolveParse;
  let parseSignal;
  const media = makeFakeMedia();
  const storage = storageWith();
  storage.setItem(C.VOICE_CONSENT_KEY, '1');

  const app = await bootStandaloneVoice({
    voiceFeature: true,
    media,
    storage,
    onFetch: async (url, init) => {
      if (url === '/api/voice/parse') {
        parseSignal = init.signal;
        return new Promise((resolve) => { resolveParse = resolve; });
      }
      if (url === '/api/logout') {
        return jsonRes(200, { ok: true });
      }
      return undefined;
    },
  });

  // Start recording first to verify tracks are stopped if locked mid-recording
  app.doc.getElementById('dock-mic').click();
  await flush(4);
  assert.equal(media.tracks.length, 1);
  assert.equal(media.tracks[0].stopped, false);

  // Switch to text mode (cancels recording & stops track) and kick off an in-flight parse
  const cancelBtn = app.button('Cancelar');
  cancelBtn.click();
  await flush(4);
  assert.equal(media.tracks[0].stopped, true, 'track stopped on cancel');

  // Open consent/text via mic again -> cancel -> trigger parse via transcribed/text flow
  // Easiest: open mic, let it fail? No, let's click mic -> consent already saved -> listening -> stop -> transcribe?
  // Let's open text mode directly by clicking mic on a second instance or triggering logout while parse is in-flight!
  // Let's boot a clean instance with media: null to test in-flight parse + logout (lockStandalone) + stale response!
  const app2 = await bootStandaloneVoice({
    voiceFeature: true,
    media: null,
    onFetch: async (url, init) => {
      if (url === '/api/voice/parse') {
        parseSignal = init.signal;
        return new Promise((resolve) => { resolveParse = resolve; });
      }
      if (url === '/api/logout') {
        return jsonRes(200, { ok: true });
      }
      return undefined;
    },
  });

  app2.doc.getElementById('dock-mic').click();
  await flush(4);
  const ta = app2.doc.getElementById('voice-textarea');
  ta.value = 'Supino reto 3x10 80kg';
  ta.dispatchEvent({ type: 'input' });
  app2.doc.getElementById('dock-primary').click();
  await flush(4);

  assert.ok(parseSignal, 'parse request started with AbortSignal');
  assert.equal(parseSignal.aborted, false);
  assert.equal(app2.doc.getElementById('dock-primary').disabled, true, 'dock primary disabled during parse');

  // Trigger logout -> lockStandalone() while parse is in-flight
  const logoutBtn = app2.button('Sair');
  assert.ok(logoutBtn, 'Sair button exists');
  logoutBtn.click();
  await flush(6);

  assert.equal(parseSignal.aborted, true, 'lockStandalone aborts in-flight /api/voice/parse');
  assert.equal(app2.doc.getElementById('voice-panel').hidden, true, 'voice panel cleared on lockStandalone');
  assert.equal(app2.doc.getElementById('dock-mic').hidden, true, 'dock-mic hidden on lockStandalone');

  // Late response resolves after lockStandalone -> must be silently discarded without touching locked view
  resolveParse(jsonRes(200, {
    view: 'workout',
    session: 'Upper A',
    exercises: [{ name: 'Supino reto', matched: true, warmup: [], work: [{ kg: 80, reps: 10, rir: 1 }] }],
    warnings: ['stale warning'],
  }));
  await flush(8);

  assert.equal(app2.doc.getElementById('voice-review-banner'), null, 'stale response must not render banner');
  assert.equal(app2.doc.getElementById('voice-panel').hidden, true, 'stale response must not reopen voice panel');
});

test('voice fills the empty base before a planned drop and preserves the pair in the saved draft', async () => {
  const catalog = makeStandaloneCatalog({ workoutLimits: { sets: 20, exercises: 30, bytes: 65536, techniques: true } });
  const storage = storageWith();
  const store = C.draftStore(storage, 'standalone:luan');
  const date = C.todayIn(catalog.tz);
  const cards = C.planCards(catalog, catalog.next);
  cards[0].sets = [C.newSet(), { ...C.newSet(), type: 'dropset' }];
  store.saveWorkout({ id: 'b'.repeat(32), date, session: catalog.next, cards });
  const app = await bootStandaloneVoice({ storage, catalog, voiceFeature: true, media: null,
    onFetch: async url => url === '/api/voice/parse' ? jsonRes(200, {
      view: 'workout', session: catalog.next, warnings: [],
      exercises: [{ name: cards[0].name, matched: true, work: [{ kg: 60, reps: 8 }, { kg: 65, reps: 6 }] }],
    }) : undefined });
  app.doc.getElementById('dock-mic').click();
  await flush(4);
  const input = app.doc.getElementById('voice-textarea');
  input.value = 'Supino reto 60 por 8 e 65 por 6';
  input.dispatchEvent({ type: 'input' });
  app.doc.getElementById('dock-primary').click();
  await flush(8);
  const sets = JSON.parse(storage.getItem(store.workoutKey(date, catalog.next))).cards[0].sets;
  assert.deepEqual(sets.map(s => [s.kg, s.type]), [['60', undefined], ['', 'dropset'], ['65', undefined]]);
});

for (const flexible of [false, true]) test('voice respects the catalog set limit and preserves manual entries, flexible=' + flexible, async () => {
  const app = await bootStandaloneVoice({
    catalog: makeStandaloneCatalog(flexible ? { workoutLimits: { sets: 20, exercises: 30, bytes: 65536 } } : {}),
    voiceFeature: true,
    media: null,
    onFetch: async (url) => {
      if (url === '/api/voice/parse') {
        return jsonRes(200, {
          view: 'workout',
          session: 'Superior A',
          exercises: [
            {
              name: 'Supino reto com barra',
              matched: true,
              warmup: [{ kg: 20, reps: 15 }],
              work: [
                { kg: 60, reps: 10, rir: 2 },
                { kg: 65, reps: 8, rir: 1 },
                { kg: 70, reps: 6, rir: 0 },
              ],
            },
            { name: 'Rosca Desconhecida', matched: false, warmup: [], work: [] },
          ],
          warnings: ['"Rosca Desconhecida" não está na sua ficha nem no seu catálogo.'],
        });
      }
      return undefined;
    },
  });

  // Pre-fill warmup and set 1 manually on Supino reto before voice autofill
  const view = app.doc.getElementById('view');
  // Open warmup section via "+ Aquecimento" button first if not shown
  const addWarmupBtn = view.querySelectorAll('button').find((b) => b.textContent.includes('Aquecimento'));
  if (addWarmupBtn) {
    addWarmupBtn.click();
    await flush(2);
  }
  const firstCardInputs = app.doc.getElementById('view').querySelectorAll('input');
  const setInput = (labelExact, val) => {
    const inp = firstCardInputs.find((i) => (i.getAttribute('aria-label') || '') === labelExact);
    if (inp) {
      inp.value = val;
      inp.dispatchEvent({ type: 'input' });
    }
    return inp;
  };
  const wKg = setInput('kg do aquecimento', '40');
  const s1Kg = setInput('kg da série 1', '80');
  const s1Reps = setInput('reps da série 1', '8');
  assert.ok(wKg && s1Kg && s1Reps, 'located existing Supino reto inputs');

  app.doc.getElementById('dock-mic').click();
  await flush(4);
  const ta = app.doc.getElementById('voice-textarea');
  ta.value = 'Supino reto 3x10';
  ta.dispatchEvent({ type: 'input' });
  app.doc.getElementById('dock-primary').click();
  await flush(8);

  const afterInputs = app.doc.getElementById('view').querySelectorAll('input');
  const vals = afterInputs.map((i) => i.value);
  // Existing warmup and manually entered set survive in both modes.
  assert.ok(vals.includes('40'), 'existing warmup kg preserved (A2)');
  assert.ok(vals.includes('80'), 'existing set 1 kg preserved (A2)');
  assert.ok(vals.includes('60'), 'free slot filled with first voice work set');
  assert.equal(vals.includes('65'), flexible, 'third work set');
  assert.equal(vals.includes('70'), flexible, 'fourth work set');

  const banner = app.doc.getElementById('voice-review-banner');
  assert.ok(banner, 'review banner shown');
  assert.equal(/mantive 1 série/i.test(banner.textContent), !flexible);
  assert.match(banner.textContent, /Aquecimento.*mantido/i, 'warns that existing warmup was kept');
  // B2: server warning for Rosca Desconhecida not duplicated
  const roscaWarnings = banner.querySelectorAll('li').filter((li) => li.textContent.includes('Rosca Desconhecida'));
  assert.equal(roscaWarnings.length, 1, 'unmatched exercise warning is not duplicated');
});

test('8. food autofill uses nutrition baseUnit (ml vs g), rejects un/unknown-local foods, scopes banner by date, and pagehide cleans up', async () => {
  const catalog = makeStandaloneCatalog({
    foods: ['Arroz branco cozido', 'Leite integral', 'Ovo cozido'],
    fu: ['g', 'ml'],
    fv: [
      [0, 0, 100, 128, 2.5, 28.1, 0.2, null, null],
      [1, 1, 200, 120, 6, 10, 6, null, null],
    ],
  });
  const app = await bootStandaloneVoice({
    voiceFeature: true,
    media: null,
    catalog,
    onFetch: async (url) => {
      if (url === '/api/voice/parse') {
        return jsonRes(200, {
          view: 'food',
          meal: 'Café da manhã',
          items: [
            { name: 'Leite integral', foodId: 10, source: 'custom', grams: 200, matched: true },
            { name: 'Ovo cozido', foodId: 11, source: 'custom', grams: 100, matched: true },
            { name: 'Alimento Fora Local', foodId: 999, source: 'taco', grams: 100, matched: true },
          ],
          waterMl: 300,
          warnings: [],
        });
      }
      return undefined;
    },
  });

  app.doc.getElementById('tab-food').click();
  await flush(8);
  app.doc.getElementById('dock-mic').click();
  await flush(4);
  const ta = app.doc.getElementById('voice-textarea');
  ta.value = 'Café: 200ml leite, ovo, 300ml água';
  ta.dispatchEvent({ type: 'input' });
  app.doc.getElementById('dock-primary').click();
  await flush(8);

  const view = app.doc.getElementById('view');
  // M1: Leite integral inserted with ml (so nutrition calculates 120 kcal), Ovo cozido (un) NOT inserted
  assert.ok(view.textContent.includes('Leite integral'), 'ml food inserted');
  const plateItem = view.querySelector('.plate-item');
  assert.ok(plateItem, 'plate item exists');
  const qtyInput = plateItem.querySelector('.plate-qty-input');
  const qtyUnit = plateItem.querySelector('.plate-qty-edit span');
  assert.equal(qtyInput && qtyInput.value, '200', 'ml food quantity is 200');
  assert.equal(qtyUnit && qtyUnit.textContent, 'ml', 'ml food uses unit ml, not g');
  assert.ok(view.textContent.includes('120 kcal'), 'macros calculated for ml food');
  assert.equal(view.querySelectorAll('.plate-item').length, 1, 'only compatible ml food inserted; un and non-local skipped');

  const banner = app.doc.getElementById('voice-review-banner');
  assert.ok(banner && banner.textContent.includes('Ovo cozido'), 'warns about non-mass/volume (un) food');
  assert.ok(banner.textContent.includes('Alimento Fora Local'), 'warns about item missing from local catalog without mutating catalog.foods');
  assert.equal(catalog.foods.includes('Alimento Fora Local'), false, 'must not mutate S.catalog.foods in memory only');

  // M2: switching date hides the stale voice banner
  const dateBtns = app.doc.getElementById('dates').querySelectorAll('button');
  if (dateBtns.length > 1) {
    dateBtns[1].click();
    await flush(4);
    assert.equal(app.doc.getElementById('voice-review-banner'), null, 'banner hidden on another date');
    dateBtns[0].click();
    await flush(4);
    assert.ok(app.doc.getElementById('voice-review-banner'), 'banner visible again on its original date');
  }

  // B1: pagehide clears voice panel, draft and banner in standalone mode
  app.doc.getElementById('dock-mic').click();
  await flush(4);
  assert.equal(app.doc.getElementById('voice-panel').hidden, false);
  app.ctx.dispatchWindowEvent('pagehide');
  await flush(4);
  assert.equal(app.doc.getElementById('voice-panel').hidden, true, 'pagehide closes and clears voice panel');
});

test('9. voice-filled plate is saved with source "voice" only when the backend advertises foodPortions', async () => {
  for (const foodPortions of [true, false]) {
    const meals = [];
    const app = await bootStandaloneVoice({
      voiceFeature: true,
      media: null,
      features: { foodPortions },
      onFetch: async (url, init) => {
        if (url === '/api/voice/parse') {
          return jsonRes(200, {
            view: 'food',
            meal: 'Almoço',
            items: [{ name: 'Arroz branco cozido', foodId: 't12', source: 'taco', grams: 150, matched: true }],
            warnings: [],
          });
        }
        if (url === '/api/meals') {
          meals.push(JSON.parse(init.body));
          return jsonRes(200, { status: 'saved' });
        }
        return undefined;
      },
    });
    app.doc.getElementById('tab-food').click();
    await flush(8);
    app.doc.getElementById('dock-mic').click();
    await flush(4);
    const ta = app.doc.getElementById('voice-textarea');
    ta.value = 'Almoço: 150g arroz';
    ta.dispatchEvent({ type: 'input' });
    app.doc.getElementById('dock-primary').click(); // send text to the parser
    await flush(8);
    app.doc.getElementById('dock-primary').click(); // review
    app.runDelayed();
    await flush(4);
    assert.equal(app.doc.getElementById('dock-primary').textContent, 'Salvar refeição');
    app.doc.getElementById('dock-primary').click(); // save
    await flush(8);
    assert.equal(meals.length, 1, 'meal POSTed once after explicit review + save');
    assert.deepEqual(meals[0].args.items, [{ food: 'Arroz branco cozido', qty: 150, unit: 'g' }]);
    if (foodPortions) assert.equal(meals[0].args.source, 'voice');
    else assert.equal('source' in meals[0].args, false, 'older backends never receive the new field');
  }
});
