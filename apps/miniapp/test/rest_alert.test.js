'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, C } = require('./app_harness.js');

const CSS = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');

function makeFakeAudio() {
  const events = { created: 0, resumed: 0, oscillators: [] };
  class FakeAudioContext {
    constructor() {
      events.created++;
      this.state = 'suspended';
      this.currentTime = 1.0;
      this.destination = { kind: 'dest' };
    }
    resume() {
      events.resumed++;
      this.state = 'running';
      return Promise.resolve();
    }
    createOscillator() {
      const osc = {
        type: '',
        frequency: {
          value: 0,
          calls: [],
          setValueAtTime(v, t) { this.value = v; this.calls.push([v, t]); },
        },
        connectedTo: null,
        startedAt: null,
        stoppedAt: null,
        connect(target) { this.connectedTo = target; },
        start(t) { this.startedAt = t; },
        stop(t) { this.stoppedAt = t; },
      };
      events.oscillators.push(osc);
      return osc;
    }
    createGain() {
      return {
        gain: {
          calls: [],
          setValueAtTime(v, t) { this.calls.push(['set', v, t]); },
          exponentialRampToValueAtTime(v, t) { this.calls.push(['exp', v, t]); },
        },
        connectedTo: null,
        connect(target) { this.connectedTo = target; },
      };
    }
  }
  return { FakeAudioContext, events };
}

function makeFakeWakeLock({ reject = false } = {}) {
  const state = { requests: 0, releases: 0, sentinels: [] };
  const wakeLock = {
    request(type) {
      state.requests++;
      assert.equal(type, 'screen');
      if (reject) return Promise.reject(new Error('NotAllowedError'));
      const listeners = {};
      const sentinel = {
        released: false,
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        release() {
          if (this.released) return Promise.resolve();
          this.released = true;
          state.releases++;
          (listeners.release || []).forEach((fn) => fn());
          return Promise.resolve();
        },
      };
      state.sentinels.push(sentinel);
      return Promise.resolve(sentinel);
    },
  };
  return { wakeLock, state };
}

function makeWindowEvents(ctx) {
  const listeners = {};
  ctx.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  ctx.removeEventListener = (type, fn) => {
    listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
  };
  ctx.dispatchWindowEvent = (type) => {
    (listeners[type] || []).slice().forEach((fn) => fn({ type }));
  };
}

test('rest timer uses Date.now() clock across background jump (visibilitychange/focus) and alerts once', async () => {
  let now = 100000;
  const { FakeAudioContext, events: audio } = makeFakeAudio();
  const vibrated = [];
  let pageCtx;
  const p = await boot({
    loadAvatar: true,
    navigator: { vibrate: (pattern) => vibrated.push(Array.from(pattern)) },
    globals: (ctx) => {
      pageCtx = ctx;
      makeWindowEvents(ctx);
      return {
        AudioContext: FakeAudioContext,
        __shapeNow: () => now,
      };
    },
  });

  const restBar = p.doc.getElementById('rest-bar');
  const chip60 = p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s');
  assert.ok(chip60);
  chip60.click();

  assert.equal(restBar.hidden, false);
  assert.equal(restBar.querySelector('.rest-time').textContent, '1:00');
  assert.equal(audio.created, 1);
  assert.equal(audio.resumed, 1, 'AudioContext resumed on user gesture');

  // Simulate screen locked / background for 65s without running interval ticks.
  p.doc.hidden = true;
  p.doc.dispatchEvent({ type: 'visibilitychange' });
  now += 65000;
  p.doc.hidden = false;
  p.doc.dispatchEvent({ type: 'visibilitychange' });

  assert.equal(restBar.hidden, true);
  assert.equal(audio.oscillators.length, 2, 'double beep synthesized once');
  assert.deepEqual(vibrated, [[180, 90, 180]]);
  const alertEl = p.doc.getElementById('rest-alert');
  assert.ok(alertEl);
  assert.equal(alertEl.hidden, false);
  assert.equal(alertEl.getAttribute('role'), 'status');
  assert.equal(alertEl.getAttribute('aria-live'), 'polite');
  assert.match(alertEl.querySelector('.rest-alert-text').textContent, /^Hora da próxima série!/);
  assert.equal(p.doc.getElementById('shape').classList.contains('is-rest-done'), true);

  // Subsequent focus, visibilitychange, and timer ticks must NOT duplicate the alert.
  pageCtx.dispatchWindowEvent('focus');
  p.doc.dispatchEvent({ type: 'visibilitychange' });
  p.timers.run(5000);
  assert.equal(audio.oscillators.length, 2);
  assert.equal(vibrated.length, 1);
});

test('rest timer focus event also resyncs and completes expired countdown once', async () => {
  let now = 50000;
  const vibrated = [];
  let pageCtx;
  const p = await boot({
    loadAvatar: true,
    navigator: { vibrate: (pattern) => vibrated.push(Array.from(pattern)) },
    globals: (ctx) => {
      pageCtx = ctx;
      makeWindowEvents(ctx);
      return { __shapeNow: () => now };
    },
  });

  const chip60 = p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s');
  chip60.click();
  now += 61000;
  pageCtx.dispatchWindowEvent('focus');

  assert.equal(p.doc.getElementById('rest-bar').hidden, true);
  assert.equal(p.doc.getElementById('rest-alert').hidden, false);
  assert.equal(vibrated.length, 1);
});

test('rest sound toggle persists in localStorage, mutes beep, and falls back silently without Web Audio or vibrate', async () => {
  const { FakeAudioContext, events: audio } = makeFakeAudio();
  const storage = storageWith();
  const p = await boot({
    loadAvatar: true,
    storage,
    navigator: {}, // no vibrate (iOS Safari)
    globals: { AudioContext: FakeAudioContext },
  });

  const chip60 = p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s');
  chip60.click();

  const soundBtn = p.doc.querySelector('.rest-sound');
  assert.ok(soundBtn);
  assert.equal(soundBtn.getAttribute('aria-pressed'), 'true');

  // Mute sound -> persisted in localStorage
  soundBtn.click();
  assert.equal(soundBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(storage.getItem('shape-rest:sound:v1'), 'off');

  // Complete rest while muted -> no Web Audio beep, no error without navigator.vibrate
  p.timers.run(60500);
  assert.equal(audio.oscillators.length, 0);
  assert.equal(p.doc.getElementById('rest-alert').hidden, false);

  // Reload with persisted 'off' -> button starts muted; works even when AudioContext is absent
  const p2 = await boot({ loadAvatar: true, storage, navigator: {} });
  p2.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  assert.equal(p2.doc.querySelector('.rest-sound').getAttribute('aria-pressed'), 'false');
  p2.timers.run(60500);
  assert.equal(p2.doc.getElementById('rest-alert').hidden, false);
});

test('Ember rest-done visual alert clears on dismiss, next set edit, exercise switch, and new rest', async () => {
  const p = await boot({ loadAvatar: true });
  const shape = p.doc.getElementById('shape');
  const start60 = () => p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();

  // 1) Clear via dismiss button ("Ok")
  start60();
  p.timers.run(60500);
  const alertEl = p.doc.getElementById('rest-alert');
  assert.equal(alertEl.hidden, false);
  assert.equal(shape.classList.contains('is-rest-done'), true);
  alertEl.querySelector('.rest-alert-dismiss').click();
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl.querySelector('.rest-alert-text').textContent, '');
  assert.equal(shape.classList.contains('is-rest-done'), false);

  // 2) Clear when user enters next set
  start60();
  p.timers.run(60500);
  assert.equal(alertEl.hidden, false);
  const kgInput = p.doc.querySelector('.card .step-input');
  assert.ok(kgInput);
  p.input(kgInput, '70');
  assert.equal(alertEl.hidden, true);
  assert.equal(shape.classList.contains('is-rest-done'), false);

  // 3) Clear when user switches exercise card
  start60();
  p.timers.run(60500);
  assert.equal(alertEl.hidden, false);
  const secondHead = p.doc.querySelectorAll('.card .card-head')[1];
  assert.ok(secondHead);
  secondHead.click();
  assert.equal(alertEl.hidden, true);
  assert.equal(shape.classList.contains('is-rest-done'), false);

  // 4) Clear when starting a new rest
  const firstHead = p.doc.querySelectorAll('.card .card-head')[0];
  if (firstHead.getAttribute('aria-expanded') !== 'true') firstHead.click();
  start60();
  p.timers.run(60500);
  assert.equal(alertEl.hidden, false);
  start60();
  assert.equal(alertEl.hidden, true);
  assert.equal(shape.classList.contains('is-rest-done'), false);
});

test('Wake Lock toggle hides when unsupported, acquires/releases/reacquires when supported, and handles rejections silently', async () => {
  // 1) Unsupported -> no button rendered
  const noWL = await boot({ loadAvatar: true, navigator: {} });
  noWL.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  assert.equal(noWL.doc.querySelector('.rest-wakelock'), null);

  // 2) Supported -> opt-in toggle, acquires during rest, releases on hide, reacquires on show, releases on finish/skip
  const { wakeLock, state } = makeFakeWakeLock();
  const storage = storageWith();
  const p = await boot({
    loadAvatar: true,
    storage,
    navigator: { wakeLock },
  });

  p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  const wlBtn = p.doc.querySelector('.rest-wakelock');
  assert.ok(wlBtn);
  assert.equal(wlBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(state.requests, 0, 'wake lock is opt-in');

  // Enable wake lock during active rest
  wlBtn.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(wlBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(storage.getItem('shape-rest:wakelock:v1'), 'on');
  assert.equal(state.requests, 1);
  assert.equal(state.releases, 0);

  // Page hidden -> releases wake lock
  p.doc.hidden = true;
  p.doc.dispatchEvent({ type: 'visibilitychange' });
  await new Promise((r) => setImmediate(r));
  assert.equal(state.releases, 1);

  // Page visible again while rest active -> re-acquires wake lock
  p.doc.hidden = false;
  p.doc.dispatchEvent({ type: 'visibilitychange' });
  await new Promise((r) => setImmediate(r));
  assert.equal(state.requests, 2);

  // Rest finishes -> releases wake lock
  p.timers.run(60500);
  await new Promise((r) => setImmediate(r));
  assert.equal(state.releases, 2);

  // Start again and skip -> acquires (persisted on) then releases on Pular
  p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.requests, 3);
  p.doc.querySelector('.rest-skip').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.releases, 3);

  // 3) Rejection handled silently
  const rejecting = makeFakeWakeLock({ reject: true });
  const pRej = await boot({
    loadAvatar: true,
    storage,
    navigator: { wakeLock: rejecting.wakeLock },
  });
  pRej.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(rejecting.state.requests, 1);
  assert.equal(pRej.doc.getElementById('rest-bar').hidden, false);
});

test('CSS declares 44px touch targets for update/dismiss/alert buttons and respects prefers-reduced-motion', () => {
  for (const sel of ['.sw-update-btn', '.sw-dismiss-btn', '.rest-alert-dismiss']) {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
    assert.ok(m, `expected CSS rule for ${sel}`);
    assert.match(m[1], /\bmin-height:\s*44px\b/, `${sel} must declare min-height: 44px`);
  }
  assert.match(CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.shape\.is-rest-done[\s\S]*?\.rest-alert[\s\S]*?animation:\s*none\s*!important/);
});

test('app.js exposes __shapeUpdateGuard reflecting active sends and notifying subscribers', async () => {
  const p = await boot({ loadAvatar: true });
  const guard = p.ctx.__shapeUpdateGuard;
  assert.ok(guard);
  assert.equal(typeof guard.isBusy, 'function');
  assert.equal(typeof guard.subscribe, 'function');
  assert.equal(guard.isBusy(), false);

  const states = [];
  const unsub = guard.subscribe((busy) => states.push(busy));

  // Complete a workout and trigger Telegram send
  const card0 = p.doc.querySelector('.card');
  const inputs = card0.querySelectorAll('.step-input');
  p.input(inputs[0], '60');
  p.input(inputs[1], '8');
  p.press(); // enter review
  p.timers.run(400);
  p.press(); // sendData -> sets sending = true

  assert.equal(guard.isBusy(), true);
  assert.ok(states.includes(true));

  // After SEND_WAIT_MS (8000ms), endSend clears sending
  p.timers.run(8100);
  assert.equal(guard.isBusy(), false);
  assert.equal(states.at(-1), false);
  unsub();
});

test('Wake Lock handles pending request across hidden -> visible transition and stopRest() cleanly (M3)', async () => {
  const deferred = [];
  const state = { requests: 0, releases: 0, sentinels: [] };
  const wakeLock = {
    request(type) {
      state.requests++;
      assert.equal(type, 'screen');
      let resolveFn;
      const promise = new Promise((resolve) => { resolveFn = resolve; });
      const listeners = {};
      const sentinel = {
        released: false,
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        release() {
          if (this.released) return Promise.resolve();
          this.released = true;
          state.releases++;
          (listeners.release || []).forEach((fn) => fn());
          return Promise.resolve();
        },
      };
      state.sentinels.push(sentinel);
      deferred.push(() => resolveFn(sentinel));
      return promise;
    },
  };

  const storage = storageWith({ 'shape-rest:wakelock:v1': 'on' });
  const p = await boot({ loadAvatar: true, storage, navigator: { wakeLock } });

  // 1) Start rest -> request #1 pending; hide -> show while still pending
  p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  assert.equal(state.requests, 1);

  p.doc.hidden = true;
  p.doc.dispatchEvent({ type: 'visibilitychange' });
  p.doc.hidden = false;
  p.doc.dispatchEvent({ type: 'visibilitychange' });

  // Resolve stale request #1 -> must release sentinel #1 AND trigger re-acquire #2
  deferred[0]();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.sentinels[0].released, true, 'stale sentinel released');
  assert.equal(state.requests, 2, 're-acquired after hidden -> visible');

  // Resolve request #2 -> stays held while resting
  deferred[1]();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.sentinels[1].released, false);

  // 2) Skip rest, start again (request #3 pending), then skip BEFORE request #3 resolves
  p.doc.querySelector('.rest-skip').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.sentinels[1].released, true);

  p.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  assert.equal(state.requests, 3);
  p.doc.querySelector('.rest-skip').click();

  // Resolve request #3 after stopRest() -> immediately released, no new request
  deferred[2]();
  await new Promise((r) => setImmediate(r));
  assert.equal(state.sentinels[2].released, true);
  assert.equal(state.requests, 3);
});

test('background return suppresses beep/vibration when overdue > 15s, but keeps them when <= 15s (B2)', async () => {
  // (a) Overdue by 10s (<= 15s): beep + vibrate + visual alert
  let now = 200000;
  const audioOnTime = makeFakeAudio();
  const vibOnTime = [];
  const p1 = await boot({
    loadAvatar: true,
    navigator: { vibrate: (pattern) => vibOnTime.push(Array.from(pattern)) },
    globals: { AudioContext: audioOnTime.FakeAudioContext, __shapeNow: () => now },
  });
  p1.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  p1.doc.hidden = true;
  p1.doc.dispatchEvent({ type: 'visibilitychange' });
  now += 70000; // 10s overdue
  p1.doc.hidden = false;
  p1.doc.dispatchEvent({ type: 'visibilitychange' });

  assert.equal(p1.doc.getElementById('rest-alert').hidden, false);
  assert.equal(audioOnTime.events.oscillators.length, 2, 'beep plays when overdue <= 15s');
  assert.equal(vibOnTime.length, 1, 'vibrate fires when overdue <= 15s');

  // (b) Overdue by 20s (> 15s): visual alert stays, beep & vibrate suppressed
  let nowLate = 300000;
  const audioLate = makeFakeAudio();
  const vibLate = [];
  const p2 = await boot({
    loadAvatar: true,
    navigator: { vibrate: (pattern) => vibLate.push(Array.from(pattern)) },
    globals: { AudioContext: audioLate.FakeAudioContext, __shapeNow: () => nowLate },
  });
  p2.doc.querySelectorAll('.card .rest-chip').find((b) => b.textContent === '60s').click();
  p2.doc.hidden = true;
  p2.doc.dispatchEvent({ type: 'visibilitychange' });
  nowLate += 80000; // 20s overdue (> 15s)
  p2.doc.hidden = false;
  p2.doc.dispatchEvent({ type: 'visibilitychange' });

  assert.equal(p2.doc.getElementById('rest-alert').hidden, false);
  assert.equal(p2.doc.getElementById('shape').classList.contains('is-rest-done'), true);
  assert.equal(audioLate.events.oscillators.length, 0, 'beep suppressed when overdue > 15s');
  assert.equal(vibLate.length, 0, 'vibrate suppressed when overdue > 15s');
});
