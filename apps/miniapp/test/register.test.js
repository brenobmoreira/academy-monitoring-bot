import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = await readFile(new URL('../standalone/register.js', import.meta.url), 'utf8');

async function load(registration, online = true, search = '?mode=standalone') {
  const window = new EventTarget();
  window.isSecureContext = true;
  const navigator = { onLine: online };
  if (registration) navigator.serviceWorker = { register: async () => registration };
  const banner = { setAttribute() {} };
  const document = {
    createElement: () => banner,
    querySelector: selector => selector === 'meta[name="shape-mode"][content="standalone"]',
    getElementById: id => id === 'coach' && { before() {} }
  };
  runInNewContext(script, {
    window, navigator, document, location: { pathname: '/shape/', search }
  });
  await new Promise(resolve => setImmediate(resolve));
  return { window, navigator, banner };
}

test('mostra atualização já em espera e mantém o aviso ao reconectar', async () => {
  const registration = Object.assign(new EventTarget(), { active: {}, waiting: {} });
  const { banner, window, navigator } = await load(registration, false);
  assert.match(banner.textContent, /Sem conexão.*Nova versão/);
  navigator.onLine = true;
  window.dispatchEvent(new Event('online'));
  assert.match(banner.textContent, /^Nova versão/);
});

test('distingue instalação inicial de atualização instalada durante a sessão', async () => {
  const registration = Object.assign(new EventTarget(), { waiting: {} });
  const { banner } = await load(registration);
  assert.equal(banner.hidden, true);
  registration.waiting = null;
  registration.active = {};
  registration.installing = new EventTarget();
  registration.dispatchEvent(new Event('updatefound'));
  assert.equal(banner.hidden, true);
  registration.waiting = registration.installing;
  registration.installing.dispatchEvent(new Event('statechange'));
  assert.match(banner.textContent, /Nova versão/);
});

test('indica perda de conexão mesmo sem suporte a service worker', async () => {
  const { banner, window, navigator } = await load(null, true, '');
  assert.equal(banner.hidden, true);
  navigator.onLine = false;
  window.dispatchEvent(new Event('offline'));
  assert.equal(banner.textContent, 'Sem conexão.');
  assert.equal(banner.hidden, false);
});
