'use strict';

// node dev/check-repeat-meal.cjs [playwright] [existing screenshot directory]
const { chromium } = require(process.argv[2] || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const origin = 'https://shape.test';
const catalog = {
  ...require('./sample-catalog.json'),
  today: new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(),
  fav: ['Frango com legumes'], fu: ['g'],
  fv: [[0, 0, 100, 128, 2.5, 28.1, 0.2, null, null]],
};

async function check(browser, width, height, colorScheme) {
  const context = await browser.newContext({
    viewport: { width, height }, colorScheme, isMobile: true, hasTouch: true,
    reducedMotion: 'reduce', serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo',
  });
  const meals = [], water = [], errors = [];
  try {
    await context.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.href === 'https://telegram.org/js/telegram-web-app.js') return route.fulfill({ body: '' });
      if (url.origin !== origin) return route.abort();
      if (req.method() === 'POST') {
        if (url.pathname === '/api/meals') meals.push(req.postDataJSON());
        else if (url.pathname === '/api/water') water.push(req.postDataJSON());
        else return route.abort();
        return route.fulfill({ json: { status: 'saved' } });
      }
      if (url.pathname === '/api/catalog') return route.fulfill({ json: {
        account: 'demo', catalog: { ...catalog, view: url.search ? 'food' : 'workout' },
      } });
      if (url.pathname === '/api/profile') return route.fulfill({ json: {
        name: 'Demo', goals: {}, onboarding: { needsOnboarding: false, completed: true },
      } });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { authMode: 'multi', features: {} } });
      const file = path.resolve(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
      if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        return route.fulfill({ status: 404, body: '' });
      }
      return route.fulfill({ path: file });
    });
    await context.routeWebSocket(/.*/, socket => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(e.message));
    const snap = async name => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
      if (process.argv[3]) await page.screenshot({ path: path.join(process.argv[3], 'meal-' + width + '-' + name + '.png') });
    };
    const dock = page.locator('#dock-primary');
    const confirm = async label => {
      await dock.click();
      await page.locator('#dock-primary').filter({ hasText: label }).click();
    };
    await page.goto(origin + '/?mode=standalone');
    await page.locator('.pl-intro').waitFor({ state: 'detached' });
    await page.locator('#tab-food').click();
    await page.locator('#meal-choices').getByText('Almoço', { exact: true }).click();
    await page.locator('#meal-search').fill('arroz');
    await page.locator('button.result').filter({ hasText: 'Arroz branco cozido' }).click();
    await page.getByLabel('Quantidade', { exact: true }).fill('120');
    await page.getByText('Pôr no prato', { exact: true }).click();
    await page.locator('.seg').getByText('Favorita', { exact: true }).click();
    await page.locator('.chip.fav').first().click();
    await confirm('Salvar refeição');
    await page.locator('#repeat-meal').waitFor();
    await page.reload();
    await page.locator('.pl-intro').waitFor({ state: 'detached' });
    await page.locator('#tab-food').click();
    await page.locator('#repeat-meal').waitFor();
    await snap('repetir');
    await page.locator('#repeat-meal').click();
    const qty = page.locator('.plate-qty-input');
    assert.equal(await qty.inputValue(), '120');
    await qty.fill('180');
    await page.getByLabel('Mais meia porção').click();
    await page.getByLabel('Tirar Arroz branco cozido do prato').click();
    assert.equal(await qty.count(), 0);
    await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
    assert.equal(await qty.inputValue(), '180');
    assert.match(await page.locator('.balance-title').textContent(), /prévia/);
    assert.equal(meals.length, 1);
    await snap('prato');
    await page.locator('#meal-water').click();
    const box = await page.locator('.water-box').boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= height, 'água em tela');
    await page.locator('[data-water-add="0.25"]').click();
    await snap('agua');
    assert.ok(await page.locator('#water-send').evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'Revisar água livre enquanto Desfazer aparece');
    await page.locator('#water-send').click();
    await snap('revisao-agua');
    await dock.filter({ hasText: 'Salvar água' }).click();
    await page.locator('.standalone-nutrition-status').waitFor();
    assert.match(await page.locator('.standalone-nutrition-status').innerText(), /Água salva em \d\d\/\d\d/);
    assert.equal(water.length, 1);
    assert.equal(meals.length, 1);
    assert.equal(await qty.inputValue(), '180');
    await dock.click();
    await page.locator('#review').waitFor();
    await snap('revisao');
    await dock.filter({ hasText: 'Salvar refeição' }).click();
    await page.locator('#repeat-meal').waitFor();
    assert.equal(meals.length, 2);
    assert.match(await page.locator('.standalone-nutrition-status').innerText(), /Refeição salva em \d\d\/\d\d/);
    assert.notEqual(meals[0].id, meals[1].id);
    assert.equal(meals[1].args.items[0].qty, 180);
    assert.equal(meals[1].args.items[1].portions, 1.5);
    assert.deepEqual(errors, []);
    console.log('OK', width, height, colorScheme);
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await check(browser, 390, 844, 'light');
    await check(browser, 320, 640, 'dark');
    await check(browser, 430, 932, 'light');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
