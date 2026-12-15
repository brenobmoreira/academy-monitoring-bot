'use strict';

// node apps/miniapp/dev/check-pwa-upgrade.cjs <playwright> <old stage> <new stage> [chromium|webkit]
// Both directories must be trusted outputs of scripts/stage-shape.mjs.
// The real service worker needs a secure context. Bind only to an ephemeral loopback
// port, with a synthetic API. Neither version can reach an actual Shape account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const [pw, beforeDir, afterDir, engine = 'chromium'] = process.argv.slice(2);
const api = {
  '/api/catalog': { account: 'demo', catalog: { ...require('./sample-catalog.json'), view: 'workout' } },
  '/api/profile': {
    name: 'Demo', supportsProfileWrite: true, goals: {},
    onboarding: { needsOnboarding: false, completed: true },
  },
  '/api/capabilities': { authMode: 'multi', storage: 'sqlite', features: {} },
};
const types = {
  '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

function bundle(dir) {
  const script = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
  const id = script.match(/const RELEASE = "([0-9a-f]{64})"/)[1];
  const assets = JSON.parse(script.match(/const FILES = (\[[\s\S]*?\]);/)[1]);
  const files = new Map();
  for (const [key] of [...assets, ['sw.js']]) {
    const url = new URL(key, 'http://localhost/shape/');
    assert.equal(url.origin, 'http://localhost');
    assert.ok(url.pathname.startsWith('/shape/'));
    const filename = url.pathname.slice(7) || 'index.html';
    const absolute = path.resolve(dir, filename);
    assert.ok(absolute.startsWith(path.resolve(dir) + path.sep));
    files.set(url.pathname + url.search, { data: fs.readFileSync(absolute), type: types[path.extname(filename)] });
  }
  return { id, name: 'shape-standalone-shell-' + id, files };
}

async function verifyCache(page, version) {
  const urls = await page.evaluate(async name => {
    const cache = await caches.open(name);
    return (await cache.keys()).map(request => {
      const url = new URL(request.url);
      return url.origin === location.origin ? url.pathname + url.search : 'external';
    });
  }, version.name);
  assert.deepEqual(urls.sort(), [...version.files.keys()].filter(k => k !== '/shape/sw.js').sort());
  assert.ok(urls.length > 10 && !urls.some(url => url.includes('/api/')));
}

async function waitForWorker(page, expected, waiting = false) {
  const until = Date.now() + 20000;
  do {
    const ok = await page.evaluate(async ({ expected, waiting }) => {
      const registration = await navigator.serviceWorker.getRegistration('/shape/');
      if (registration?.active?.state !== 'activated') return false;
      const names = await caches.keys();
      return names.includes(expected) && (waiting
        ? registration.waiting?.state === 'installed'
        : names.length === 1 && !registration.waiting);
    }, { expected, waiting });
    if (ok) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < until);
  assert.fail('Service worker não chegou ao estado ' + (waiting ? 'instalado' : 'ativo') + ' para ' + expected);
}

async function main() {
  assert.ok(pw && beforeDir && afterDir && ['chromium', 'webkit'].includes(engine));
  const playwright = require(pw);
  const before = bundle(beforeDir);
  const after = bundle(afterDir);
  assert.notEqual(before.id, after.id);
  let current = before;
  let origin;
  const posts = [];
  const errors = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'");
    if (req.headers.host !== origin.slice(7)) return res.writeHead(403).end();
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return res.writeHead(403).end();
    if (url.pathname === '/control') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Controle</title>');
    if (url.pathname.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && url.pathname === '/api/workouts') {
        let data = '';
        for await (const block of req) data += block;
        posts.push({ data, owner: req.headers['x-shape-account'] });
        return res.end(JSON.stringify({ status: 'saved' }));
      }
      if (req.method !== 'GET') errors.push(req.method + ' ' + url.pathname);
      return res.end(JSON.stringify(api[url.pathname] || {}));
    }
    const file = current.files.get(url.pathname + url.search);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': file.type || 'application/octet-stream' }).end(file.data);
  });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    browser = await playwright[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', timezoneId: 'America/Sao_Paulo',
    });
    context.setDefaultTimeout(15000);
    // Leave browser requests untouched so the actual worker handles navigation.
    context.on('request', request => {
      if (!request.url().startsWith(origin + '/')) errors.push('external request');
    });
    context.on('weberror', error => errors.push(error.error().message));
    const control = await context.newPage();
    await control.goto(origin + '/control');
    const install = await context.newPage();
    await install.goto(origin + '/shape/');
    await waitForWorker(install, before.name);
    await install.close();
    const page = await context.newPage();
    await page.goto(origin + '/shape/');
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), origin + '/shape/sw.js');
    await verifyCache(page, before);
    await page.locator('.confirm-set-btn').first().click();
    await page.locator('.rest-skip:visible').click();
    console.log('OK', engine, 'versão anterior controlada', before.id.slice(0, 12));

    current = after;
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    await waitForWorker(page, after.name, true);
    await page.locator('.sw-update-btn').waitFor();
    await verifyCache(page, after);
    assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), [before.name, after.name].sort());
    console.log('OK atualização aguardando, ambos os caches contêm apenas arquivos públicos');

    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await page.locator('#dock-primary').click();
    await page.locator('#review').waitFor();
    await page.locator('#dock-primary').click();
    await page.getByRole('button', { name: 'Voltar à ficha' }).click();
    const queue = tab => tab.evaluate(() => Object.keys(localStorage).filter(
      k => k.startsWith('shape-standalone:queue:')).map(k => localStorage.getItem(k)));
    const saved = await queue(page);
    assert.equal(saved.length, 1);
    assert.equal(posts.length, 0);
    const expected = JSON.parse(saved[0]).json;
    assert.ok(expected && JSON.parse(expected).args.exercises.length);
    await page.locator('#daily-entry button').click();
    await page.locator('.focus-set input').first().fill('72,5');
    await page.locator('.focus-exit').click();
    await page.close();

    await waitForWorker(control, after.name);
    const next = await context.newPage();
    await next.goto(origin + '/shape/');
    await next.locator('.account-avatar.is-offline').waitFor();
    await next.getByRole('button', { name: 'Voltar à ficha' }).click();
    await next.locator('#daily-entry button').click();
    assert.equal(await next.locator('.focus-set input').first().inputValue(), '72,5');
    assert.deepEqual(await queue(next), saved);
    assert.equal(posts.length, 0);
    console.log('OK', after.id.slice(0, 12), 'reabertura offline com a fila original e o rascunho posterior');

    await context.setOffline(false);
    await next.evaluate(() => { dispatchEvent(new Event('online')); dispatchEvent(new Event('online')); });
    await next.getByRole('button', { name: 'Voltar à ficha' }).waitFor();
    await next.getByRole('button', { name: 'Voltar à ficha' }).click();
    await next.reload();
    await next.locator('#daily-entry button').click();
    assert.equal(await next.locator('.focus-set input').first().inputValue(), '72,5');
    assert.deepEqual(await queue(next), []);
    assert.deepEqual(posts, [{ owner: 'demo', data: expected }]);
    await verifyCache(next, after);
    assert.deepEqual(errors, []);
    console.log('OK 1 POST idêntico, rascunho preservado, nenhuma resposta privada em cache');
  } finally {
    if (browser) await browser.close();
    server.close();
    server.closeAllConnections();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
