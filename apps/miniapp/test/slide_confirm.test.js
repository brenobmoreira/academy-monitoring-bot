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
  const ctx = {
    document: doc,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    matchMedia: (q) => ({ matches: reduced && /reduce/.test(q) }),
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
  return { SC: ctx.ShapeSlideConfirm, h, doc, timers };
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

test('keyboard: arrows advance a quarter, End confirms, Home/Escape reset', () => {
  const s = mount();
  s.key('ArrowRight');
  s.key('ArrowRight');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '50');
  assert.match(s.thumb.getAttribute('aria-valuetext'), /50%/);
  s.key('Home');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  s.key('ArrowUp');
  s.key('Escape');
  assert.equal(s.thumb.getAttribute('aria-valuenow'), '0');
  ['ArrowRight', 'ArrowRight', 'ArrowRight'].forEach((k) => s.key(k));
  assert.equal(s.fired(), 0);
  s.key('ArrowRight');
  assert.equal(s.fired(), 1, 'the fourth step reaches the end');

  const e = mount();
  e.key('End');
  assert.equal(e.fired(), 1);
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
