'use strict';
/**
 * Shared sliding indicator (src/seg-pill.js): measured after first paint without animation,
 * travels across re-renders and in-place changes, follows resizes, and respects reduced motion.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { FakeDocument, fakeTimers } = require('./app_harness');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'seg-pill.js'), 'utf8');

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
  vm.runInContext(SRC, ctx, { filename: 'seg-pill.js' });
  return { SP: ctx.ShapeSegPill, doc, timers, fire: (type) => (listeners[type] || []).forEach((fn) => fn()) };
}

/** A control with three options; `boxes[i]` is the laid-out box of option i. */
function control(doc, selected, attr = 'aria-pressed') {
  const el = doc.createElement('div');
  const log = [];
  el.style = { setProperty: (k, v) => log.push([k, v]), removeProperty() {} };
  [0, 1, 2].forEach((i) => {
    const b = doc.createElement('button');
    b.setAttribute(attr, String(i === selected));
    b.offsetLeft = 4 + i * 100;
    b.offsetTop = 4;
    b.offsetWidth = 96;
    b.offsetHeight = 44;
    el.appendChild(b);
  });
  doc.body.appendChild(el);
  const vars = () => Object.fromEntries(log);
  return { el, log, vars, buttons: el.children.filter((c) => c.tagName === 'BUTTON') };
}

test('attach adds one decorative pill last and measures on the next frame, without animation', () => {
  const t = load();
  const c = control(t.doc, 1);
  t.SP.attach(c.el, 'unit');
  const pills = c.el.querySelectorAll('.seg-pill');
  assert.equal(pills.length, 1);
  assert.equal(pills[0].getAttribute('aria-hidden'), 'true');
  assert.equal(c.el.children.at(-1), pills[0], 'options keep their indexes');
  assert.ok(c.el.classList.contains('has-seg-pill'));
  assert.ok(!c.el.classList.contains('seg-ready'), 'nothing changes before the first measure');
  t.timers.run(0);
  assert.ok(c.el.classList.contains('seg-ready'));
  assert.ok(!c.el.classList.contains('seg-anim'), 'first paint never animates');
  assert.deepEqual(c.vars(), { '--seg-x': '104px', '--seg-y': '4px', '--seg-w': '96px', '--seg-h': '44px' });
  t.SP.attach(c.el, 'unit');
  assert.equal(c.el.querySelectorAll('.seg-pill').length, 1, 'idempotent');
});

test('a rebuilt control with the same key starts at the old box and travels to the new one', () => {
  const t = load();
  const a = control(t.doc, 0, 'aria-selected');
  t.SP.attach(a.el, 'tabs');
  t.timers.run(0);
  a.el.parentNode.removeChild(a.el);
  const b = control(t.doc, 2, 'aria-selected');
  t.SP.attach(b.el, 'tabs');
  t.timers.run(0);
  assert.deepEqual(b.log.slice(0, 4).map((e) => e[1]), ['4px', '4px', '96px', '44px'], 'starts at the previous box');
  assert.equal(b.vars()['--seg-x'], '204px');
  assert.ok(b.el.classList.contains('seg-anim'));
});

test('in-place selection change: refresh slides the pill', () => {
  const t = load();
  const c = control(t.doc, 0, 'aria-checked');
  t.SP.attach(c.el, 'dates');
  t.timers.run(0);
  c.buttons[0].setAttribute('aria-checked', 'false');
  c.buttons[1].setAttribute('aria-checked', 'true');
  t.SP.refresh(c.el);
  assert.equal(c.vars()['--seg-x'], '104px');
  assert.ok(c.el.classList.contains('seg-anim'));
});

test('prefers-reduced-motion: the pill jumps, never animates', () => {
  const t = load({ reduced: true });
  const a = control(t.doc, 0);
  t.SP.attach(a.el, 'rm');
  t.timers.run(0);
  a.buttons[0].setAttribute('aria-pressed', 'false');
  a.buttons[2].setAttribute('aria-pressed', 'true');
  t.SP.refresh(a.el);
  assert.equal(a.vars()['--seg-x'], '204px');
  assert.ok(!a.el.classList.contains('seg-anim'));
});

test('resize re-measures attached controls without animating; detached ones are dropped', () => {
  const t = load();
  const c = control(t.doc, 1);
  t.SP.attach(c.el, 'resize');
  t.timers.run(0);
  c.buttons[1].offsetLeft = 150;
  c.buttons[1].offsetWidth = 140;
  t.fire('resize');
  assert.equal(c.vars()['--seg-x'], '150px');
  assert.equal(c.vars()['--seg-w'], '140px');
  assert.ok(!c.el.classList.contains('seg-anim'));
  c.el.parentNode.removeChild(c.el);
  c.buttons[1].offsetLeft = 999;
  t.fire('resize');
  assert.equal(c.vars()['--seg-x'], '150px');
});

test('no selected option (or not laid out): the options keep their own look', () => {
  const t = load();
  const c = control(t.doc, -1);
  t.SP.attach(c.el, 'none');
  t.timers.run(0);
  assert.ok(!c.el.classList.contains('seg-ready'));
  const hidden = control(t.doc, 0);
  hidden.buttons[0].offsetWidth = 0;
  t.SP.attach(hidden.el, 'hidden');
  t.timers.run(0);
  assert.ok(!hidden.el.classList.contains('seg-ready'));
});
