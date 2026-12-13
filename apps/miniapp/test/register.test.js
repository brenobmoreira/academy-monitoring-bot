import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const registerScript = await readFile(new URL('../standalone/register.js', import.meta.url), 'utf8');
const swScript = await readFile(new URL('../standalone/sw.js', import.meta.url), 'utf8');

class MiniElement extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this.className = '';
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new Event('click'));
  }
  findByClass(cls) {
    if (this.className.split(/\s+/).includes(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  get visibleText() {
    const textEl = this.findByClass('sw-banner-text');
    return textEl ? textEl.textContent : this.textContent;
  }
}

function makeWorker(initialState = 'installed') {
  const w = new EventTarget();
  w.state = initialState;
  w.messages = [];
  w.postMessage = (msg) => { w.messages.push(JSON.parse(JSON.stringify(msg))); };
  return w;
}

async function load(registration, opts = {}) {
  const {
    online = true,
    search = '?mode=standalone',
    pathname = '/shape/',
    hasMeta = true,
    controller = null,
    guard = null,
  } = typeof opts === 'boolean' ? { online: opts } : opts;

  const window = new EventTarget();
  window.isSecureContext = true;
  if (guard) window.__shapeUpdateGuard = guard;

  const swContainer = new EventTarget();
  swContainer.controller = controller;
  swContainer.register = async () => registration;

  const navigator = { onLine: online };
  if (registration) navigator.serviceWorker = swContainer;

  let mountedBanner = null;
  const document = {
    createElement: (tag) => new MiniElement(tag),
    querySelector: (selector) => hasMeta && selector === 'meta[name="shape-mode"][content="standalone"]',
    getElementById: (id) => id === 'coach' ? { before(el) { mountedBanner = el; } } : null,
  };

  let reloadCount = 0;
  const location = {
    pathname,
    search,
    reload() { reloadCount++; },
  };

  runInNewContext(registerScript, { window, navigator, document, location });
  await new Promise((resolve) => setImmediate(resolve));

  return {
    window,
    navigator,
    swContainer,
    banner: mountedBanner,
    get reloadCount() { return reloadCount; },
    text() { return mountedBanner ? mountedBanner.visibleText : ''; },
    updateBtn() { return mountedBanner ? mountedBanner.findByClass('sw-update-btn') : null; },
    dismissBtn() { return mountedBanner ? mountedBanner.findByClass('sw-dismiss-btn') : null; },
    actionsEl() { return mountedBanner ? mountedBanner.findByClass('sw-banner-actions') : null; },
  };
}

test('mostra atualização já em espera e mantém o aviso ao reconectar', async () => {
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting: makeWorker('installed') });
  const env = await load(registration, { online: false });
  assert.equal(env.banner.hidden, false);
  assert.match(env.text(), /Sem conexão.*Nova versão/);
  assert.equal(env.actionsEl().hidden, false);
  assert.equal(env.updateBtn().textContent, 'Atualizar agora');

  env.navigator.onLine = true;
  env.window.dispatchEvent(new Event('online'));
  assert.match(env.text(), /^Nova versão/);
  assert.equal(env.actionsEl().hidden, false);
});

test('distingue instalação inicial de atualização instalada durante a sessão', async () => {
  const registration = Object.assign(new EventTarget(), { waiting: makeWorker('installed') });
  const env = await load(registration);
  assert.equal(env.banner.hidden, true);

  registration.waiting = null;
  registration.active = makeWorker('activated');
  registration.installing = makeWorker('installing');
  registration.dispatchEvent(new Event('updatefound'));
  assert.equal(env.banner.hidden, true);

  registration.installing.state = 'installed';
  registration.waiting = registration.installing;
  registration.installing.dispatchEvent(new Event('statechange'));
  assert.equal(env.banner.hidden, false);
  assert.match(env.text(), /Nova versão/);
  assert.equal(env.actionsEl().hidden, false);
});

test('indica perda de conexão mesmo sem suporte a service worker', async () => {
  const env = await load(null, { online: true, search: '' });
  assert.equal(env.banner.hidden, true);
  env.navigator.onLine = false;
  env.window.dispatchEvent(new Event('offline'));
  assert.equal(env.text(), 'Sem conexão.');
  assert.equal(env.banner.hidden, false);
  assert.equal(env.actionsEl().hidden, true);
});

test('clicar em Atualizar agora sobrevive a activating/statechange/pageshow/online e recarrega uma única vez no controllerchange (A1)', async () => {
  const waiting = makeWorker('installed');
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting });
  const env = await load(registration, { controller: registration.active });

  env.updateBtn().click();
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);
  assert.equal(env.updateBtn().disabled, true);
  assert.equal(env.updateBtn().textContent, 'Atualizando…');
  assert.equal(env.updateBtn().getAttribute('aria-busy'), 'true');
  assert.equal(env.dismissBtn().hidden, true);

  // Ciclo de vida real do SW após SKIP_WAITING: waiting vira null e worker entra em activating.
  registration.waiting = null;
  waiting.state = 'activating';
  waiting.dispatchEvent(new Event('statechange'));
  env.window.dispatchEvent(new Event('pageshow'));
  env.window.dispatchEvent(new Event('online'));
  assert.equal(env.banner.hidden, false);
  assert.equal(env.updateBtn().textContent, 'Atualizando…');
  assert.equal(env.reloadCount, 0);

  // Clicking again while updating is ignored.
  env.updateBtn().click();
  assert.equal(waiting.messages.length, 1);

  // controllerchange reloads exactly once even if fired twice.
  env.swContainer.dispatchEvent(new Event('controllerchange'));
  env.swContainer.dispatchEvent(new Event('controllerchange'));
  assert.equal(env.reloadCount, 1);
});

test('recheca isAppBusy() no controllerchange e adia reload até o envio terminar (M1)', async () => {
  let busy = false;
  const listeners = new Set();
  const guard = {
    isBusy: () => busy,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const waiting = makeWorker('installed');
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting });
  const env = await load(registration, { controller: registration.active, guard });

  env.updateBtn().click();
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);

  // Usuário inicia um envio entre SKIP_WAITING e controllerchange.
  busy = true;
  registration.waiting = null;
  waiting.state = 'activating';
  waiting.dispatchEvent(new Event('statechange'));
  env.swContainer.dispatchEvent(new Event('controllerchange'));

  assert.equal(env.reloadCount, 0, 'não recarrega enquanto envio está ativo');
  assert.match(env.text(), /Aguardando envio terminar/);
  assert.equal(env.dismissBtn().hidden, true);

  // Assim que fica idle, recarrega uma única vez.
  busy = false;
  for (const fn of [...listeners]) fn(false);
  assert.equal(env.reloadCount, 1);
  for (const fn of [...listeners]) fn(false);
  assert.equal(env.reloadCount, 1);
});

test('primeira instalação sem controller inicial não recarrega no controllerchange; segunda aba controlada recarrega com segurança (M2)', async () => {
  // (a) Primeira instalação: controller inicial null -> controllerchange NÃO recarrega.
  const firstReg = Object.assign(new EventTarget(), { active: null, waiting: null });
  const firstEnv = await load(firstReg, { controller: null });
  firstEnv.swContainer.dispatchEvent(new Event('controllerchange'));
  assert.equal(firstEnv.reloadCount, 0);

  // (b1) Segunda aba ociosa (controller inicial presente): recarrega sem clique local.
  const tabBReg = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting: null });
  const tabBIdle = await load(tabBReg, { controller: tabBReg.active });
  tabBIdle.swContainer.dispatchEvent(new Event('controllerchange'));
  assert.equal(tabBIdle.reloadCount, 1);

  // (b2) Segunda aba ocupada (busy): adia reload até o envio terminar.
  let busy = true;
  const listeners = new Set();
  const guard = {
    isBusy: () => busy,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const tabBBusyReg = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting: null });
  const tabBBusy = await load(tabBBusyReg, { controller: tabBBusyReg.active, guard });
  tabBBusy.swContainer.dispatchEvent(new Event('controllerchange'));
  assert.equal(tabBBusy.reloadCount, 0);
  assert.match(tabBBusy.text(), /Aguardando envio terminar/);

  busy = false;
  for (const fn of [...listeners]) fn(false);
  assert.equal(tabBBusy.reloadCount, 1);
});

test('proteção contra envio ativo adia SKIP_WAITING até o envio terminar e retoma automaticamente', async () => {
  let busy = true;
  const listeners = new Set();
  const guard = {
    isBusy: () => busy,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const waiting = makeWorker('installed');
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting });
  const env = await load(registration, { controller: registration.active, guard });

  env.updateBtn().click();
  assert.equal(waiting.messages.length, 0, 'não envia SKIP_WAITING durante envio ativo');
  assert.equal(env.reloadCount, 0);
  assert.match(env.text(), /Aguardando envio terminar/);
  assert.equal(env.updateBtn().disabled, true);
  assert.equal(env.updateBtn().textContent, 'Aguardando…');
  assert.equal(env.dismissBtn().hidden, false);

  // Envio termina -> retoma SKIP_WAITING automaticamente
  busy = false;
  for (const fn of [...listeners]) fn(false);

  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);
  assert.equal(env.updateBtn().textContent, 'Atualizando…');
  env.swContainer.dispatchEvent(new Event('controllerchange'));
  assert.equal(env.reloadCount, 1);
});

test('botão Depois dispensa o aviso e cancela espera pendente sem recarregar', async () => {
  let busy = true;
  const listeners = new Set();
  const guard = {
    isBusy: () => busy,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const waiting = makeWorker('installed');
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting });
  const env = await load(registration, { controller: registration.active, guard });

  env.updateBtn().click();
  assert.match(env.text(), /Aguardando envio terminar/);

  env.dismissBtn().click();
  assert.equal(env.banner.hidden, true);

  // Mesmo após envio terminar, não envia SKIP_WAITING porque usuário dispensou.
  busy = false;
  for (const fn of [...listeners]) fn(false);
  assert.equal(waiting.messages.length, 0);
  assert.equal(env.reloadCount, 0);

  // Uma nova versão instalada depois volta a exibir o banner.
  const newer = makeWorker('installed');
  registration.waiting = newer;
  registration.dispatchEvent(new Event('updatefound'));
  assert.equal(env.banner.hidden, false);
  assert.equal(env.updateBtn().textContent, 'Atualizar agora');
});

test('falha em postMessage restaura o botão para permitir nova tentativa segura', async () => {
  const waiting = makeWorker('installed');
  let shouldThrow = true;
  waiting.postMessage = (msg) => {
    if (shouldThrow) throw new Error('InvalidStateError');
    waiting.messages.push(JSON.parse(JSON.stringify(msg)));
  };
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting });
  const env = await load(registration, { controller: registration.active });

  env.updateBtn().click();
  assert.equal(env.updateBtn().disabled, false);
  assert.equal(env.updateBtn().textContent, 'Atualizar agora');
  assert.equal(env.reloadCount, 0);

  shouldThrow = false;
  env.updateBtn().click();
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }]);
  env.swContainer.dispatchEvent(new Event('controllerchange'));
  assert.equal(env.reloadCount, 1);
});

test('não altera o DOM fora do standalone /shape/ (modo Telegram preservado)', async () => {
  const registration = Object.assign(new EventTarget(), { active: makeWorker('activated'), waiting: makeWorker('installed') });
  const env = await load(registration, { pathname: '/miniapp/', search: '', hasMeta: false });
  assert.equal(env.banner, null);
});

test('rest notification focuses Shape or opens its home without embedding workout details', async () => {
  const scope = 'https://shape.example/shape/';
  const listeners = new Map();
  const actions = [];
  const windows = [{ url: scope + '?mode=standalone#today', focus: () => actions.push('focus') }];
  const self = {
    registration: { scope },
    addEventListener(type, fn) { listeners.set(type, fn); },
    clients: { matchAll: async () => windows, openWindow: url => actions.push(url) },
  };
  runInNewContext(swScript.replace('__SHAPE_RELEASE__', '"test"').replace('__SHAPE_PUBLIC_FILES__', '[]'), { self, URL });
  const click = tag => new Promise(resolve => listeners.get('notificationclick')({
    notification: { tag, close: () => actions.push('close') }, waitUntil: resolve,
  }));
  await click('shape-rest');
  windows.length = 0;
  await click('shape-rest');
  assert.deepEqual(actions, ['close', 'focus', 'close', scope + '?mode=standalone']);
});

test('sw.js responde a message SKIP_WAITING chamando self.skipWaiting() e ignora outras mensagens', () => {
  const listeners = new Map();
  let skipWaitingCalls = 0;
  const self = {
    registration: { scope: 'https://shape.example/shape/' },
    addEventListener(type, fn) { listeners.set(type, fn); },
    skipWaiting() { skipWaitingCalls++; },
  };
  const compiled = swScript
    .replace('__SHAPE_RELEASE__', JSON.stringify('test-release'))
    .replace('__SHAPE_PUBLIC_FILES__', JSON.stringify([['', 'sha256-abc']]));

  runInNewContext(compiled, { self, URL, Request: class {}, caches: {} });

  const onMessage = listeners.get('message');
  assert.equal(typeof onMessage, 'function', 'sw.js deve registrar listener de message');

  onMessage({});
  onMessage({ data: null });
  onMessage({ data: { type: 'OTHER' } });
  assert.equal(skipWaitingCalls, 0);

  onMessage({ data: { type: 'SKIP_WAITING' } });
  assert.equal(skipWaitingCalls, 1);
});
