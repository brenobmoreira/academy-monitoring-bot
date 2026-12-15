'use strict';

// node apps/miniapp/dev/check-training-focus.cjs [playwright] [existing video directory]
const { chromium } = require(process.argv[2] || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const origin = 'https://shape.test';
const videos = process.argv[3];
const api = {
  '/api/catalog': { account: 'demo', catalog: { ...require('./sample-catalog.json'), view: 'workout' } },
  '/api/profile': {
    name: 'Demo', supportsProfileWrite: true, goals: {},
    onboarding: { needsOnboarding: false, completed: true },
  },
  '/api/capabilities': { authMode: 'multi', storage: 'sqlite', features: {} },
};

async function serve(route) {
  const url = new URL(route.request().url());
  if (url.origin !== origin) {
    // Replace the Telegram SDK locally so an intentional block isn't a console error.
    if (url.href === 'https://telegram.org/js/telegram-web-app.js') {
      return route.fulfill({ contentType: 'text/javascript', body: '' });
    }
    return route.abort();
  }
  if (url.pathname.startsWith('/api/')) {
    return route.fulfill({ json: api[url.pathname] || {} });
  }
  const file = path.resolve(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
  if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return route.fulfill({ status: 404, body: '' });
  }
  return route.fulfill({ path: file });
}

async function checkWidth(page, stage) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return Math.max(doc.scrollWidth, document.body.scrollWidth) - doc.clientWidth;
  });
  assert.ok(overflow <= 1, `${stage}: overflow horizontal de ${overflow}px`);
}

function seconds(text) {
  const match = text.match(/(\d+):([0-5]\d)/);
  assert.ok(match, `Relógio inválido: ${text}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

async function dailyReturn(page) {
  const daily = page.locator('#daily-entry');
  const button = daily.locator('button');
  const pause = ms => videos ? page.waitForTimeout(ms) : Promise.resolve();
  await page.goto(origin + '/?mode=standalone');
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  await daily.waitFor();
  assert.equal(await button.innerText(), 'Começar treino');
  await checkWidth(page, 'entrada');
  await pause(1800);
  await button.click();
  await page.locator('.focus-set .stepper').first().locator('.step-btn').last().click();
  await pause(1500);
  await page.locator('.focus-confirm').click();
  const clock = page.locator('.focus-clock');
  await clock.waitFor();
  const before = seconds(await clock.innerText());
  await pause(1800);
  await page.locator('.focus-exit').click();
  assert.equal(await button.innerText(), 'Voltar ao descanso');
  await pause(1100);
  await page.reload();
  await page.locator('#app > #rest-bar .rest-time').waitFor();
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  assert.equal(await button.innerText(), 'Voltar ao descanso');
  await pause(1400);
  await button.click();
  assert.ok(seconds(await clock.innerText()) <= before);
  assert.match(await page.locator('.focus-next').innerText(), /Série 2 de 2/);
  await pause(1300);
  await page.locator('.rest-skip:visible').click();
  await page.locator('.focus-exit').click();
  assert.equal(await button.innerText(), 'Continuar treino');
  await checkWidth(page, 'retomada');
  await pause(1400);
  await button.click();
  assert.match(await page.locator('.focus-header').innerText(), /Série 2 de 2/);
  await pause(1400);
  await page.locator('.focus-confirm').click();
  await page.locator('.focus-title', { hasText: 'Remada curvada' }).waitFor();
  await pause(1500);
}

async function lateCapabilities(page) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/capabilities*', async route => {
    await gate;
    await route.fulfill({ json: { authMode: 'multi', features: { plan: true } } });
  });
  await page.goto(origin + '/?mode=standalone');
  await page.locator('#daily-entry button').click();
  const kg = page.locator('.focus-set input').first();
  await kg.fill('43');
  const loaded = page.waitForResponse(response => response.url().includes('/api/capabilities'));
  release();
  await (await loaded).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.ok(await kg.evaluate(el => document.activeElement === el));
  assert.equal(await kg.inputValue(), '43');
  await page.locator('.focus-exit').click();
  await page.locator('#btn-edit-plan').waitFor();
  assert.ok(await page.locator('#daily-entry button').evaluate(el => document.activeElement === el));
}

async function finishRepeated(page) {
  await page.goto(origin + '/?mode=standalone');
  const card = page.locator('.card').first();
  await card.locator('.work-history summary').click();
  await card.locator('.repeat').click();
  await card.locator('.confirm-set-btn').click();
  await page.locator('#daily-entry h2', { hasText: 'Remada curvada' }).waitFor();
  await page.reload();
  await page.locator('#daily-entry h2', { hasText: 'Remada curvada' }).waitFor();
}

async function unplanned(page) {
  await page.goto(origin + '/?mode=standalone');
  const start = page.locator('#daily-entry button');
  await start.click();
  await page.locator('.focus-confirm').click();
  await page.locator('.rest-skip').click();
  await page.locator('.focus-exit').click();
  await page.reload();
  await start.click();
  assert.equal(await page.locator('.focus-title').innerText(), 'Supino reto com barra');
  assert.match(await page.locator('.focus-header').innerText(), /Série 2/);
  await page.locator('.focus-exit').click();
  await page.locator('.card-head').first().click();
  assert.equal(await page.locator('#daily-entry h2').innerText(), 'Remada curvada');
}

async function afterSave(page) {
  let posts = 0;
  await page.route('**/api/workouts', route => {
    posts++;
    return route.fulfill({ json: { status: 'saved' } });
  });
  await page.goto(origin + '/?mode=standalone');
  await page.locator('.confirm-set-btn').first().click();
  await page.locator('.rest-skip:visible').click();
  await page.locator('#dock-primary').click();
  await page.locator('#review').waitFor();
  await page.locator('#dock-primary').click();
  await page.getByRole('button', { name: 'Voltar à ficha' }).click();
  assert.equal(await page.locator('#daily-entry button').innerText(), 'Registrar novamente');
  assert.match(await page.locator('#daily-entry').innerText(), /Treino já salvo/);
  assert.equal(posts, 1);
}

async function midnight(page) {
  await page.clock.setFixedTime(new Date('2026-12-12T23:58:00-03:00'));
  await page.goto(origin + '/?mode=standalone');
  await page.locator('.confirm-set-btn').first().click();
  await page.locator('.rest-skip:visible').click();
  await page.clock.setFixedTime(new Date('2026-12-13T00:03:00-03:00'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await page.locator('#daily-entry button').innerText(), 'Continuar treino · 12/12');
  assert.match(await page.locator('.date-chip[aria-checked="true"]').innerText(), /Ontem/);
  await page.locator('.switch-row').first().click();
  const color = () => page.locator('.switch input:checked + span').first().evaluate(el =>
    [getComputedStyle(el).backgroundColor, getComputedStyle(el).getPropertyValue('--accent').trim()]);
  await page.locator('#btn-session-picker').click();
  await page.waitForFunction(() => {
    const el = document.querySelector('.switch input:checked + span');
    return el && getComputedStyle(el).backgroundColor === 'rgb(201, 65, 12)';
  });
  assert.deepEqual(await color(), ['rgb(201, 65, 12)', '#c9410c']);
}

async function pendingEarlierExercise(page) {
  const catalog = api['/api/catalog'];
  await page.route('**/api/catalog*', route => route.fulfill({ json: {
    ...catalog, catalog: { ...catalog.catalog, plan: catalog.catalog.plan.slice(0, 2) },
  } }));
  await page.goto(origin + '/?mode=standalone');
  const cards = page.locator('#view .card');
  for (const i of [0, 1]) {
    const card = cards.nth(i);
    if (i) await card.locator('.card-head').click();
    await card.locator('.work-history summary').click();
    await card.locator('.repeat').click();
    if (!i) await card.locator('.card-head').click();
  }
  await cards.nth(1).locator('.confirm-set-btn').click();
  await cards.first().locator('.confirm-set-btn').waitFor();
  assert.match(await page.locator('#say').innerText(), /Falta confirmar/);
  await cards.first().locator('.confirm-set-btn').click();
  await page.locator('.stroll-finale').waitFor();
}

async function offlineReturn(page) {
  let posted;
  await page.route('**/api/workouts', async route => {
    posted = route.request().postData();
    return route.fulfill({ json: { status: 'saved' } });
  });
  await page.goto(origin + '/?mode=standalone');
  await page.locator('.confirm-set-btn').first().click();
  await page.locator('.rest-skip:visible').click();
  await page.context().setOffline(true);
  await page.locator('#dock-primary').click();
  await page.locator('#review').waitFor();
  await page.locator('#dock-primary').click();
  await page.getByRole('button', { name: 'Voltar à ficha' }).click();
  const queue = () => page.evaluate(() => Object.keys(localStorage).filter(k =>
    k.startsWith('shape-standalone:queue:')).map(k => localStorage.getItem(k)));
  const before = await queue();
  assert.equal(before.length, 1);
  await page.locator('#daily-entry button').click();
  await page.locator('.focus-header').waitFor();
  assert.deepEqual(await queue(), before);
  // Edits belong to the new draft. Sync must remove the modal before the
  // result appears and must post exactly the copy that went into the queue.
  await page.locator('.focus-set input').first().fill('72,5');
  await page.context().setOffline(false);
  await page.getByRole('button', { name: 'Voltar à ficha' }).waitFor();
  assert.match(await page.locator('#view').innerText(), /Versão anterior salva[\s\S]*continuam como rascunho/);
  assert.equal(await page.locator('dialog.training-focus').count(), 0);
  assert.equal(posted, JSON.parse(before[0]).json);
  assert.deepEqual(await queue(), []);
  await page.getByRole('button', { name: 'Voltar à ficha' }).click();
  await page.locator('#daily-entry button').click();
  assert.equal(await page.locator('.focus-set input').first().inputValue(), '72,5');
}

async function emptyMidnight(page) {
  await page.clock.setFixedTime(new Date('2026-12-12T21:00:00-03:00'));
  await page.goto(origin + '/?mode=standalone');
  const start = page.locator('#daily-entry button');
  await start.waitFor();
  await page.clock.setFixedTime(new Date('2026-12-13T09:00:00-03:00'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await start.innerText(), 'Começar treino');
  assert.match(await page.locator('.date-chip[aria-checked="true"]').innerText(), /13\/12/);
  await page.locator('.date-chip').last().click();
  await start.click();
  assert.match(await page.locator('.focus-header').innerText(), /12\/12/);
}

async function invalidRir(page) {
  await page.goto(origin + '/?mode=standalone');
  const card = page.locator('.card').first();
  await card.locator('.work-history summary').click();
  await card.locator('.repeat').click();
  const rir = card.locator('.step-input').nth(2);
  if (!await rir.isVisible()) await card.locator('.series-extra summary').first().click();
  await rir.fill('15');
  await card.locator('.confirm-set-btn').click();
  assert.match(await page.locator('#say').innerText(), /Confira o RIR da série 1/);
  assert.ok(await rir.evaluate(el => document.activeElement === el));
  await rir.fill('2');
  await card.locator('.confirm-set-btn').click();
  await page.locator('#daily-entry h2', { hasText: 'Remada curvada' }).waitFor();
}

async function blockedMidnight(page) {
  const start = page.locator('#daily-entry button');
  for (const [day, mode] of [[12, 'help'], [13, 'rest'], [14, 'focus']]) {
    await page.clock.setFixedTime(new Date('2026-12-' + day + 'T23:59:50-03:00'));
    await page.goto(origin + '/?mode=standalone');
    await start.waitFor();
    await page.locator('.date-chip').last().click();
    await page.locator('.date-chip').first().click();
    if (mode === 'help') await page.locator('#shape').click();
    if (mode === 'rest') {
      await page.locator('.work-extras summary').first().click();
      await page.locator('.rest-chip').first().click();
    }
    if (mode === 'focus') await start.click();
    await page.clock.setFixedTime(new Date('2026-12-' + (day + 1) + 'T00:00:03-03:00'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    if (mode === 'help') await page.keyboard.press('Escape');
    if (mode === 'rest') await page.locator('.rest-skip:visible').click();
    if (mode === 'focus') {
      await page.locator('.focus-header').waitFor();
      await page.locator('.focus-exit').click();
    }
    assert.equal(await start.innerText(), 'Começar treino', mode);
    assert.match(await page.locator('.date-chip[aria-checked="true"]').innerText(), /Hoje/);
  }
}

async function pendingLastSet(page) {
  await page.goto(origin + '/?mode=standalone');
  const card = page.locator('.card.is-open').first();
  await card.locator('.work-history summary').click();
  await card.locator('.repeat').click();
  const start = page.locator('#daily-entry button');
  await start.click();
  await page.locator('.focus-confirm').click();
  await page.locator('.rest-skip').click();
  await page.locator('.focus-exit').click();
  await card.locator('.card-head').click();
  await start.click();
  assert.equal(await page.locator('.focus-title').innerText(), 'Supino reto com barra');
  assert.match(await page.locator('.focus-header').innerText(), /Série 2 de 2/);
  assert.equal(await page.locator('.focus-set input').nth(1).inputValue(), '7');
}

async function exercise(page) {
  await page.goto(origin + '/?mode=standalone');
  const enter = page.locator('.card.is-open .focus-enter').first();
  await enter.waitFor();
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  const firstInput = page.locator('.card.is-open .step-input').first();
  const initial = await firstInput.inputValue();
  await enter.click();
  await page.keyboard.press('Escape');
  assert.equal(await firstInput.inputValue(), initial, 'Abrir e sair não aceita a sugestão');
  await enter.click(); // Playwright waits for the intro to stop intercepting taps.
  const focus = page.locator('#app[data-training-focus]');
  await focus.waitFor();
  const inputs = focus.locator('.focus-set .step-input');
  await focus.locator('.focus-set .stepper').first().locator('.step-btn').last().click();
  assert.equal(await inputs.nth(0).inputValue(), '62,5');
  await inputs.nth(1).fill('0');
  await focus.locator('.focus-confirm').click();
  await focus.locator('.focus-error').waitFor();
  assert.equal(await page.locator('#app[data-focus-rest]').count(), 0);
  await inputs.nth(0).fill('43');
  await inputs.nth(1).fill('11');
  await inputs.nth(1).press('Tab');
  await checkWidth(page, 'foco');
  await focus.locator('.focus-confirm').click();

  const rest = page.locator('#app[data-focus-rest]');
  const clock = rest.locator('.focus-clock');
  await clock.waitFor();
  await checkWidth(page, 'descanso');
  const before = seconds(await clock.innerText());
  assert.ok(before > 0, 'Descanso deve começar com tempo positivo');
  await rest.locator('.rest-plus:visible').click();
  await page.waitForFunction(({ selector, previous }) => {
    const time = document.querySelector(selector)?.textContent.match(/(\d+):([0-5]\d)/);
    return time && Number(time[1]) * 60 + Number(time[2]) > previous;
  }, { selector: '#app[data-focus-rest] .focus-clock', previous: before });
  const increase = seconds(await clock.innerText()) - before;
  assert.ok(increase >= 13 && increase <= 15, `Esperado +15s com tolerância de 2s, obtido +${increase}s`);
  await focus.locator('.focus-exit').click();
  await page.locator('#app > #rest-bar .rest-time').waitFor();
  await enter.click();
  await clock.waitFor();
  assert.ok(seconds(await clock.innerText()) > before, 'Voltar ao foco mantém o tempo ajustado');
  await rest.locator('.rest-skip:visible').click();
  await rest.waitFor({ state: 'detached' });
  await focus.locator('.focus-exit').click();
  await focus.waitFor({ state: 'detached' });
  await enter.waitFor();
  const normal = page.locator('.card.is-open').first().locator('.step-input');
  assert.equal(await normal.nth(0).inputValue(), '43', 'Carga da primeira série');
  assert.equal(await normal.nth(1).inputValue(), '11', 'Repetições da primeira série');
  assert.equal(await normal.nth(2).inputValue(), '1', 'RIR sugerido deve acompanhar a série manual');
  await checkWidth(page, 'ficha');
  await enter.click();
  await focus.locator('.focus-confirm').click();
  await focus.locator('.focus-title', { hasText: 'Remada curvada' }).waitFor();
  await focus.locator('.focus-exit').click();
  assert.equal(await page.locator('.training-focus').count(), 0);
  assert.equal(await page.locator('#app > #rest-bar').count(), 1);
}

async function unifiedShaping(page) {
  // Force the profile to arrive after the flight to the header has started.
  await page.route('**/api/profile*', async route => {
    await page.waitForFunction(() => window.introHeader);
    await route.fallback();
  });
  await page.addInitScript(() => {
    window.introPainted = false;
    const monitor = new MutationObserver(() => {
      // Capture short-lived flight targets before page.goto resolves.
      if (document.querySelector('.pl-intro[data-target="header"]')) window.introHeader = true;
      const flying = document.querySelector('.pl-intro[data-target="guide"] .shape');
      if (flying && flying.getBoundingClientRect().width && getComputedStyle(flying).visibility === 'visible') {
        window.introGuide = true;
      }
      if (window.introPainted && window.introGuide) return monitor.disconnect();
      const canvas = document.querySelector('.pl-intro shaping-orb canvas');
      if (!canvas) return;
      const mid = Math.floor(canvas.width / 2);
      if (canvas.getContext('2d').getImageData(mid, mid, 1, 1).data[3]) {
        window.introPainted = true;
      }
    });
    monitor.observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto(origin + '/?mode=standalone');
  const guide = page.locator('.guide-face shaping-orb');
  await page.waitForFunction(() => window.introGuide);
  await guide.waitFor();
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => window.introPainted), 'Abertura desenhou a esfera no canvas');
  const previous = await guide.elementHandle();
  await page.locator('.objective-card').first().click();
  await page.locator('.guide-face .shape[data-state="focused"]').waitFor();
  await page.locator('.onboarding-skip').click();
  await page.locator('#shape shaping-orb canvas').waitFor();
  assert.ok(await previous.evaluate(el => !el.isConnected && !el.engine), 'Motor anterior desmontado');
  await page.locator('.card.is-open .focus-enter').first().click();
  await page.locator('.focus-face canvas').waitFor();
  assert.equal(await page.locator('.shape .orb-body').count(), 0, 'Nenhum corpo antigo no fluxo');
}

async function fallbackShaping(page) {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto(origin + '/?mode=standalone');
  await page.locator('#shape svg.dt-svg .orb-body').waitFor();
  await page.locator('.card.is-open .focus-enter').first().click();
  await page.locator('.focus-face svg.dt-svg .orb-body').waitFor();
  await page.locator('.focus-exit').click();
}

async function confirmNod(page) {
  await page.addInitScript(() => {
    window.nods = [];
    let api;
    Object.defineProperty(window, 'ShapeAvatar', { configurable: true, get: () => api, set(value) {
      const mount = value.mountFocus;
      value.mountFocus = (...args) => {
        const orb = mount(...args);
        if (!orb) return orb;
        const nod = orb.nod;
        orb.nod = () => {
          window.nods.push({
            resting: document.querySelector('#app').hasAttribute('data-focus-rest'),
            clock: document.querySelector('.focus-clock')?.textContent,
          });
          nod();
        };
        return orb;
      };
      api = value;
    } });
  });
  const nods = () => page.evaluate(() => window.nods);
  const focus = page.locator('.training-focus');
  const enter = page.locator('.card.is-open .focus-enter').first();
  await page.goto(origin + '/?mode=standalone');
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  // A rest started by hand, then opened in focus.
  await page.locator('.work-extras summary').first().click();
  await page.locator('.rest-chip').first().click();
  await enter.click();
  await focus.locator('.focus-clock').waitFor();
  await focus.locator('.rest-skip').click();
  const reps = focus.locator('.focus-set input').nth(1);
  await reps.fill('0');
  await focus.locator('.focus-confirm').click();
  assert.match(await focus.locator('.focus-error').innerText(), /repetições/);
  assert.deepEqual(await nods(), [], 'Descanso manual e erro não acenam');
  await reps.fill('8');
  // Hold the real WAAPI flight across rest ticks. A guessed timeout must not nod.
  await page.evaluate(() => {
    const face = document.querySelector('.focus-face');
    const animate = face.animate.bind(face);
    face.animate = (frames, options) => {
      const animation = animate(frames, options);
      if (options.id === 'guide-travel' && document.querySelector('.focus-clock')) {
        window.flight = animation;
        animation.pause();
      }
      return animation;
    };
  });
  await focus.locator('.focus-confirm').click();
  const clock = focus.locator('.focus-clock');
  const initial = seconds(await clock.innerText());
  await page.waitForFunction(() => window.flight?.playState === 'paused');
  await page.waitForFunction(previous => {
    const [m, s] = document.querySelector('.focus-clock').textContent.split(':').map(Number);
    return m * 60 + s < previous;
  }, initial);
  assert.deepEqual(await nods(), [], 'O relógio anda, mas o aceno espera a chegada');
  await page.evaluate(() => window.flight.finish());
  await page.waitForFunction(() => window.nods.length === 1);
  const first = await nods();
  assert.equal(first.length, 1);
  assert.ok(first[0].resting && seconds(first[0].clock) > 0, 'Pausa e relógio antes do aceno');
  await focus.locator('.rest-plus').click();
  await page.waitForTimeout(700); // Two rest ticks.
  await focus.locator('.focus-exit').click();
  await enter.click();
  await focus.locator('.focus-clock').waitFor();
  assert.equal((await nods()).length, 1, 'Tick, ajuste e reentrada não repetem');
  await page.reload();
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  await enter.click();
  await focus.locator('.focus-clock').waitFor();
  assert.deepEqual(await nods(), [], 'Pausa restaurada não acena');
  await focus.locator('.rest-skip').click();
  await focus.locator('.focus-confirm').click();
  await focus.locator('.focus-title', { hasText: 'Remada curvada' }).waitFor();
  assert.deepEqual(await nods(), [], 'Troca de exercício mantém só a reação happy');
}

async function finaleLayout(page) {
  const catalog = api['/api/catalog'];
  await page.route('**/api/catalog*', route => route.fulfill({ json: {
    ...catalog, catalog: { ...catalog.catalog, plan: [{ ...catalog.catalog.plan[0], p: '1×8' }] },
  } }));
  await page.goto(origin + '/?mode=standalone');
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  await page.locator('#daily-entry button').click();
  await page.locator('.focus-confirm').click();
  await page.locator('.stroll-skip').waitFor();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.keyboard.press('Escape');
  await page.locator('.stroll-skip').waitFor({ state: 'detached' });
  async function aligned() {
    await page.waitForFunction(() => {
      const body = document.querySelector('.orb-glider')?.getBoundingClientRect();
      const slot = document.querySelector('.stroll-finale-hero')?.getBoundingClientRect();
      return body && slot && Math.abs(body.x - slot.x) < 2 && Math.abs(body.y - slot.y) < 2 &&
        Math.abs(body.width - slot.width) < 2;
    }, null, { timeout: 2500 });
  }
  await aligned();
  await page.locator('.stroll-finale').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await aligned();
  await page.setViewportSize({ width: 390, height: 844 });
  await aligned();
  await page.locator('.stroll-finale-secondary').click();
  await page.locator('.stroll-finale').waitFor({ state: 'detached' });
}

async function editTechniques(page) {
  await page.route('**/api/exercises/history*', route => route.fulfill({ json: {
    name: 'Supino reto com barra',
    sessions: [{ date: '2026-12-01', supersetWith: 'Remada curvada', work: [
      { kg: 60, reps: 8, rir: 0, type: 'failure' }, { kg: 40, reps: 15, type: 'dropset' },
    ] }],
  } }));
  await page.goto(origin + '/?mode=standalone');
  const first = page.locator('.card').first();
  const pair = first.locator('.pair-picker');
  await first.locator('.work-extras summary').click();
  await pair.selectOption({ label: 'Remada curvada' });
  await pair.selectOption({ label: 'Sem dupla' });
  assert.equal(await page.locator('.pair-tag').count(), 0);
  const rir = first.getByLabel('RIR da série 1', { exact: true });
  const kind = first.locator('.set-technique').first();
  await first.locator('.series-extra summary').first().click();
  await rir.fill('2');
  await kind.selectOption('failure');
  assert.equal(await rir.inputValue(), '0');
  assert.equal(await rir.isEditable(), false);
  await kind.selectOption({ label: 'Normal' });
  assert.equal(await rir.inputValue(), '2');
  await first.getByRole('button', { name: 'Adicionar série 2', exact: true }).click();
  const second = first.locator('.set-technique').nth(1);
  await second.selectOption('dropset');
  await first.locator('.set-pill').first().click();
  await first.getByRole('button', { name: 'Remover série 1', exact: true }).click();
  assert.equal(await second.inputValue(), 'dropset');
  assert.equal(await rir.inputValue(), '2');
  if (!await second.isVisible()) await first.locator('.set-pill').nth(1).click();
  await second.selectOption({ label: 'Normal' });
  await first.locator('.set-pill').first().click();
  await first.getByRole('button', { name: 'Remover série 1', exact: true }).click();
  assert.equal(await first.locator('.set-technique').count(), 1);
  await first.locator('.work-history summary').click();
  await first.locator('.history-btn').click();
  const history = page.locator('.history-session').first();
  await history.waitFor();
  assert.match(await history.innerText(), /Supersérie com Remada curvada/);
  assert.match(await history.innerText(), /Até a falha/);
  assert.match(await history.innerText(), /Drop set/);
  await checkWidth(page, 'histórico de técnicas');
}

async function techniques(page) {
  const sent = [];
  await page.route('**/api/workouts', route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: 'saved' } });
  });
  await page.goto(origin + '/?mode=standalone');
  const first = page.locator('.card').first();
  const focus = page.locator('.training-focus');
  const start = page.locator('#daily-entry button');
  const confirm = focus.locator('.focus-confirm');
  const title = focus.locator('.focus-title');
  const fields = focus.locator('.focus-set input');
  await first.locator('.work-extras summary').click();
  await first.locator('.pair-picker').selectOption({ label: 'Remada curvada' });
  await checkWidth(page, 'supersérie');
  await start.click();
  await focus.locator('.set-technique').selectOption('failure');
  await fields.first().fill('60');
  await fields.nth(1).fill('8');
  await focus.locator('.focus-drop').selectOption('1');
  await confirm.click();
  assert.equal(await focus.locator('.set-technique').inputValue(), 'dropset');
  assert.equal(await fields.first().inputValue(), '');
  await fields.first().fill('40');
  await fields.nth(1).fill('12');
  await confirm.click();
  assert.equal(await title.innerText(), 'Remada curvada');
  assert.equal(await focus.locator('.focus-clock').count(), 0);
  await fields.first().fill('27,5');
  await fields.nth(1).fill('10');
  await confirm.click();
  await focus.locator('.focus-clock').waitFor();
  await page.reload();
  await page.locator('#app > #rest-bar .rest-time').waitFor();
  await start.click();
  await focus.locator('.rest-skip').click();
  assert.equal(await title.innerText(), 'Supino reto com barra');
  await fields.first().fill('55');
  await fields.nth(1).fill('7');
  await confirm.click();
  assert.equal(await title.innerText(), 'Remada curvada');
  await fields.first().fill('25');
  await fields.nth(1).fill('9');
  await confirm.click();
  await focus.locator('.focus-title', { hasText: 'Desenvolvimento' }).waitFor();
  await focus.locator('.focus-exit').click();
  await page.locator('#dock-primary').click();
  const review = page.locator('#review');
  await review.waitFor();
  assert.match(await review.innerText(), /Até a falha/);
  assert.match(await review.innerText(), /Drop set/);
  assert.match(await review.innerText(), /Supersérie com Remada curvada/);
  await checkWidth(page, 'revisão de supersérie');
  assert.equal(sent.length, 0);
  await page.locator('#dock-primary').click();
  await page.getByRole('button', { name: 'Voltar à ficha' }).waitFor();
  assert.equal(sent.length, 1);
  const [a, b] = sent[0].args.exercises;
  assert.equal(a.supersetWith, b.name);
  assert.equal(b.supersetWith, a.name);
  assert.deepEqual(a.work[0], { kg: 60, reps: 8, rir: 0, type: 'failure' });
  assert.deepEqual(a.work[1], { kg: 40, reps: 12, type: 'dropset' });
  assert.equal(a.work[2].kg, 55);
  assert.equal(b.work.length, 2);
  assert.deepEqual(b.work.map(s => [s.kg, s.reps]), [[27.5, 10], [25, 9]]);
}

async function fourSets(page) {
  const posted = [];
  await page.route('**/api/workouts', route => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: 'saved' } });
  });
  await page.goto(origin + '/?mode=standalone');
  const start = page.locator('#daily-entry button');
  await start.click();
  for (let n = 1; n <= 4; n++) {
    assert.match(await page.locator('.focus-header').innerText(), new RegExp('Série ' + n + ' de 4'));
    const inputs = page.locator('.focus-set input');
    await inputs.first().fill(String(60 + n));
    await inputs.nth(1).fill('8');
    await page.locator('.focus-confirm').click();
    if (n === 4) break;
    await page.locator('.focus-clock').waitFor();
    if (n === 2) {
      await page.reload();
      await page.locator('#app > #rest-bar .rest-time').waitFor();
      await start.click();
    }
    assert.match(await page.locator('.focus-next').innerText(), new RegExp('Série ' + (n + 1) + ' de 4'));
    await page.locator('.rest-skip:visible').click();
  }
  await page.locator('.focus-title', { hasText: 'Remada curvada' }).waitFor();
  await page.locator('.focus-exit').click();
  await checkWidth(page, 'quatro séries');
  await page.locator('#dock-primary').click();
  await page.locator('#review').waitFor();
  assert.match(await page.locator('#review').innerText(), /Série 4: 64 kg/);
  assert.equal(posted.length, 0);
  await page.locator('#dock-primary').click();
  await page.getByRole('button', { name: 'Voltar à ficha' }).waitFor();
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].args.exercises[0].work.map(s => [s.kg, s.reps]), [[61, 8], [62, 8], [63, 8], [64, 8]]);
}

async function repeatAndLimit(page) {
  await page.goto(origin + '/?mode=standalone');
  const card = page.locator('.card.is-open').first();
  await card.locator('.work-history summary').click();
  await card.locator('.repeat').click();
  await card.locator('.focus-enter').click();
  const focus = page.locator('.training-focus');
  await focus.locator('.focus-set input').first().fill('');
  await focus.locator('.focus-confirm').click();
  await focus.locator('.rest-skip').click();
  assert.match(await focus.locator('.focus-header').innerText(), /Série 2/i);
  assert.equal(await card.locator('.step-input').first().inputValue(), '60');
  assert.equal(await focus.locator('.focus-set input').nth(1).inputValue(), '7');
  await focus.locator('.focus-confirm').click();
  await focus.locator('.focus-meta', { hasText: 'limite de 2' }).waitFor();
  assert.equal(await focus.locator('.focus-set').count(), 0);
  assert.equal(await card.locator('[data-error-path^="work["]').count(), 6);
}

async function run(browser, width, height, colorScheme, reducedMotion = 'no-preference', scenario = exercise) {
  const viewport = { width, height };
  const label = `${width}x${height} ${colorScheme} ${reducedMotion}`;
  const context = await browser.newContext({
    viewport, colorScheme, reducedMotion, isMobile: true, hasTouch: true, serviceWorkers: 'block',
    recordVideo: videos ? { dir: videos, size: viewport } : undefined,
  });
  const errors = [];
  try {
    await context.route('**/*', serve);
    if (context.routeWebSocket) await context.routeWebSocket(/.*/, socket => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.stack || error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await scenario(page);
    assert.equal(errors.length, 0, 'Erros no navegador');
    console.log('OK', scenario.name, label);
  } catch (error) {
    console.error(scenario.name, label, ...errors);
    throw error;
  } finally {
    await context.close();
  }
}

async function main() {
  if (videos) assert.ok(fs.statSync(videos).isDirectory(), 'Informe uma pasta de vídeo existente');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const catalog = api['/api/catalog'].catalog;
    const originalPlan = catalog.plan;
    try {
      catalog.workoutLimits = { sets: 20, exercises: 30, bytes: 65536, techniques: true };
      await run(browser, 390, 844, 'light', 'reduce', editTechniques);
      await run(browser, 320, 680, 'dark', 'reduce', techniques);
      if (process.argv[4] === 'techniques') return;
      catalog.plan = [{ ...originalPlan[0], p: '4×8 · 90 s' }, ...originalPlan.slice(1)];
      await run(browser, 320, 680, 'dark', 'reduce', fourSets);
    } finally {
      catalog.plan = originalPlan;
      delete catalog.workoutLimits;
    }
    await run(browser, 390, 844, 'light', 'no-preference', dailyReturn);
    if (process.argv[4] === 'daily') return;
    await run(browser, 390, 844, 'light', 'no-preference', confirmNod);
    if (process.argv[4] === 'nod') return;
    await run(browser, 390, 844, 'light', 'no-preference', finaleLayout);
    for (const scenario of [invalidRir, blockedMidnight, pendingEarlierExercise, offlineReturn, emptyMidnight, lateCapabilities, finishRepeated, afterSave, midnight]) {
      await run(browser, 390, 844, 'light', 'reduce', scenario);
    }
    const row = api['/api/catalog'].catalog.plan[0];
    const prescription = row.p;
    try {
      row.p = '';
      await run(browser, 390, 844, 'light', 'reduce', unplanned);
    } finally {
      row.p = prescription;
    }
    await run(browser, 390, 844, 'light', 'reduce', pendingLastSet);
    await run(browser, 320, 680, 'dark', 'reduce', dailyReturn);
    await run(browser, 430, 932, 'dark', 'no-preference', dailyReturn);
    await run(browser, 390, 844, 'light');
    await run(browser, 320, 680, 'dark');
    await run(browser, 390, 844, 'light', 'reduce');
    await run(browser, 320, 680, 'dark', 'reduce', fallbackShaping);
    const profile = api['/api/profile'];
    const onboarding = profile.onboarding;
    try {
      profile.onboarding = { needsOnboarding: true, completed: false };
      await run(browser, 390, 844, 'light', 'no-preference', unifiedShaping);
    } finally {
      profile.onboarding = onboarding;
    }
    const first = api['/api/catalog'].catalog.plan[0];
    const original = first.p;
    try {
      first.p = '3×10';
      await run(browser, 390, 844, 'dark', 'reduce', repeatAndLimit);
    } finally {
      first.p = original;
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
