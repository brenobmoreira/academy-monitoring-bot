'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MOTION_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'motion.js'), 'utf8');
const SHARE_CARD_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'share-card.js'), 'utf8');
const PHASE6_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase6-ui.js'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');

function makeDomEnv(opts) {
  const o = opts || {};
  const animations = [];

  class FakeClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    sync() { this.el._className = [...this.set].join(' '); }
    add(...cls) { cls.forEach((c) => c && this.set.add(c)); this.sync(); }
    remove(...cls) { cls.forEach((c) => this.set.delete(c)); this.sync(); }
    contains(c) { return this.set.has(c); }
    setFromString(str) {
      this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
      this.el._className = [...this.set].join(' ');
    }
  }

  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.nodeType = 1;
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.listeners = {};
      this.style = { cssText: '' };
      this._className = '';
      this.classList = new FakeClassList(this);
      this._textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.offsetWidth = 100;
    }
    get className() { return this._className; }
    set className(v) { this.classList.setFromString(v); }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get textContent() {
      if (!this.children.length) return this._textContent;
      return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    }
    set textContent(v) {
      this._textContent = String(v === null || v === undefined ? '' : v);
      this.children = [];
    }
    get innerHTML() { return this._innerHTML || ''; }
    set innerHTML(_v) { throw new Error('innerHTML is forbidden (XSS rule)'); }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'class') this.className = v;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(child) {
      if (child && typeof child === 'object') {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
      }
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentNode = null;
      }
      return child;
    }
    addEventListener(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
    }
    removeEventListener(type, fn) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
    }
    dispatchEvent(ev) {
      const e = Object.assign({ target: this, currentTarget: this, preventDefault() {} }, ev);
      const list = (this.listeners[e.type] || []).slice();
      list.forEach((fn) => fn(e));
    }
    click() {
      this.dispatchEvent({ type: 'click' });
    }
    focus() {
      doc.activeElement = this;
    }
    getBoundingClientRect() {
      return { left: 10, top: 20, right: 110, bottom: 70, width: 100, height: 50 };
    }
    cloneNode() {
      const clone = new FakeEl(this.tagName);
      clone.className = this.className;
      clone.attrs = Object.assign({}, this.attrs);
      clone._textContent = this._textContent;
      return clone;
    }
    closest(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      let cur = this;
      while (cur) {
        if (cls && cur.classList && cur.classList.contains(cls)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const matchOne = (el, s) => {
        if (s.startsWith('#')) return el.id === s.slice(1);
        if (s.startsWith('.')) return el.classList.contains(s.slice(1));
        if (s === '[id]') return !!el.id;
        return el.tagName.toLowerCase() === s.toLowerCase();
      };
      const walk = (node) => {
        for (const c of node.children) {
          if (!c || typeof c !== 'object') continue;
          if (parts.some((p) => matchOne(c, p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', font: '', textAlign: 'left', textBaseline: 'alphabetic',
        fillRect() {}, beginPath() {}, arc() {}, stroke() {}, fill() {}, save() {}, restore() {},
        moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, fillText() {},
        measureText(t) { return { width: String(t || '').length * 10 }; },
        createRadialGradient() { return { addColorStop() {} }; },
      };
    }
    animate(frames, options) {
      const anim = {
        frames,
        options,
        onfinish: null,
        oncancel: null,
        cancelled: false,
        cancel() { this.cancelled = true; if (this.oncancel) this.oncancel(); },
        finish() { if (this.onfinish) this.onfinish(); },
      };
      animations.push({ el: this, anim });
      return anim;
    }
  }

  const docEl = new FakeEl('html');
  if (o.motionOff) docEl.setAttribute('data-motion', 'off');
  const body = new FakeEl('body');
  const doc = {
    documentElement: docEl,
    body,
    activeElement: null,
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (t) => String(t),
    getElementById: (id) => body.querySelector('#' + id),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const timers = [];
  let nextTimerId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
  };

  const sandbox = {
    window: null,
    document: doc,
    Element: FakeEl,
    pageXOffset: 0,
    pageYOffset: 0,
    matchMedia: () => ({ matches: !!o.reducedMotion }),
    getComputedStyle: () => ({
      backgroundColor: '#ffffff',
      getPropertyValue: () => '',
    }),
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    navigator: {
      clipboard: {
        writeText: () => Promise.resolve(),
      },
    },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    Blob,
    Promise,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Error,
    JSON,
    Intl,
    isFinite,
    parseFloat,
    encodeURIComponent,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(MOTION_SRC, ctx, { filename: 'motion.js' });
  if (o.loadShareCard) vm.runInContext(SHARE_CARD_SRC, ctx, { filename: 'share-card.js' });
  if (o.loadPhase6) vm.runInContext(PHASE6_SRC, ctx, { filename: 'phase6-ui.js' });

  return {
    ctx,
    doc,
    body,
    docEl,
    FakeEl,
    animations,
    timers,
    flushTimers() {
      const pending = timers.splice(0, timers.length);
      for (const t of pending) {
        if (!t.cleared) t.fn();
      }
    },
  };
}

test('1. ghost, out, and handoff use ease-out (zero ease-in on exits)', () => {
  const env = makeDomEnv();
  const M = env.ctx.ShapeMotion;
  assert.equal(M.enabled(), true);

  // Trigger ghost via leave()
  const container = env.doc.createElement('div');
  const card = env.doc.createElement('div');
  container.appendChild(card);
  env.body.appendChild(container);
  M.leave(card, container);

  const ghostAnim = env.animations.find((a) => a.el.getAttribute('aria-hidden') === 'true');
  assert.ok(ghostAnim, 'expected ghost animation');
  assert.equal(ghostAnim.anim.options.easing, 'cubic-bezier(0.2, 0.8, 0.2, 1)');
  assert.ok(ghostAnim.anim.options.duration <= 180, 'ghost exit duration must be <= 180ms');

  // Trigger out()
  const sheet = env.doc.createElement('div');
  sheet.className = 'sheet';
  let doneCalled = false;
  assert.equal(M.out(sheet, () => { doneCalled = true; }), true);
  const outAnim = env.animations.find((a) => a.el === sheet);
  assert.ok(outAnim, 'expected out animation');
  assert.equal(outAnim.anim.options.easing, 'cubic-bezier(0.2, 0.8, 0.2, 1)');
  assert.ok(outAnim.anim.options.duration <= 180);
  outAnim.anim.finish();
  assert.equal(doneCalled, true);

  // Trigger handoff()
  const panel = env.doc.createElement('div');
  const hAnim = M.handoff(panel);
  assert.ok(hAnim);
  assert.equal(hAnim.options.easing, 'cubic-bezier(0.2, 0.8, 0.2, 1)');
});

test('2. ShapeMotion.toast: max 2 stack, auto-dismiss, swipe-to-dismiss, action button, XSS safety, clearToasts, data-motion=off', () => {
  const env = makeDomEnv();
  const M = env.ctx.ShapeMotion;

  // XSS payload must stay literal textContent, never innerHTML
  const xssPayload = '<img src=x onerror=alert(1)>';
  const t1 = M.toast(xssPayload, { duration: 3000 });
  assert.ok(t1 && t1.el);
  assert.equal(t1.el.getAttribute('role'), 'status');
  assert.equal(t1.el.getAttribute('aria-live'), 'polite');
  assert.equal(t1.el.querySelector('.st-toast-text').textContent, xssPayload);
  assert.equal(t1.el.getAttribute('data-stack-pos'), '0');

  // Second toast stacks in front, pushing first to pos 1
  const t2 = M.toast('Segundo aviso', { duration: 3000 });
  assert.equal(t2.el.getAttribute('data-stack-pos'), '0');
  assert.equal(t1.el.getAttribute('data-stack-pos'), '1');

  // Third toast evicts oldest -> max 2 in DOM
  let actionClicked = 0;
  const t3 = M.toast('Terceiro aviso', {
    duration: 2500,
    actionLabel: 'Desfazer',
    onAction: () => { actionClicked += 1; },
  });
  const vp = env.doc.getElementById('st-viewport');
  assert.equal(vp.children.length, 2, 'must stack at most 2 toasts');
  assert.equal(t1.el.parentNode, null, 'oldest toast evicted');
  assert.equal(t2.el.getAttribute('data-stack-pos'), '1');
  assert.equal(t3.el.getAttribute('data-stack-pos'), '0');

  // Action button works and triggers dismiss
  const actionBtn = t3.el.querySelector('.st-toast-action');
  assert.ok(actionBtn);
  assert.equal(actionBtn.textContent, 'Desfazer');
  actionBtn.click();
  assert.equal(actionClicked, 1);
  // Finish exit animation for t3
  const t3Exit = env.animations.filter((a) => a.el === t3.el).pop();
  t3Exit.anim.finish();
  assert.equal(t3.el.parentNode, null);
  assert.equal(t2.el.getAttribute('data-stack-pos'), '0');

  // Swipe-to-dismiss on t2
  t2.el.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 100, clientY: 500 });
  t2.el.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 180, clientY: 500 });
  t2.el.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 180, clientY: 500 });
  const t2Exit = env.animations.filter((a) => a.el === t2.el).pop();
  t2Exit.anim.finish();
  assert.equal(t2.el.parentNode, null);

  // Auto-dismiss + clearToasts() for logout account isolation
  M.toast('Conta A', { duration: 1500 });
  M.toast('Conta A 2', { duration: 1500 });
  assert.equal(env.doc.getElementById('st-viewport').children.length, 2);
  M.clearToasts();
  assert.equal(env.doc.getElementById('st-viewport'), null, 'clearToasts removes viewport and all toasts');

  // Auto-dismiss timer fires cleanly
  const tAuto = M.toast('Auto fecha', { duration: 1000 });
  assert.ok(tAuto.el.parentNode);
  env.flushTimers();
  const autoExit = env.animations.filter((a) => a.el === tAuto.el).pop();
  autoExit.anim.finish();
  assert.equal(tAuto.el.parentNode, null);

  // data-motion="off": still renders toast, dismisses synchronously without WAAPI animation
  const envOff = makeDomEnv({ motionOff: true });
  const MOff = envOff.ctx.ShapeMotion;
  assert.equal(MOff.enabled(), false);
  const tOff = MOff.toast('Sem movimento', { duration: 500 });
  assert.ok(tOff && tOff.el.parentNode);
  assert.equal(envOff.animations.length, 0);
  envOff.flushTimers();
  assert.equal(tOff.el.parentNode, null, 'dismisses synchronously when data-motion=off');
});

test('3. ShapeMotion.attachSheetDrag: elastic upward resistance, snap-back, distance/velocity close, and detach()', () => {
  const env = makeDomEnv();
  const M = env.ctx.ShapeMotion;
  const sheet = env.doc.createElement('div');
  const handle = env.doc.createElement('div');
  let closed = 0;
  const detach = M.attachSheetDrag(sheet, handle, () => { closed += 1; });

  // Pull upward: elastic resistance (rawDy * 0.18)
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientY: 200, timeStamp: 100 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 1, clientY: 100, timeStamp: 120 });
  assert.equal(sheet.style.transform, 'translateY(-18.0px)');
  handle.dispatchEvent({ type: 'pointerup', pointerId: 1, clientY: 100, timeStamp: 150 });
  assert.equal(closed, 0, 'upward pull must not close');
  assert.equal(sheet.style.transform, '');
  assert.match(sheet.style.transition, /cubic-bezier\(0\.32, 0\.72, 0, 1\)/);

  // Pull downward below threshold (slow) -> snaps back without closing
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 2, clientY: 200, timeStamp: 1000 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 2, clientY: 250, timeStamp: 1300 });
  assert.equal(sheet.style.transform, 'translateY(50.0px)');
  handle.dispatchEvent({ type: 'pointerup', pointerId: 2, clientY: 250, timeStamp: 1400 });
  assert.equal(closed, 0, 'slow drag <= 80px must snap back');
  assert.equal(sheet.style.transform, '');

  // Pull downward above distance threshold (> 80px) -> closes
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 3, clientY: 200, timeStamp: 2000 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 3, clientY: 310, timeStamp: 2400 });
  handle.dispatchEvent({ type: 'pointerup', pointerId: 3, clientY: 310, timeStamp: 2500 });
  assert.equal(closed, 1, 'drag > 80px must close');

  // Fast downward flick (dy = 50px in 50ms -> v = 1.0 > 0.45) -> closes
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 4, clientY: 200, timeStamp: 3000 });
  handle.dispatchEvent({ type: 'pointerup', pointerId: 4, clientY: 250, timeStamp: 3050 });
  assert.equal(closed, 2, 'fast flick > 0.45 px/ms must close');

  // detach() removes listeners cleanly
  detach();
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 5, clientY: 200, timeStamp: 4000 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 5, clientY: 350, timeStamp: 4050 });
  handle.dispatchEvent({ type: 'pointerup', pointerId: 5, clientY: 350, timeStamp: 4100 });
  assert.equal(closed, 2, 'detach() must remove all pointer listeners');
  assert.equal(sheet.style.transform, '');
});

test('4. ShapeMotion.flashCopied preserves focus, mount, and textContent, and respects data-motion=off', () => {
  const env = makeDomEnv();
  const M = env.ctx.ShapeMotion;
  const btn = env.doc.createElement('button');
  btn.textContent = 'Copiar URL';
  env.body.appendChild(btn);
  btn.focus();

  M.flashCopied(btn);
  assert.equal(btn.classList.contains('is-copied-flash'), true);
  assert.equal(btn.textContent, 'Copiar URL');
  assert.equal(env.doc.activeElement, btn);
  assert.equal(btn.parentNode, env.body);

  env.flushTimers();
  assert.equal(btn.classList.contains('is-copied-flash'), false);

  const envOff = makeDomEnv({ motionOff: true });
  const btnOff = envOff.doc.createElement('button');
  envOff.ctx.ShapeMotion.flashCopied(btnOff);
  assert.equal(btnOff.classList.contains('is-copied-flash'), false);
});

test('5. Segmented controls data-active-idx and .sc-grip in share-card.js and phase6-ui.js', async () => {
  // Share Card modal
  const env = makeDomEnv({ loadShareCard: true });
  const SC = env.ctx.ShapeShareCard;
  const model = SC.buildWorkoutCardModel({
    session: 'Upper A',
    date: '2026-10-16',
    validSets: 12,
    exercisesCount: 4,
    muscleGroups: ['Peito', 'Costas'],
  });
  SC.openShareModal(model, { format: 'story', theme: 'dark' });

  const modal = env.doc.getElementById('share-card-modal');
  assert.ok(modal, 'share modal opened');
  const grip = modal.querySelector('.sc-grip');
  assert.ok(grip, 'share modal has .sc-grip handle');

  const groups = modal.querySelectorAll('.sc-toggle-group');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].getAttribute('data-active-idx'), '0');
  assert.equal(groups[1].getAttribute('data-active-idx'), '0');

  env.doc.getElementById('sc-fmt-feed').click();
  assert.equal(groups[0].getAttribute('data-active-idx'), '1');
  env.doc.getElementById('sc-theme-light').click();
  assert.equal(groups[1].getAttribute('data-active-idx'), '1');

  // Dragging .sc-grip downward closes modal
  grip.dispatchEvent({ type: 'pointerdown', pointerId: 7, clientY: 100, timeStamp: 10 });
  grip.dispatchEvent({ type: 'pointerup', pointerId: 7, clientY: 220, timeStamp: 80 });
  assert.equal(SC.isOpen(), false, 'dragging .sc-grip closes share modal');

  // Phase 6 AI scope segmented control + copy flash/toast
  const env6 = makeDomEnv({ loadPhase6: true });
  const S = { screen: 'profile', catalog: { today: '2026-10-16' } };
  const h = (tag, attrs, ...kids) => {
    const el = env6.doc.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    kids.flat().forEach((c) => {
      if (c !== null && c !== undefined && c !== false) el.appendChild(c);
    });
    return el;
  };
  let sectionHost = env6.doc.createElement('div');
  env6.body.appendChild(sectionHost);
  const p6 = env6.ctx.ShapePhase6UI.create({
    h,
    S,
    els: { view: sectionHost },
    hasFeature: () => true,
    getAccount: () => 'luan',
    getSessionGen: () => 1,
    standaloneRequest: () => Promise.resolve({ tokens: [], mcpPath: '/mcp', maxActive: 10 }),
    standAuthFailure: () => false,
    renderProfile: () => {
      const node = p6.renderAiConnectSection();
      sectionHost.children = [];
      if (node) sectionHost.appendChild(node);
    },
  });
  p6.onEnterProfile();
  const initial = p6.renderAiConnectSection();
  sectionHost.appendChild(initial);
  await Promise.resolve();
  await Promise.resolve();

  // Open "+ Gerar chave" form
  const newBtn = env6.doc.getElementById('p6-ai-new-btn');
  assert.ok(newBtn);
  newBtn.click();

  const scopeGroup = sectionHost.querySelector('.p6-ai-scope-group');
  assert.ok(scopeGroup, 'scope group rendered');
  assert.equal(scopeGroup.getAttribute('data-active-idx'), '0');

  env6.doc.getElementById('p6-ai-scope-write').click();
  assert.equal(scopeGroup.getAttribute('data-active-idx'), '1');
  assert.equal(env6.doc.getElementById('p6-ai-scope-write').getAttribute('aria-pressed'), 'true');
  assert.equal(env6.doc.getElementById('p6-ai-scope-read').getAttribute('aria-pressed'), 'false');

  env6.doc.getElementById('p6-ai-scope-read').click();
  assert.equal(scopeGroup.getAttribute('data-active-idx'), '0');

  // Copy URL flashes button and shows toast without mutating button text
  const copyUrlBtn = env6.doc.getElementById('p6-ai-copy-url');
  copyUrlBtn.focus();
  copyUrlBtn.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(copyUrlBtn.textContent, 'Copiar URL');
  assert.equal(copyUrlBtn.classList.contains('is-copied-flash'), true);
  assert.equal(env6.doc.activeElement, copyUrlBtn);
  const toastVp = env6.doc.getElementById('st-viewport');
  assert.ok(toastVp && toastVp.children.length === 1, 'toast shown on MCP URL copy');
});

test('6. CSS rules cover Emil Craft tokens, sliding indicators, Family Tray, Sonner a11y, and data-motion=off', () => {
  assert.match(CSS_SRC, /:root\[data-motion="off"\]\s*\*/);
  assert.match(CSS_SRC, /\.sc-toggle-group::before,\s*\.p6-ai-scope-group::before\s*\{[\s\S]*?transition:\s*transform 220ms var\(--ease-drawer\)/);
  assert.match(CSS_SRC, /@keyframes copied-swap[\s\S]*?filter:\s*blur\(2px\)/);
  assert.match(CSS_SRC, /@keyframes family-tray-in/);
  assert.match(CSS_SRC, /\.p6-footer-options,[\s\S]*?\.p6-tpl-detail,[\s\S]*?\.p6-ai-form\s*\{[\s\S]*?animation:\s*family-tray-in 200ms var\(--ease-drawer\)/);
  assert.match(CSS_SRC, /\.st-toast-action\s*\{[\s\S]*?min-height:\s*44px/);
  assert.match(CSS_SRC, /\.st-toast-action:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--accent\)/);
});

test('7. Review fixes: .sc-modal desktop centering, leaving toast cleanup/action guard, inert modal exit, pointer capture & grip/flashCopied', () => {
  // 1) .sc-modal desktop centering without transform: translate(-50%, -50%)
  const desktopModalMatch = /@media\s*\(min-width:\s*560px\)\s*\{\s*\.sc-modal\s*\{([\s\S]*?)\}\s*\}/.exec(CSS_SRC);
  assert.ok(desktopModalMatch, 'expected desktop .sc-modal rule');
  const desktopModalBody = desktopModalMatch[1];
  assert.match(desktopModalBody, /\binset:\s*0\b/);
  assert.match(desktopModalBody, /\bmargin:\s*auto\b/);
  assert.match(desktopModalBody, /\bheight:\s*fit-content\b/);
  assert.match(desktopModalBody, /\bmax-height:\s*calc\(100%\s*-\s*32px\)/);
  assert.doesNotMatch(desktopModalBody, /translate\(-50%,\s*-50%\)/);

  const modalInMatch = /@keyframes\s+sc-modal-in\s*\{([\s\S]*?)\n\}/.exec(CSS_SRC);
  assert.ok(modalInMatch, 'expected @keyframes sc-modal-in');
  assert.doesNotMatch(modalInMatch[1], /translate\(-50%,\s*-50%\)/);
  assert.match(modalInMatch[1], /scale\(0\.95\)/);
  assert.match(modalInMatch[1], /transform:\s*none/);

  const sheetInMatch = /@keyframes\s+sc-sheet-in\s*\{([\s\S]*?)\n\}/.exec(CSS_SRC);
  assert.ok(sheetInMatch, 'expected @keyframes sc-sheet-in');
  assert.match(sheetInMatch[1], /translateY\(28px\)/);
  assert.match(sheetInMatch[1], /transform:\s*none/);

  // 2) Toasts: clearToasts removes leaving toasts + cancels exitAnim/timers; dismissed toast blocks onAction; openStandalone clears toasts
  const envToast = makeDomEnv();
  const MToast = envToast.ctx.ShapeMotion;
  let actionCalls = 0;
  const tLeaving = MToast.toast('Conta A', {
    duration: 4000,
    actionLabel: 'Desfazer',
    onAction: () => { actionCalls += 1; },
  });
  const btnAction = tLeaving.el.querySelector('.st-toast-action');
  assert.ok(btnAction);

  // Start animated dismiss (toast is now in leaving state)
  tLeaving.dismiss(false);
  assert.equal(btnAction.disabled, true, 'action button disabled immediately on dismiss');
  assert.equal(tLeaving.el.getAttribute('inert'), '', 'leaving toast gets inert attribute');
  assert.equal(tLeaving.el.inert, true, 'leaving toast sets inert property');

  // Clicking action button during exit animation must NOT invoke onAction
  btnAction.click();
  assert.equal(actionCalls, 0, 'onAction must not fire after dismiss');

  const exitEntry = envToast.animations.filter((a) => a.el === tLeaving.el).pop();
  assert.ok(exitEntry, 'expected leaving exit animation');
  assert.equal(exitEntry.anim.cancelled, false);
  assert.ok(tLeaving.el.parentNode, 'toast still in DOM while animating out');

  // clearToasts() must immediately cancel exitAnim, clear timers, and remove leaving toast + viewport
  MToast.clearToasts();
  assert.equal(exitEntry.anim.cancelled, true, 'clearToasts cancels leaving animation');
  assert.equal(tLeaving.el.parentNode, null, 'clearToasts removes leaving toast from DOM');
  assert.equal(envToast.doc.getElementById('st-viewport'), null, 'clearToasts removes viewport');
  assert.equal(envToast.timers.every((t) => t.cleared), true, 'clearToasts clears all toast timers');

  // Double-click guard on action button
  let doubleCalls = 0;
  const tDouble = MToast.toast('Ação única', {
    duration: 4000,
    actionLabel: 'Ok',
    onAction: () => { doubleCalls += 1; },
  });
  const btnDouble = tDouble.el.querySelector('.st-toast-action');
  btnDouble.click();
  btnDouble.click();
  assert.equal(doubleCalls, 1, 'onAction fires only once even if clicked twice during exit');
  MToast.clearToasts();

  // openStandalone clears toasts on account switch
  const openStandaloneMatch = /function\s+openStandalone\s*\([\s\S]*?\n  \}/.exec(APP_SRC);
  assert.ok(openStandaloneMatch, 'expected openStandalone in app.js');
  assert.match(openStandaloneMatch[0], /if\s*\(snapshot\.account\s*!==\s*account\)\s*\{[\s\S]*?motion\('clearToasts'\)/);

  // 3) Closing #share-card-modal with exit animation marks dialog inert and backdrop aria-hidden immediately
  const envModal = makeDomEnv({ loadShareCard: true });
  const SC = envModal.ctx.ShapeShareCard;
  const model = SC.buildWorkoutCardModel({
    session: 'Upper A',
    date: '2026-10-16',
    validSets: 10,
    exercisesCount: 4,
    muscleGroups: ['Peito'],
  });
  SC.openShareModal(model, { format: 'story', theme: 'dark' });
  const modal = envModal.doc.getElementById('share-card-modal');
  const backdrop = envModal.doc.querySelector('.sc-backdrop');
  assert.ok(modal && backdrop);

  SC.closeShareModal();
  assert.equal(SC.isOpen(), false);
  assert.equal(modal.getAttribute('inert'), '', 'exiting .sc-modal must get inert attribute immediately');
  assert.equal(modal.inert, true, 'exiting .sc-modal must set inert=true immediately');
  assert.equal(backdrop.getAttribute('aria-hidden'), 'true', 'exiting .sc-backdrop must set aria-hidden=true');
  assert.ok(modal.parentNode, 'modal stays mounted until exit animation finishes');

  // Finish exit animations and verify removal
  envModal.animations.filter((a) => a.el === modal || a.el === backdrop).forEach((a) => a.anim.finish());
  assert.equal(modal.parentNode, null);
  assert.equal(backdrop.parentNode, null);

  // 4a) attachSheetDrag detach() releases active pointer capture before resetting state
  const envDrag = makeDomEnv();
  const MDrag = envDrag.ctx.ShapeMotion;
  const sheet = envDrag.doc.createElement('div');
  const handle = envDrag.doc.createElement('div');
  const captured = [];
  const released = [];
  handle.setPointerCapture = (id) => { captured.push(id); };
  handle.releasePointerCapture = (id) => { released.push(id); };

  const detach = MDrag.attachSheetDrag(sheet, handle, () => {});
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 42, clientY: 150, timeStamp: 100 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 42, clientY: 200, timeStamp: 120 });
  assert.deepEqual(captured, [42]);
  assert.equal(sheet.style.transform, 'translateY(50.0px)');

  detach();
  assert.deepEqual(released, [42], 'detach() must release active pointer capture');
  assert.equal(sheet.style.transform, '');
  assert.equal(sheet.style.transition, '');

  // 4b) Enlarged touch area for .sheet-grip and .sc-grip with ::before visual pill
  assert.match(CSS_SRC, /\.sheet-grip\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-height:\s*28px;[\s\S]*?background:\s*transparent;/);
  assert.match(CSS_SRC, /\.sheet-grip::before\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*5px;/);
  assert.match(CSS_SRC, /\.sc-grip\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-height:\s*28px;[\s\S]*?background:\s*transparent;/);
  assert.match(CSS_SRC, /\.sc-grip::before\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*5px;/);

  // 4c) flashCopied WeakMap timer, cancelFlashCopied, and isConnected guard
  const envFlash = makeDomEnv();
  const MFlash = envFlash.ctx.ShapeMotion;
  const btn = envFlash.doc.createElement('button');
  btn.isConnected = true;
  envFlash.body.appendChild(btn);

  MFlash.flashCopied(btn, { duration: 200 });
  assert.equal(btn.classList.contains('is-copied-flash'), true);
  assert.equal(btn._copiedFlashTimer, undefined, 'flashCopied timer stored in WeakMap, not on element');

  MFlash.cancelFlashCopied(btn);
  assert.equal(btn.classList.contains('is-copied-flash'), false);
  assert.equal(envFlash.timers.every((t) => t.cleared), true, 'cancelFlashCopied clears pending timer');

  // Disconnected button before callback fires does not mutate classList
  const btnDetached = envFlash.doc.createElement('button');
  btnDetached.isConnected = true;
  MFlash.flashCopied(btnDetached, { duration: 200 });
  assert.equal(btnDetached.classList.contains('is-copied-flash'), true);
  btnDetached.isConnected = false;
  envFlash.flushTimers();
  assert.equal(btnDetached.classList.contains('is-copied-flash'), true, 'disconnected button skipped in callback');
});
