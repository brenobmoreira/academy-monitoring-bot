'use strict';

// node apps/miniapp/dev/check-beta.cjs [playwright-module] [optional-existing-screenshot-dir]
// SHAPE_TEST_BROWSER=webkit|chromium. No HTTP listener, user profile or deployed database.
// Static resources come from the staged package even when simulated API connectivity is off.
// Service-worker installation and cache integrity are covered separately in the Node suite.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { pathToFileURL } = require('node:url');
const playwright = require(process.argv[2] || 'playwright');
const output = process.argv[3];
const repo = path.resolve(__dirname, '../../..');
const origin = 'https://shape.test';
const home = origin + '/shape/';
const engine = process.env.SHAPE_TEST_BROWSER || 'chromium';
const isApple = engine === 'webkit';
const prefix = 'shape-standalone:queue:v1:';

function startApi() {
  const cwd = path.join(repo, 'services/agent');
  const python = process.env.SHAPE_TEST_PYTHON || path.join(cwd, '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const child = spawn(python, ['-u', 'scripts/shape_beta_fixture.py'], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, PYTHONPATH: path.join(cwd, 'src'), PYTHONUTF8: '1' },
  });
  const waiting = new Map();
  let next = 0;
  let failed;
  let exited = false;
  let resolveStopped;
  const stopped = new Promise(resolve => { resolveStopped = resolve; });
  const rl = createInterface({ input: child.stdout });
  function fail(err) {
    if (!failed) failed = err;
    for (const { reject, timer } of waiting.values()) {
      clearTimeout(timer);
      reject(failed);
    }
    waiting.clear();
  }
  function finish(exit) {
    if (exited) return;
    exited = true;
    rl.close();
    resolveStopped(exit);
  }
  function read(id) {
    if (failed) return Promise.reject(failed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('Timeout na API isolada')), id === 0 ? 120000 : 45000);
      waiting.set(id, { resolve, reject, timer });
    });
  }
  const ready = read(0);
  child.once('error', err => {
    fail(err);
    finish({ code: null, signal: null, error: err });
  });
  child.once('close', (code, signal) => {
    fail(new Error('A API isolada encerrou antes da resposta'));
    finish({ code, signal, error: null });
  });
  child.stdin.on('error', err => {
    if (!exited) fail(err);
  });
  rl.on('line', line => {
    let data;
    try { data = JSON.parse(line); } catch { return fail(new Error('Resposta inválida da API isolada')); }
    const id = data.ready === true ? 0 : data.id;
    const entry = waiting.get(id);
    if (!entry) return fail(new Error('Resposta sem requisição'));
    clearTimeout(entry.timer);
    waiting.delete(id);
    entry.resolve(data);
  });
  return {
    ready,
    request(payload) {
      const id = ++next;
      const response = read(id);
      if (!failed && !exited && !child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
      }
      return response;
    },
    async close({ requireZero = true } = {}) {
      let timer;
      try {
        if (!exited) {
          if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
          timer = setTimeout(() => child.kill(), 35000);
        }
        const exit = await stopped;
        if (requireZero) {
          if (exit.error) throw exit.error;
          assert.equal(exit.code, 0, 'API isolada não encerrou normalmente');
          assert.equal(exit.signal, null, 'API isolada encerrada por sinal');
        }
      } finally {
        clearTimeout(timer);
        rl.close();
      }
    },
  };
}

async function run(browser, root, api, codes) {
  const context = await browser.newContext({
    viewport: isApple ? { width: 390, height: 844 } : { width: 320, height: 680 },
    isMobile: true, hasTouch: true, locale: 'pt-BR', colorScheme: isApple ? 'light' : 'dark',
    reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const calls = [];
  const errors = [];
  let offline = false;
  let step = 'início';
  let cookieContext = false;
  const count = (method, pathname) => calls.filter(c => c.method === method && c.pathname === pathname).length;
  context.setDefaultTimeout(18000);
  context.on('weberror', event => errors.push(event.error().message));
  const page = await context.newPage();
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.route('**/*', async route => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      const pathname = url.pathname;
      if (url.origin !== origin) {
        errors.push('Origem externa');
        return await route.abort();
      }
      if (url.searchParams.has('invite')) errors.push('Código de convite enviado na URL');
      if (pathname.startsWith('/api/')) {
        if (offline) return await route.abort('internetdisconnected');
        const method = request.method();
        const headers = await request.allHeaders();
        if (isApple && !headers.cookie) {
          // Playwright WebKit can omit the cookie header for a routed fetch.
          const cookies = await context.cookies(request.url());
          if (cookies.length) {
            headers.cookie = cookies.map(c => c.name + '=' + c.value).join('; ');
            if (!cookieContext) console.log('Cookies da própria URL obtidos via contexto');
            cookieContext = true;
          }
        }
        const response = await api.request({ method, path: pathname + url.search, headers, body: request.postData() || '' });
        const { status, body } = response;
        calls.push({ method, pathname, status });
        if (status >= 500) errors.push(pathname + ' HTTP ' + status);

        return await route.fulfill({ status, headers: response.headers, body });
      }
      const file = path.resolve(root, decodeURIComponent(pathname.slice('/shape/'.length)) || 'index.html');
      if (!pathname.startsWith('/shape/') || !file.startsWith(root + path.sep) ||
          !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        if (pathname !== '/favicon.ico') errors.push('Arquivo ausente ' + pathname);
        return await route.fulfill({ status: 404, body: '' });
      }
      return await route.fulfill({ path: file });
    } catch (error) {
      if (!page.isClosed()) errors.push(error.message);
      await route.abort().catch(() => {});
    }
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const visible = selector => page.locator(selector).first().waitFor({ state: 'visible' });
  const assertInViewport = async (locator, message) => {
    assert.ok(await locator.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), message);
  };
  const snapshot = async label => {
    step = label;
    await page.evaluate(() => document.fonts.ready);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, label + ' excedeu a largura em ' + overflow + 'px');
    if (output) await page.screenshot({ path: path.join(output, engine + '-' + label + '.png') });
    console.log('OK', label);
  };
  const waitResponse = (method, path) => page.waitForResponse(
    r => r.request().method() === method && new URL(r.url()).pathname === '/api/' + path);
  async function openInvite(code) {
    await page.goto(home + '#invite=' + encodeURIComponent(code));
    await visible('#standalone-signup-user');
    assert.equal(new URL(page.url()).hash, '', 'Convite ficou na URL');
    await visible('#auth-v4-vip-pass');
  }
  async function signup(user, remember, expected) {
    const rememberBox = page.locator('#standalone-remember-signup');
    await rememberBox.waitFor();
    assert.ok(!await rememberBox.isChecked());
    await page.locator('#standalone-signup-user').fill(user);
    await page.locator('#standalone-display-name').fill('Teste local');
    for (const id of ['#standalone-password', '#standalone-password-confirm']) {
      await page.locator(id).fill('Conta-ficticia-123');
    }
    if (remember) await rememberBox.check();
    const [sent] = await Promise.all([
      waitResponse('POST', 'signup'),
      button('Criar minha conta').click(),
    ]);
    assert.equal(sent.status(), expected);
    if (expected !== 201) {
      await page.locator('.standalone-signup').getByText(/convite.*inválido/i).first().waitFor();
      return;
    }
    await visible('.onboarding-skip');
    const cookies = (await context.cookies(origin + '/api/catalog')).filter(c => c.httpOnly && c.secure);
    assert.equal(cookies.length, 1);
    const ttl = cookies[0].expires - Date.now() / 1000;
    assert.ok(Math.abs(ttl - (remember ? 604800 : 28800)) < 120, 'Expiração do cookie inesperada');
    assert.ok(!await page.evaluate(() => Object.values(localStorage).some(s => s.includes('Conta-ficticia-123'))));
  }
  async function addExercise(query, name) {
    const session = page.locator('.p5-session-card').last();
    if (!(await session.locator('.p5-picker-search').isVisible())) {
      await session.getByRole('button', { name: '+ Adicionar exercício', exact: true }).click();
    }
    await session.locator('.p5-picker-search').fill(query);
    await session.locator('.p5-picker-item').filter({ hasText: name }).first().click();
    const ex = session.locator('.p5-ex-card').last();
    const sets = ex.locator('input[aria-label^="Séries de "]');
    if (!await sets.isVisible()) await ex.locator('summary').click();
    await sets.fill('1');
  }
  async function record(index, kg, reps) {
    const card = page.locator('#view .card').nth(index);
    if (!(await card.locator('.work-row').first().isVisible())) await card.locator('.card-name').click();
    const row = card.locator('.work-row:visible').first();
    await row.locator('.step-input').nth(0).fill(String(kg));
    await row.locator('.step-input').nth(1).fill(String(reps));
    await card.locator('.confirm-set-btn').click();
    const skip = page.locator('#rest-bar .rest-skip');
    if (await skip.isVisible()) await skip.click();
  }
  async function history(name) {
    return page.evaluate(async name => {
      const { account } = JSON.parse(localStorage.getItem('shape-standalone:session:v1'));
      const r = await fetch('/api/exercises/history?name=' + encodeURIComponent(name) + '&limit=10',
        { headers: { 'X-Shape-Account': account }, cache: 'no-store' });
      if (r.status === 404) return [];
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      return (await r.json()).sessions;
    }, name);
  }
  try {
    await openInvite(codes.revoked);
    await signup('invalido', false, 403);
    await snapshot('convite-revogado');
    await page.goto('about:blank');
    await openInvite(codes.invite);
    await signup('primeiro', true, 201);
    await snapshot('perfil-opcional');
    await page.locator('.onboarding-skip').click();
    await visible('#btn-build-plan');
    await snapshot('primeira-ficha');
    assert.equal(await page.locator('.account-avatar-circle').innerText(), 'T', 'A inicial deve vir do nome do perfil');
    const reviewEmpty = await page.locator('#dock-primary').isVisible();
    await page.locator('#btn-build-plan').click();
    await visible('.p5-picker-search');
    await snapshot('editor');
    const results = page.locator('.p5-picker-entry');
    await results.nth(1).waitFor();
    assert.ok(await results.nth(1).evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),
      'Dois exercícios devem aparecer sem rolar');
    assert.equal(await page.locator('.p5-session-card').count(), 1);
    await addExercise('supino reto barra', 'Supino Reto Barra');
    await addExercise('rosca direta halter', 'Rosca Direta Halter');
    await button('+ Nova sessão').click();
    await addExercise('agachamento livre', 'Agachamento Livre');
    await snapshot('ficha-montada');
    const savePlan = page.locator('#p5-save-plan');
    await assertInViewport(savePlan, 'Salvar ficha fica coberto ou fora da tela');
    await savePlan.click();
    await visible('#view .card');
    const planned = ['Supino Reto Barra', 'Rosca Direta Halter'];
    assert.deepEqual(await page.locator('#view .card-name').allTextContents(), planned);
    await assertInViewport(page.locator('#daily-entry button'), 'Depois de salvar a ficha, Começar treino deve ficar à vista');
    await snapshot('primeiro-treino');

    offline = true;
    await page.addInitScript(() => {
      if (location.origin === 'https://shape.test' && sessionStorage.getItem('beta-offline')) {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      }
    });
    await page.evaluate(() => {
      sessionStorage.setItem('beta-offline', '1');
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      dispatchEvent(new Event('offline'));
    });
    await record(0, 20, 8);
    await record(1, 6, 10);
    await button('Revisar e salvar').click();
    const complete = page.locator('#review-complete');
    await complete.waitFor({ state: 'attached' });
    assert.equal(await complete.isChecked(), false, 'Concluir segue sendo escolha da pessoa');
    await page.locator('.review-complete').click();
    assert.equal(await complete.isChecked(), true);
    await snapshot('revisao');
    await page.locator('#dock-primary').click();
    await page.locator('#view').getByText('Aguardando conexão', { exact: true }).first().waitFor();
    const queued = () => page.evaluate(p => Object.keys(localStorage).filter(k => k.startsWith(p)).length, prefix);
    assert.equal(await queued(), 1);
    assert.equal(count('POST', '/api/workouts'), 0);
    await snapshot('aguardando');
    await page.reload();
    await visible('.account-avatar.is-offline');
    assert.equal(await queued(), 1);
    assert.equal(count('POST', '/api/workouts'), 0);
    await snapshot('reaberto-offline');
    offline = false;
    const [synced] = await Promise.all([
      waitResponse('POST', 'workouts'),
      page.evaluate(() => {
        sessionStorage.removeItem('beta-offline');
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        dispatchEvent(new Event('online'));
        dispatchEvent(new Event('online'));
      }),
    ]);
    assert.ok(synced.ok());
    await page.waitForFunction(p => !Object.keys(localStorage).some(k => k.startsWith(p)), prefix);
    await visible('.account-avatar:not(.is-offline)');
    for (const [index, name] of planned.entries()) {
      const sessions = await history(name);
      assert.equal(sessions.length, 1, name);
      assert.equal(sessions[0].work.length, 1);
      assert.equal(sessions[0].work[0].kg, [20, 6][index]);
      assert.equal(sessions[0].work[0].reps, [8, 10][index]);
    }
    assert.equal(count('POST', '/api/workouts'), 1);
    await snapshot('sincronizado');
    await page.goto('about:blank');
    const fresh = await context.newPage();
    await fresh.goto(home);
    await fresh.locator('#view .card').first().waitFor();
    assert.deepEqual(await fresh.locator('#view .card-name').allTextContents(), ['Agachamento Livre']);
    const noLogout = count('DELETE', '/api/session');
    await Promise.all([
      fresh.waitForEvent('dialog').then(dialog => dialog.dismiss()),
      fresh.evaluate(invite => { location.hash = 'invite=' + encodeURIComponent(invite); }, codes.second),
    ]);
    await fresh.waitForFunction(() => !location.hash);
    assert.equal(count('DELETE', '/api/session'), noLogout);
    assert.deepEqual(await fresh.locator('#view .card-name').allTextContents(), ['Agachamento Livre']);
    await fresh.close();

    const other = await context.newPage();
    await other.goto(home + '#invite=' + encodeURIComponent(codes.second));
    await other.getByRole('button', { name: 'Sair e usar convite' }).waitFor();
    assert.equal(await other.locator('.card').count(), 0);
    assert.equal(new URL(other.url()).hash, '');
    await other.getByRole('button', { name: 'Sair e usar convite' }).click();
    await other.locator('#standalone-signup-user').waitFor();
    await other.close();
    await page.goto(home + '#invite=' + encodeURIComponent(codes.invite));
    await visible('#standalone-signup-user');
    await signup('esgotado', false, 403);
    await page.goto('about:blank');
    await openInvite(codes.second);
    await signup('segundo', false, 201);
    await page.locator('.onboarding-skip').click();
    await visible('#btn-pick-template');
    assert.equal(await page.locator('.card').count(), 0);
    assert.deepEqual(await history(planned[0]), []);
    await snapshot('segunda-conta');
    await page.locator('#btn-pick-template').click();
    await page.locator('.p6-tpl-toggle').first().click();
    await button('Usar esta ficha').first().click();
    await visible('#p5-save-plan');
    const preview = page.locator('.p5-session-card');
    assert.ok(await preview.count() > 0);
    assert.equal(count('PUT', '/api/plan'), 1, 'Prévia gravou uma ficha sem consentimento');
    await snapshot('previa-modelo');
    await page.locator('#p5-save-plan').click();
    await visible('#view .card');
    assert.equal(count('PUT', '/api/plan'), 2);
    await snapshot('modelo-salvo');
    const accountMenu = page.locator('#btn-account-menu');
    await accountMenu.tap();
    await page.keyboard.press('Escape');
    assert.equal(await accountMenu.getAttribute('aria-expanded'), 'false');
    assert.ok(await accountMenu.evaluate(el => document.activeElement === el));
    await accountMenu.tap();
    await page.locator('#btn-profile').tap();
    await visible('.profile-panel');
    await snapshot('perfil');
    // Exercise the real PUT as well as the initial profile fetched on signup.
    assert.equal(await page.locator('.account-avatar-circle').innerText(), 'T');
    await page.locator('.profile-panel .objective-card').first().click();
    for (const [field, value] of Object.entries({
      name: 'Zoe local', weight: '70', height: '170', strength: '3', cardio: '2',
      kcal: '2000', protein: '120', water: '2,5',
    })) {
      await page.locator('#pf-' + field).fill(value);
    }
    const [profileSaved] = await Promise.all([
      waitResponse('PUT', 'profile'),
      page.locator('.profile-save-btn').tap(),
    ]);
    assert.ok(profileSaved.ok());
    await page.waitForFunction(() => document.querySelector('.account-avatar-circle')?.textContent.trim() === 'Z');
    assert.equal(await page.locator('#pf-name').inputValue(), 'Zoe local');
    await snapshot('perfil-atualizado');
    const beforeLogout = count('DELETE', '/api/session');
    await accountMenu.tap();
    const [loggedOut] = await Promise.all([
      waitResponse('DELETE', 'session'),
      page.locator('#btn-logout').tap(),
    ]);
    assert.ok(loggedOut.ok());
    await visible('.standalone-login');
    assert.equal(count('DELETE', '/api/session'), beforeLogout + 1);
    assert.equal(await page.evaluate(() => localStorage.getItem('shape.lastUser')), null);
    assert.equal(await page.locator('.profile-panel, #view .card').count(), 0);
    await snapshot('saida');
    assert.equal(reviewEmpty, false, 'Há ação de revisão sem sessão');
    assert.deepEqual(errors, []);
  } catch (error) {
    if (output) await page.screenshot({ path: path.join(output, engine + '-erro.png') }).catch(() => {});
    console.error('Última etapa:', step, 'API:', calls.slice(-6).map(c => c.pathname + ' ' + c.status).join(', '), errors);
    throw error;
  } finally {
    await context.close();
  }
}

async function main() {
  assert.ok(['chromium', 'webkit'].includes(engine));
  if (output) assert.ok(fs.statSync(output).isDirectory());
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'shape-beta-ui-'));
  try {
    const { stageShape } = await import(pathToFileURL(path.join(repo, 'scripts/stage-shape.mjs')).href);
    const root = path.join(temp, 'shape');
    const version = await stageShape(root);
    const api = startApi();
    let ok = false;
    try {
      const codes = await api.ready;
      const browser = await playwright[engine].launch(isApple ? {} : { channel: 'chrome' });
      console.log('PWA', version.slice(0, 12), engine, browser.version());
      try { await run(browser, root, api, codes); }
      finally { await browser.close(); }
      ok = true;
    } finally {
      await api.close({ requireZero: ok });
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message.slice(0, 1200)); process.exitCode = 1; });
