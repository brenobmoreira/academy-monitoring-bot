'use strict';
/**
 * Slide to confirm (src/slide-confirm.js): fires once at the end, springs back before 90%,
 * keyboard and screen-reader paths, reduced motion, and the inert busy / disabled / offline states.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { FakeDocument, fakeTimers } = require('./app_harness');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'slide-confirm.js'), 'utf8');

function load({ reduced = false } = {}) {
  const doc = new FakeDocument();
  const timers = fakeTimers();
  const listeners = {};
  const ctx = {
    document: doc,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    matchMedia: (q) => ({ matches: reduced && /reduce/.test(q) }),
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'slide-confirm.js' });
  const h = (tag, attrs, ...kids) => {
    const el = doc.createElement(tag);
    Object.keys(attrs || {}).forEach((k) => {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach((c) => { if (c) el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
    return el;
  };
  const fire = (type) => (listeners[type] || []).forEach((fn) => fn({ type }));
  return { SC: ctx.ShapeSlideConfirm, h, doc, timers, fire, listeners };
}

function mount(opts = {}, env = {}) {
  const t = load(env);
  let fired = 0;
  const wrap = t.SC.render(t.h, Object.assign({
    id: 'sc', label: 'Deslize para remover', ariaLabel: 'Remover Breno da liga', doneLabel: 'Removendo…',
    onConfirm: () => { fired += 1; },
  }, opts));
  t.doc.body.appendChild(wrap);
  const track = wrap.querySelector('.slide-confirm');
  const thumb = wrap.querySelector('.slide-confirm-thumb');
  const sr = wrap.querySelector('.slide-confirm-sr');
  track._rect = { width: 300 }; // max travel = 300 - 44 - 8 = 248px
  thumb._rect = { width: 44 };
  const ev = (type, extra = {}) => thumb.dispatchEvent(Object.assign({ type, target: thumb, preventDefault() {} }, extra));
  const key = (k, extra = {}) => ev('keydown', Object.assign({ key: k }, extra));
  const drag = (to) => {
    ev('pointerdown', { clientX: 10, pointerId: 1, button: 0 });
    ev('pointermove', { clientX: 10 + to, pointerId: 1 });
    ev('pointerup', { clientX: 10 + to, pointerId: 1 });
  };
  return Object.assign(t, { wrap, track, thumb, sr, ev, key, drag, fired: () => fired });
}

test('slider semantics: role, value range, label and text', () => {
  const s = mount();
  assert.equal(s.thumb.getAttribute('role'), 'slider');
  assert.equal(s.thumb.getAttribute('id'), 'sc');
  assert.equal(s.thumb.getAttribute('tabindex'), '0');
  assert.equal(s.thumb.getAttribute('aria-label'), 'Remover Breno da liga');
  assert.equal(s.thumb.getAttribute('aria-valuemin'), '0');
  assert.equal(s.thumb.getAttribute('aria-valuemax'), '100');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  assert.equal(s.thumb.getAttribute('aria-valuetext'), 'Deslize para remover');
  assert.equal(s.wrap.querySelector('.slide-confirm-label').textContent, 'Deslize para remover');
  assert.equal(s.wrap.querySelector('.slide-confirm-label').getAttribute('aria-hidden'), 'true');
  assert.equal(s.sr.textContent, 'Confirmar: Remover Breno da liga');
});

test('dragging to the end fires onConfirm once and shows the done state', () => {
  const s = mount();
  s.drag(248);
  assert.equal(s.fired(), 1);
  assert.ok(s.track.classList.contains('is-done'));
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '100');
  assert.equal(s.thumb.getAttribute('aria-valuetext'), 'Removendo…');
  assert.equal(s.thumb.getAttribute('aria-disabled'), 'true');
  assert.equal(s.wrap.querySelector('.slide-confirm-label').textContent, 'Removendo…');
  s.drag(248);
  s.key('End');
  s.sr.click();
  assert.equal(s.fired(), 1, 'never twice');
});

test('a release past 90% confirms; a tap on the thumb does not', () => {
  const s = mount();
  s.ev('pointerdown', { clientX: 10, pointerId: 1, button: 0 });
  s.ev('pointerup', { clientX: 10, pointerId: 1 });
  s.thumb.click();
  assert.equal(s.fired(), 0);
  s.drag(Math.ceil(248 * 0.9));
  assert.equal(s.fired(), 1);
});

test('releasing before the threshold springs back and confirms nothing', () => {
  const s = mount();
  s.ev('pointerdown', { clientX: 10, pointerId: 1, button: 0 });
  s.ev('pointermove', { clientX: 10 + 200, pointerId: 1 });
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '81');
  assert.ok(s.track.classList.contains('is-dragging'));
  s.ev('pointerup', { clientX: 10 + 200, pointerId: 1 });
  assert.equal(s.fired(), 0);
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  assert.ok(s.track.classList.contains('is-returning'), 'springs back with the transition');
  assert.ok(!s.track.classList.contains('is-dragging'));
  s.timers.run(400);
  assert.ok(!s.track.classList.contains('is-returning'));
  s.ev('pointerdown', { clientX: 10, pointerId: 2, button: 0 });
  s.ev('pointermove', { clientX: 10 + 248, pointerId: 2 });
  s.ev('pointercancel', { pointerId: 2 });
  assert.equal(s.fired(), 0, 'a cancelled pointer (scroll took over) never confirms');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
});

test('keyboard to 100% then a tap on the thumb confirms nothing (a tap is not a drag)', () => {
  const s = mount();
  s.key('End');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '100');
  s.ev('pointerdown', { clientX: 10 + 248, pointerId: 1, button: 0 });
  s.ev('pointerup', { clientX: 10 + 248, pointerId: 1 });
  assert.equal(s.fired(), 0);
  assert.match(s.doc.getElementById(s.thumb.getAttribute('aria-describedby')).textContent, /segure Enter/);
});

test('keyboard: arrows and End only move the thumb (up to 100%), Enter at 100% confirms', () => {
  const s = mount();
  assert.match(s.thumb.getAttribute('aria-describedby'), /-hint$/);
  assert.match(s.doc.getElementById(s.thumb.getAttribute('aria-describedby')).textContent, /pressione Enter/);
  s.key('ArrowRight');
  s.key('ArrowRight');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '50');
  assert.match(s.thumb.getAttribute('aria-valuetext'), /50%/);
  s.key('Home');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  s.key('ArrowUp');
  s.key('Escape');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight'].forEach((k) => s.key(k));
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '100', 'capped at 100%');
  assert.equal(s.fired(), 0, 'arrows never confirm');
  s.key('Enter', { repeat: true });
  assert.equal(s.fired(), 0, 'auto-repeat never confirms');
  s.key('Enter');
  assert.equal(s.fired(), 1);

  const e = mount();
  e.key('End');
  assert.equal(e.thumb.getAttribute('aria-valuenow'), '100');
  assert.match(e.thumb.getAttribute('aria-valuetext'), /Pressione Enter/);
  assert.equal(e.fired(), 0, 'End alone never confirms');
  e.key(' ');
  assert.equal(e.fired(), 1, 'Space at 100% confirms too');

  const pg = mount();
  pg.key('PageUp');
  pg.key('PageDown');
  assert.equal(pg.thumb.getAttribute('aria-valuenow'), '0', 'PageUp/PageDown do nothing');
  assert.equal(pg.fired(), 0);
});

test('keyboard: Enter or Space confirm only when held', () => {
  const s = mount();
  s.key('Enter');
  assert.ok(s.track.classList.contains('is-holding'));
  s.timers.run(300);
  s.ev('keyup', { key: 'Enter' });
  s.timers.run(1000);
  assert.equal(s.fired(), 0, 'released early');
  assert.ok(!s.track.classList.contains('is-holding'));
  s.key(' ');
  s.key(' ', { repeat: true });
  s.timers.run(700);
  assert.equal(s.fired(), 1);
  assert.ok(s.track.classList.contains('is-done'));
});

test('screen readers confirm through the labelled fallback button', () => {
  const s = mount();
  assert.equal(s.sr.getAttribute('type'), 'button');
  s.sr.click();
  assert.equal(s.fired(), 1);
  assert.equal(s.sr.disabled, true);
});

test('reduced motion: no spring and no hold animation, states are instant', () => {
  const s = mount({}, { reduced: true });
  s.ev('pointerdown', { clientX: 10, pointerId: 1, button: 0 });
  s.ev('pointermove', { clientX: 110, pointerId: 1 });
  s.ev('pointerup', { clientX: 110, pointerId: 1 });
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  assert.ok(!s.track.classList.contains('is-returning'));
  s.key('Enter');
  assert.ok(!s.track.classList.contains('is-holding'));
  s.timers.run(700);
  assert.equal(s.fired(), 1, 'holding still confirms');
});

for (const [state, opts, text] of [
  ['disabled', { disabled: true }, 'Deslize para remover'],
  ['offline', { offline: true }, 'Sem conexão'],
  ['busy', { busy: true, busyLabel: 'Removendo…' }, 'Removendo…'],
]) {
  test(`${state}: inert to pointer, keyboard and the fallback button`, () => {
    const s = mount(opts);
    assert.equal(s.thumb.getAttribute('aria-disabled'), 'true');
    assert.equal(s.sr.disabled, true);
    assert.equal(s.wrap.querySelector('.slide-confirm-label').textContent, text);
    s.drag(248);
    s.key('End');
    s.key('Enter');
    s.timers.run(1000);
    s.sr.click();
    assert.equal(s.fired(), 0);
    if (state === 'busy') {
      assert.ok(s.track.classList.contains('is-busy'));
      assert.equal(s.thumb.getAttribute('aria-valuenow'), '100');
      assert.equal(s.thumb.getAttribute('aria-busy'), 'true');
    } else {
      assert.ok(s.track.classList.contains(`is-${state}`));
    }
  });
}

test('labels are text only, never parsed as markup', () => {
  const s = mount({ ariaLabel: '<img src=x onerror=alert(1)>' });
  assert.equal(s.wrap.querySelectorAll('img').length, 0);
  assert.equal(s.thumb.getAttribute('aria-label'), '<img src=x onerror=alert(1)>');
  assert.doesNotMatch(SRC, /innerHTML|insertAdjacentHTML/);
});

test('touch-action none lives on the thumb only', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const rule = (sel) => (css.match(new RegExp(sel.replace(/[.]/g, '\\.') + '\\s*\\{([^}]*)\\}')) || [])[1] || '';
  assert.match(rule('.slide-confirm-thumb'), /touch-action:\s*none/);
  assert.doesNotMatch(rule('.slide-confirm'), /touch-action/);
  assert.doesNotMatch(rule('.slide-confirm-wrap'), /touch-action/);
});

test('Enter held then focus moves away: the hold is cancelled and its class removed', () => {
  const s = mount();
  s.key('Enter');
  assert.ok(s.track.classList.contains('is-holding'));
  s.ev('blur');
  assert.ok(!s.track.classList.contains('is-holding'));
  s.timers.run(1000);
  assert.equal(s.fired(), 0);
});

test('a hold that ends after the slider left the page confirms nothing', () => {
  const s = mount();
  s.key('Enter');
  s.wrap.parentNode.removeChild(s.wrap);
  s.timers.run(1000);
  assert.equal(s.fired(), 0);
});

test('pointercancel and lostpointercapture at >= 90% spring back, never confirm', () => {
  for (const type of ['pointercancel', 'lostpointercapture']) {
    const s = mount();
    s.ev('pointerdown', { clientX: 10, pointerId: 1, button: 0 });
    s.ev('pointermove', { clientX: 10 + 240, pointerId: 1 });
    assert.ok(Number(s.thumb.getAttribute('aria-valuenow')) >= 90);
    s.ev(type, { pointerId: 1 });
    assert.equal(s.fired(), 0, type);
    assert.equal(s.thumb.getAttribute('aria-valuenow'), '0', type);
  }
});

test('a second pointer (multi-touch) is ignored', () => {
  const s = mount();
  s.ev('pointerdown', { clientX: 10, pointerId: 1, button: 0 });
  s.ev('pointerdown', { clientX: 200, pointerId: 2, button: 0 });
  s.ev('pointermove', { clientX: 10 + 248, pointerId: 2 });
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0', 'moves of the second finger do nothing');
  s.ev('pointerup', { clientX: 10 + 248, pointerId: 2 });
  assert.equal(s.fired(), 0);
  assert.ok(s.track.classList.contains('is-dragging'), 'the first finger still drags');
  s.ev('pointermove', { clientX: 10 + 248, pointerId: 1 });
  s.ev('pointerup', { clientX: 10 + 248, pointerId: 1 });
  assert.equal(s.fired(), 1);
});

test('an onConfirm that did not start (false) or failed (rejected) brings the slider back', async () => {
  const s = mount({ onConfirm: () => false });
  s.drag(248);
  assert.ok(!s.track.classList.contains('is-done'));
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  assert.equal(s.thumb.getAttribute('aria-disabled'), null);
  assert.equal(s.sr.disabled, false);
  const text = s.wrap.querySelector('.slide-confirm-label').textContent;
  assert.doesNotMatch(text, /ando…/, 'no stuck "…ando" text');
  assert.match(text, /Deslize de novo/);

  let calls = 0;
  const r = mount({ onConfirm: () => { calls += 1; return Promise.reject(new Error('x')); } });
  r.sr.click();
  assert.ok(r.track.classList.contains('is-done'));
  await new Promise((done) => setImmediate(done));
  assert.ok(!r.track.classList.contains('is-done'));
  assert.equal(r.thumb.getAttribute('aria-valuenow'), '0');
  r.key('End');
  r.key('Enter');
  assert.equal(calls, 2, 'usable again');
});

test('offline -> online: a slider drawn offline becomes usable; detached sliders are dropped', () => {
  const s = mount({ offline: true });
  assert.ok(s.track.classList.contains('is-offline'));
  s.drag(248);
  assert.equal(s.fired(), 0);
  s.fire('online');
  assert.ok(!s.track.classList.contains('is-offline'));
  assert.equal(s.thumb.getAttribute('aria-disabled'), null);
  assert.equal(s.wrap.querySelector('.slide-confirm-label').textContent, 'Deslize para remover');
  s.fire('offline');
  assert.ok(s.track.classList.contains('is-offline'));
  assert.equal(s.sr.disabled, true);
  s.fire('online');
  s.drag(248);
  assert.equal(s.fired(), 1);

  assert.equal(s.listeners.online.length, 1, 'one window listener for every slider');
  const before = s.SC._liveCount();
  s.wrap.parentNode.removeChild(s.wrap);
  s.fire('online');
  assert.equal(s.SC._liveCount(), before - 1, 'a detached slider is unsubscribed');
  for (let i = 0; i < 5; i++) {
    const w = s.SC.render(s.h, { label: 'x', onConfirm() {} });
    s.doc.body.appendChild(w);
    w.parentNode.removeChild(w);
  }
  // Each new render prunes the previous detached ones; the newest gets one grace check.
  assert.ok(s.SC._liveCount() <= before, 'repeated redraws do not leak');
  s.fire('offline');
  assert.equal(s.SC._liveCount(), before - 1);
  assert.equal(s.listeners.online.length, 1);
});

test('layout: the wrap never takes a px flex-basis, so a column (photo sheet) keeps it 52px tall', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  const rule = (sel) => (css.match(new RegExp('(?:^|\\n)' + sel.replace(/[.>]/g, (m) => (m === '.' ? '\\.' : '\\s*>\\s*')) + '\\s*\\{([^}]*)\\}')) || [])[1];
  const wrap = rule('.slide-confirm-wrap');
  assert.ok(wrap, '.slide-confirm-wrap rule');
  assert.doesNotMatch(wrap, /flex:\s*\d+\s+\d+\s+\d+px/, 'no px basis that becomes a height in a column');
  assert.match(rule('.pp-actions > .slide-confirm-wrap') || '', /flex:\s*0 0 auto/);
  assert.match(css, /\.pp-actions\s*\{[^}]*flex-direction:\s*column/, 'the photo sheet actions are a column');
});

test('contrast: inert states do not fade the text (no opacity on the track)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.doesNotMatch(css, /\.slide-confirm\.is-(disabled|offline)\s*[,{][^}]*opacity:\s*0\.\d/);
  assert.match(css, /\.slide-confirm\.is-offline \.slide-confirm-label \{[^}]*color:\s*var\(--text\)/);
  assert.match(css, /\.slide-confirm\.is-done \.slide-confirm-label \{[^}]*color:\s*var\(--text\)/);
});
