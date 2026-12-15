'use strict';

// node apps/miniapp/dev/measure-workout.cjs <playwright> <staged-package> [chromium|webkit] [samples]
// Reuse the isolated browser/fixture. No server, real profile, network or cached API.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { gzipSync } = require('node:zlib');
const { run, sample, trainingDay, workoutLimits, origin, base } = require('./check-exercise-guides.cjs');

const delay = 1500;

function median(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round((sorted[middle] + sorted[sorted.length - 1 - middle]) / 2);
}

async function measure(page, env, offline, interact) {
  const plan = sample.plan.map((row, i) => i ? row : {
    ...row, e: 'Agachamento livre', g: 'Quadríceps', p: '2×6–10 · RIR 0–1 · 150 s', l: '45 kg × 7',
  });
  const snapshot = {
    account: 'demo', loginId: 'fixture',
    catalog: { ...sample, plan, view: 'workout', today: trainingDay(),
      workoutLimits: workoutLimits() },
  };
  env.api['/api/catalog'] = snapshot;
  await page.addInitScript(({ offline, snapshot, delay }) => {
    if (location.protocol !== 'https:') return;
    window.probeCatalogCalls = 0;
    if (offline) {
      localStorage.setItem('shape-standalone:session:v1', JSON.stringify(snapshot));
      Object.defineProperty(navigator, 'onLine', { get: () => false });
    }
    const original = fetch;
    window.fetch = function (url, init) {
      if (url === '/api/catalog') {
        window.probeCatalogCalls++;
        if (offline) return new Promise((resolve, reject) => {
          setTimeout(() => reject(new TypeError('offline fixture')), delay);
        });
      }
      return original.call(this, url, init);
    };
    const observer = new MutationObserver(() => {
      const btn = document.querySelector('.card.is-open .confirm-set-btn');
      if (!btn || !btn.getBoundingClientRect().width) return;
      observer.disconnect();
      requestAnimationFrame(() => { window.probeMs = performance.now(); });
    });
    observer.observe(document, { subtree: true, childList: true });
  }, { offline, snapshot, delay });

  await page.goto(origin + base + '?mode=standalone');
  await page.waitForFunction(() => window.probeMs > 0);
  const result = await page.evaluate(() => ({
    ms: Math.round(window.probeMs), requests: window.probeCatalogCalls,
    exercises: window.ShapeExerciseGuides.library.length,
  }));
  if (!interact) return result;

  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  await page.evaluate(() => document.fonts.ready);
  const card = page.locator('.card.is-open').first();
  result.initialFree = await card.evaluate(el => Math.round(document.querySelector('#dock').getBoundingClientRect().top -
    el.querySelector('.confirm-set-btn').getBoundingClientRect().bottom));
  const dimensions = () => card.evaluate(el => {
    el.scrollIntoView({ block: 'start', behavior: 'instant' });
    const box = el.getBoundingClientRect();
    const confirm = el.querySelector('.confirm-set-btn');
    const b = confirm.getBoundingClientRect();
    const dock = document.querySelector('#dock').getBoundingClientRect();
    const clear = [b.left + 3, b.x + b.width / 2, b.right - 3]
      .every(x => confirm.contains(document.elementFromPoint(x, b.y + b.height / 2)));
    return { height: Math.round(box.height), free: Math.round(dock.top - b.bottom), clear };
  });
  result.compact = await dimensions();
  const inputs = card.locator('.step-input');
  await inputs.nth(0).fill('102,5');
  await inputs.nth(1).fill('10');
  await inputs.nth(1).blur();
  await card.locator('.series-extra summary').first().tap();
  await inputs.nth(2).fill('1');
  await inputs.nth(2).blur();
  result.withRir = await dimensions();
  result.current = await card.locator('.set-pill.is-current').allTextContents();
  await card.locator('.confirm-set-btn').tap();
  await page.locator('#rest-bar').waitFor();
  result.restAfterOneTap = await page.locator('#rest-bar').isVisible();
  assert.equal(result.restAfterOneTap, true);
  return result;
}

async function main() {
  const [, , pw, stage, engine = 'chromium', repetitions = '5'] = process.argv;
  const dir = path.resolve(stage);
  const n = Number(repetitions);
  assert.ok(Number.isInteger(n) && n > 0 && n <= 30);
  const browser = await require(pw)[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  try {
    const guide = fs.readFileSync(path.join(dir, 'exercise-guides.js'));
    console.log(JSON.stringify({ engine, version: browser.version(), n, delay, guideGzip: gzipSync(guide).length }));
    for (const [width, height, colorScheme] of [[320, 680, 'dark'], [390, 844, 'light']]) {
      const screen = { width, height, colorScheme, reducedMotion: 'reduce' };
      for (const offline of [false, true]) {
        const trials = [];
        for (let i = 0; i < n; i++) {
          await run(browser, screen, async (page, env) => {
            trials.push(await measure(page, env, offline, i === 0));
          }, dir);
        }
        const times = trials.map(t => t.ms);
        const { ms, ...details } = trials[0];
        console.log(JSON.stringify({ width, height, offline, medianMs: median(times), times, ...details }));
      }
    }
  } finally {
    await browser.close();
  }
}
if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
