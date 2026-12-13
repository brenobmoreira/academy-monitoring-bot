'use strict';

// node dev/check-shape-v2.cjs [playwright] [output directory] [quick|film|full] [staged PWA directory]
// All requests are fulfilled in memory, including scripts, API and WebSockets.
// No production origins, accounts, server or microphone are used.
const { chromium } = require(process.argv[2] || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const staged = process.argv[5];
const root = staged ? path.resolve(staged) : path.resolve(__dirname, '..');
const base = staged ? '/shape/' : '/';
const out = process.argv[3];
const mode = process.argv[4];
const sample = require('./sample-catalog.json');
const origin = 'https://shape.test';
const zone = 'America/Sao_Paulo';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format();
const { catalog, features, league, progress, detail } = require('./shape-v2/sample-day.cjs')(sample, today);
catalog.plan = [{ ...sample.plan[0], p: '2×8' }];

// Offline release check. Read the generated manifest as data, without running a service worker.
function checkStagedFiles() {
  const { createHash } = require('node:crypto');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const release = JSON.parse(sw.match(/^const RELEASE = (.+);$/m)[1]);
  const files = JSON.parse(sw.match(/^const FILES = (.+);$/m)[1]);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.scope, base);
  assert.equal(manifest.start_url, base + '?mode=standalone');
  const cached = new Set(files.map(([name]) => name));
  assert.equal(cached.size, files.length);
  for (const name of ['', '?mode=standalone', 'styles.css', 'register.js', 'src/app.js',
    'assets/shaping-hello.webp', 'assets/shaping-hello-motion.webp',
    'assets/shaping-cheer.webp', 'assets/shaping-cheer-motion.webp']) assert.ok(cached.has(name), name);
  const packaged = new Set(['sw.js']);
  for (const [url, expected] of files) {
    const name = url === '' || url === '?mode=standalone' ? 'index.html' : url;
    assert.match(name, /^(?:(?:assets|src)\/)?[\w.-]+$/);
    const bytes = fs.readFileSync(path.join(root, name));
    assert.equal('sha256-' + createHash('sha256').update(bytes).digest('base64'), expected, name);
    packaged.add(name);
  }
  const published = fs.readdirSync(root, {recursive:true, withFileTypes:true})
    .filter(entry => !entry.isDirectory())
    .map(entry => path.relative(root, path.join(entry.parentPath,entry.name)).split(path.sep).join('/'));
  assert.deepEqual(new Set(published), packaged);
  console.log('PWA', release.slice(0,12), packaged.size, 'files,', files.length, 'precache entries verified');
}

async function journey(browser, width, height, colorScheme, options = {}) {
  const { reduce, empty, noImage, enlarged } = options;
  const film = mode === 'film';
  const viewport = { width, height };
  const tag = width + '-' + colorScheme + (enlarged ? '-large' : '');
  const ctx = await browser.newContext({ viewport, colorScheme, hasTouch: true, isMobile: width < 900,
    serviceWorkers: 'block', reducedMotion: reduce ? 'reduce' : 'no-preference', timezoneId: zone,
    recordVideo: film ? { dir: out, size: viewport } : undefined });
  const page = await ctx.newPage();
  const posts = [], errors = [], renders = [], savedSessions = [];
  let onboard = true;
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(7000);
  const $ = s => page.locator(s);
  const pause = ms => page.waitForTimeout(film ? ms : 0);
  const snap = async (name, hold = 1000) => {
    await page.waitForTimeout(reduce ? 50 : 350);
    const gap = await page.evaluate(() => Math.max(document.documentElement.scrollWidth,
      document.body.scrollWidth) - document.documentElement.clientWidth);
    if (out && !film) await page.screenshot({ path: path.join(out, tag + '-' + name + '.png') });
    assert.ok(gap <= 1, name + ': horizontal overflow ' + gap);
    await pause(hold);
  };
  await ctx.routeWebSocket(/.*/, ws => ws.close());
  await ctx.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.startsWith(base) ? url.pathname.slice(base.length - 1) : url.pathname;
    if (url.href === 'https://telegram.org/js/telegram-web-app.js') return route.fulfill({ body: '', contentType: 'text/javascript' });
    if (url.origin !== origin) return route.abort();
    const send = json => route.fulfill({ json });
    if (req.method() !== 'GET') {
      posts.push(p);
      if (p === '/api/profile/onboarding-dismiss') {
        onboard = false;
        return send({ onboarding: { needsOnboarding: false, dismissed: true } });
      }
      if (p === '/api/workouts') {
        savedSessions.push(req.postDataJSON().args.complete);
        return send({ status: 'saved' });
      }
      return route.abort();
    }
    if (p === '/api/catalog') return send({ account: 'demo', catalog });
    if (p === '/api/capabilities') return send({ authMode: 'multi', storage: 'sqlite', features });
    if (p === '/api/profile') return send({ name: 'Alex', goals: {}, supportsProfileWrite: true,
      onboarding: { needsOnboarding: onboard, completed: !onboard } });
    if (p === '/api/progress') return send(progress(Number(url.searchParams.get('weeks')), empty));
    if (p === '/api/leagues') return send({ leagues: [{ ...league, month: today.slice(0, 7), myRank: empty ? 1 : 2, myPoints: empty ? 0 : 300 }] });
    if (p === '/api/leagues/turma') return send(detail(url.searchParams.get('month') || today.slice(0, 7), empty));
    if (p.startsWith('/api/')) return send({});
    if (!url.pathname.startsWith(base)) return route.fulfill({ status: 404, body: '' });
    if (p.startsWith('/assets/shaping-')) {
      renders.push(p);
      if (noImage) return route.abort();
    }
    const file = path.resolve(root, p === '/' ? 'index.html' : decodeURIComponent(p.slice(1)));
    if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ path: file });
  });
  try {
    await page.goto(origin + base + '?mode=standalone');
    await $('.objective-card').first().waitFor();
    await $('.pl-intro').waitFor({ state: 'detached' });
    if (enlarged) await page.evaluate(() => {
      const rules = new Set();
      for (const sheet of document.styleSheets) {
        const scale = list => Array.from(list).forEach(r => {
          if (r.cssRules) scale(r.cssRules);
          if (r.style && /^\d+(?:\.\d+)?px$/.test(r.style.fontSize)) rules.add(r.style);
        });
        scale(sheet.cssRules);
      }
      rules.forEach(style => { style.fontSize = (1.25 * parseFloat(style.fontSize)) + 'px'; });
    });
    if (noImage) {
      await $('.guide-face .shaping-studio').waitFor({ state: 'detached' });
      assert.ok(await $('.guide-face .dt-svg').isVisible());
    } else await $('.guide-face [data-studio="hello"]').waitFor();
    await snap('boas-vindas', 1350);
    await $('.objective-card').first().click();
    await $('.guide-face .shape[data-state="focused"]').waitFor();
    await snap('objetivo');
    await $('.onboarding-skip').click();
    await $('#daily-entry button').waitFor();
    await snap('treino');
    await $('#today-summary').click();
    await $('.today-totals').getByText('920 kcal').waitFor();
    await snap('hoje');
    await $('.today-panel button').last().click();
    const startTime = await page.evaluate(() => performance.now());
    await $('#daily-entry button').click();
    await $('.focus-confirm').waitFor();
    const elapsed = Math.round(await page.evaluate(() => performance.now()) - startTime);
    await snap('foco');
    await $('.focus-confirm').click();
    await $('.rest-skip:visible').waitFor();
    await snap('pausa');
    await $('.rest-skip:visible').click();
    await $('.focus-confirm').waitFor();
    await pause(600);
    await $('.focus-confirm').click();
    await $('.stroll-finale').waitFor();
    if (!noImage) await $('[data-studio="cheer"]').waitFor();
    await $('.stroll-skip').waitFor({ state: 'detached' });
    assert.match(await $('.stroll-finale').innerText(), /Falta salvar/i);
    await snap('fim');
    assert.deepEqual(posts, ['/api/profile/onboarding-dismiss']);
    await $('.stroll-finale-primary').click();
    await $('#review').waitFor();
    assert.equal(await $('[data-studio="cheer"]').count(), 0);
    assert.equal(await $('#review-complete').isChecked(), false);
    if (!empty) await $('.review-complete').click();
    assert.equal(await $('#review-complete').isChecked(), !empty);
    assert.deepEqual(savedSessions, []);
    await snap('conferir');
    await $('#dock-primary').click();
    await page.getByText('Treino salvo', { exact: true }).first().waitFor();
    assert.deepEqual(savedSessions, [!empty]);
    await snap('salvo');
    await page.getByRole('button', { name: 'Voltar à ficha' }).click();
    await $('#btn-progress').click();
    await $('.p5-progress-question').waitFor();
    await snap('progresso', 1400);
    for (const weeks of [4, 8, 12]) {
      await page.getByRole('button', { name: weeks + ' semanas', exact: true }).click();
      await $('.p5-progress-question').waitFor();
      if (empty) assert.equal(await $('.p5-progress-column').count(), 0);
      else {
        assert.equal(await $('.p5-progress-column').count(), weeks - 1);
        const collision = await $('.p5-progress-column small').evaluateAll(items => {
          const dates = items.filter(el => el.textContent.trim()).map(el => el.getBoundingClientRect());
          return dates.some((r, i) => i && dates[i - 1].right > r.left + 1);
        });
        assert.equal(collision, false, 'dates must not overlap');
      }
      if (weeks === 4) await snap('periodo');
    }
    await $('#btn-leagues').click();
    await $('.p6-league-row-btn').first().waitFor();
    await snap('ligas');
    await $('.p6-league-row-btn').first().click();
    await $('.p6-hero-rank').waitFor();
    assert.equal(await $('.p6-hero-rank').innerText(), empty ? '1º' : '2º');
    assert.match(await $('.p6-sharing').textContent(), /O que o grupo vê/);
    await snap('grupo', 1400);
    await $('#p6-month-prev').click();
    await $('.p6-season-window').waitFor();
    await $('#p6-month-current').click();
    await $('.p6-hero-rank').waitFor();
    await $('.p6-back-btn').first().click();
    await $('.p6-league-row-btn').first().waitFor();
    await $('#tab-workout').click();
    await $('#daily-entry button').waitFor();
    await pause(700);
    assert.deepEqual(posts, ['/api/profile/onboarding-dismiss', '/api/workouts']);
    assert.ok(renders.some(p => p.includes('hello')) && renders.some(p => p.includes('cheer')));
    if (reduce) assert.ok(!renders.some(p => p.includes('-motion')), 'reduced motion only loads stills');
    else if (!noImage) assert.ok(renders.includes('/assets/shaping-cheer-motion.webp'));
    assert.deepEqual(errors, []);
    console.log('OK', tag, options, 'one tap to focus', elapsed + ' ms');
  } catch (error) {
    if (out) await page.screenshot({ path: path.join(out, tag + '-error.png') });
    console.error(tag, errors, (await page.locator('body').innerText()).slice(0, 240));
    throw error;
  } finally {
    const video = page.video();
    await ctx.close();
    if (video) console.log('Video', await video.path());
  }
}

(async () => {
  if (staged) checkStagedFiles();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await journey(browser, 390, 844, 'light');
    if (mode === 'quick' || mode === 'film') return;
    await journey(browser, 320, 640, 'dark', { reduce: true });
    await journey(browser, 430, 932, 'light', { reduce: true, empty: true });
    await journey(browser, 390, 844, 'dark', { reduce: true, noImage: true });
    await journey(browser, 430, 932, 'dark');
    await journey(browser, 320, 680, 'light', { reduce: true, enlarged: true });
    await journey(browser, 1280, 800, 'light', { reduce: true });
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
