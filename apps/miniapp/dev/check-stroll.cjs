'use strict';
/**
 * Optional real-browser check of Ember's stroll (src/stroll.js), with an ALREADY installed
 * Playwright (no project dependency). Files and API calls are handled locally:
 *   node apps/miniapp/dev/check-stroll.cjs <absolute path to an existing playwright module>
 * Drives the whole workout at 390x844 in three launch modes: preview (no Telegram), Telegram (the
 * SDK is stubbed, nothing reaches a bot) and the standalone /shape/ pilot (its API is mocked).
 * Fails on any console error. Screenshots go to a fresh temporary directory.
 */
const { chromium } = require(process.argv[2] || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

const shots = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'shape-stroll-'));
const base = 'https://shape.test/apps/miniapp/';
const root = path.resolve(__dirname, '..');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'sample-catalog.json'), 'utf8'));
const blob = zlib.deflateRawSync(Buffer.from(JSON.stringify(SAMPLE), 'utf8'), { level: 9 }).toString('base64url');

const TELEGRAM_STUB = () => {
  const main = { params: {}, onClick(fn) { this.h = fn; }, setParams(p) { Object.assign(this.params, p); },
    setText(t) { this.params.text = t; }, show() {}, hide() {}, enable() {}, disable() {}, showProgress() {}, hideProgress() {} };
  window.Telegram = { WebApp: {
    platform: 'android', initData: '', colorScheme: 'light', themeParams: {}, version: '7.0',
    ready() {}, expand() {}, onEvent() {}, offEvent() {}, isVersionAtLeast: () => true,
    setHeaderColor() {}, setBackgroundColor() {}, showConfirm(t, cb) { cb(true); }, close() {},
    HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
    BackButton: { onClick() {}, offClick() {}, show() {}, hide() {} },
    MainButton: main,
    sendData(d) { window.__sent = (window.__sent || []).concat(d); },
  } };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function landIntro(page) {
  await page.locator('.card').first().waitFor();
  await sleep(1800);
  await page.evaluate(() => document.getAnimations().filter((a) => String(a.id).indexOf('pl-intro') === 0).forEach((a) => a.finish()));
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
}
const isOpen = (page, i) => page.locator('#view .card').nth(i).locator('.card-head').getAttribute('aria-expanded').then((v) => v === 'true');

/** Fills every planned set of the open card `i`, ending with focus leaving the last field. */
async function finishCard(page, i, mode) {
  const card = () => page.locator('#view .card').nth(i);
  if (!(await isOpen(page, i))) await card().locator('.card-head').click();
  const n = await card().evaluate((el) => {
    const p = el.querySelector('.ref-box b');
    const m = /^\s*(\d+)\s*[x×]/.exec(p ? p.textContent : '');
    return m ? Number(m[1]) : 1;
  });
  for (let j = 0; j < n; j++) {
    if (j > 0) await card().getByRole('button', { name: 'Adicionar série ' + (j + 1), exact: true }).click();
    const f = card().locator('.step-input');
    await f.nth(j * 3).fill('40');
    await f.nth(j * 3 + 1).fill('10');
  }
  await card().locator('.step-input').nth((n - 1) * 3 + 1).press('Enter'); // keyboard "done": blur
  if (mode !== 'standalone') return;
  // Manually entered sets each need their own confirmation. Only the last starts the stroll.
  const confirm = card().locator('.confirm-set-btn');
  if (n > 1) {
    assert.equal(await confirm.innerText(), 'Voltar à série 1', 'editing the last set cannot skip pending sets');
    await confirm.click();
  }
  for (let j = 1; j < n; j++) {
    assert.ok((await confirm.innerText()).startsWith('Confirmar série ' + j), 'confirm the pending set in order');
    await confirm.click();
    await page.locator('#rest-bar .rest-skip').click();
    assert.equal(await page.locator('.stroll-skip').count(), 0);
  }
  assert.equal(await confirm.innerText(), 'Concluir exercício');
  await confirm.click();
}

async function expectHeaderMascot(page) {
  await page.waitForFunction(() => {
    const orb = document.getElementById('shape');
    if (!orb || orb.hasAttribute('data-handoff') || orb.hasAttribute('data-vacant') ||
        document.querySelector('.orb-glider')) return false;
    const box = orb.getBoundingClientRect();
    const style = getComputedStyle(orb);
    return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight &&
      style.visibility === 'visible' && Number(style.opacity) > 0;
  }, null, { timeout: 3000 });
}

async function run(browser, mode, opts = {}) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
    colorScheme: opts.scheme || 'light', reducedMotion: opts.reduced ? 'reduce' : 'no-preference',
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await context.routeWebSocket(/.*/, ws => ws.close());
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (!url.href.startsWith(base) || route.request().method() !== 'GET') return route.abort();
      const relative = decodeURIComponent(url.pathname.slice(new URL(base).pathname.length));
      const file = path.resolve(root, relative || 'index.html');
      if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        return route.fulfill({ status: 404, body: '' });
      }
      return route.fulfill({ path: file });
    });
    await page.route('https://telegram.org/**', (route) => route.fulfill({ body: '', contentType: 'text/javascript' }));
    let url = base;
    if (mode === 'telegram') {
      await page.addInitScript(TELEGRAM_STUB);
      url = base + '#v=workout&c=' + blob;
    } else if (mode === 'standalone') {
      const posts = [];
      await page.route('**/api/profile*', route => route.fulfill({ json: { onboarding: { completed: true, needsOnboarding: false } } }));
      await page.route('**/api/capabilities*', route => route.fulfill({ json: { authMode: 'multi', features: {} } }));
      page.__posts = posts;
      await page.route('**/api/catalog', (route) => route.fulfill({ json: { account: 'luan', catalog: Object.assign({}, SAMPLE, { view: 'workout' }) } }));
      await page.route('**/api/workouts', (route) => { posts.push(route.request().postData()); route.fulfill({ json: { status: 'saved' } }); });
      url = base + '?mode=standalone';
    }
    await page.goto(url);
    await landIntro(page);
    const tag = mode + (opts.reduced ? '-reduced' : '') + (opts.scheme === 'dark' ? '-dark' : '');
    const shot = (name) => page.screenshot({ path: path.join(shots, tag + '-' + name + '.png') });

    // Exercise 1 -> 2, watched frame by frame.
    await finishCard(page, 0, mode);
    await page.locator('.stroll-skip').waitFor({ timeout: 10000 });
    const t0 = Date.now();
    const borrowed = await page.evaluate(() => document.querySelectorAll('.orb-glider').length);
    assert.equal(borrowed, opts.reduced ? 0 : 1, 'one travelling body (none under reduced motion)');
    if (!opts.reduced) {
      await sleep(Math.max(0, 600 - (Date.now() - t0)));
      if (opts.frames) await shot('1-walk-fold');
      await sleep(Math.max(0, 1500 - (Date.now() - t0)));
      if (opts.frames) await shot('2-sentence');
      await sleep(Math.max(0, 2350 - (Date.now() - t0)));
      if (opts.frames) await shot('3-pull');
    }
    await page.locator('.stroll-skip').waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await isOpen(page, 0), false, 'finished card stamped closed');
    assert.equal(await isOpen(page, 1), true, 'next exercise open');
    assert.equal(await page.locator('.stroll-ghosts').count(), 0);
    if (mode === 'standalone') {
      await expectHeaderMascot(page);
    } else if (!opts.reduced) {
      await sleep(700); // let the spring settle
      const gap = await page.evaluate(() => {
        const g = document.querySelector('.orb-glider').getBoundingClientRect();
        const c = document.querySelectorAll('#view .card')[1].getBoundingClientRect();
        return { dx: (g.left + g.width / 2) - (c.right - 22), dy: (g.top + g.height / 2) - (c.top - 2) };
      });
      assert.ok(Math.abs(gap.dx) < 3 && Math.abs(gap.dy) < 3, 'Ember perches on the new card: ' + JSON.stringify(gap));
    }
    await shot('4-next-card');

    // The rest: tap to skip each beat.
    const count = await page.locator('#view .card').count();
    for (let i = 1; i < count; i++) {
      await finishCard(page, i, mode);
      if (i < count - 1) {
        // Skip is transient. Arm the action as soon as the set is entered
        // instead of delaying the tap while the animation runs.
        if (!opts.reduced) {
          await page.locator('.stroll-skip').click({ timeout: 10000 });
        }
        await page.waitForFunction((k) => {
          const head = document.querySelectorAll('#view .card')[k].querySelector('.card-head');
          return head.getAttribute('aria-expanded') === 'true' && !document.querySelector('.stroll-skip');
        }, i + 1, { timeout: 6000 });
        if (mode === 'standalone') await expectHeaderMascot(page);
      }
    }
    await page.locator('.stroll-finale').waitFor({ timeout: 10000 });
    await sleep(opts.reduced ? 400 : 2400);
    await shot('5-finale');
    assert.equal(await page.locator('.stroll-skip').count(), 0, 'finale intro over');
    await page.getByRole('button', { name: 'Revisar e salvar' }).click();
    await page.locator('#review').waitFor({ state: 'visible' });
    if (mode === 'standalone') {
      await page.locator('#dock-primary').click();
      await sleep(800);
      assert.equal(page.__posts.length, 1, 'saved through the standalone API');
    } else if (mode === 'telegram') {
      await page.evaluate(() => window.Telegram.WebApp.MainButton.h());
      assert.equal(await page.evaluate(() => (window.__sent || []).length), 1, 'sendData called once');
    }
    assert.deepEqual(errors, [], 'no console errors');
    return tag;
  } catch (error) {
    error.message = mode + (opts.reduced ? ' reduced' : '') + ' ' + (opts.scheme || 'light') + ': ' + error.message;
    throw error;
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true, channel: process.env.SHAPE_CHROME_CHANNEL || undefined });
  try {
    const done = [];
    done.push(await run(browser, 'preview', { frames: true }));
    done.push(await run(browser, 'telegram'));
    done.push(await run(browser, 'standalone'));
    done.push(await run(browser, 'standalone', { reduced: true }));
    done.push(await run(browser, 'preview', { reduced: true }));
    done.push(await run(browser, 'preview', { scheme: 'dark' }));
    console.log('stroll check ok:', done.join(', '), shots);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
