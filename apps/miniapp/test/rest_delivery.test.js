const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { MessageChannel } = require('node:worker_threads');

const source = (name) => fs.readFileSync(path.join(__dirname, '../standalone', name), 'utf8');
const key = Buffer.alloc(65, 4).toString('base64url');
function boot(extras) {
  const window = { navigator: {}, crypto: webcrypto, atob, MessageChannel, setTimeout, clearTimeout, ...extras };
  vm.runInNewContext(source('rest-delivery.js'), { window });
  return window.ShapeRestDelivery;
}

test('rest native bridge requires matching acknowledgement and sends only a random identifier and duration', async () => {
  for (const ios of [true, false]) {
    let received, listener;
    const bridge = { postMessage(raw) {
      received = JSON.parse(raw);
      listener({ detail: { type: received.type, id: 'wrong', ok: false } });
      listener({ detail: { type: received.type, id: received.id || '', ok: true } });
    } };
    const api = boot({
      ...(ios ? { webkit: { messageHandlers: { shapeRest: bridge } } } : { ShapeRest: bridge }),
      addEventListener(k, fn) { listener = fn; assert.equal(k, 'shape-rest-native'); },
      removeEventListener(k, fn) { assert.equal(listener, fn); listener = null; },
    });
    assert.equal(api.native(), true);
    assert.equal(api.available(key), false);
    assert.equal(await api.command('enable'), true);
    assert.deepEqual(received, { type: 'enable' });
    const id = api.makeId();
    assert.match(id, /^[0-9a-f]{32}$/);
    const item = { id, native: true, owner: 'private', endAt: Date.now() + 60000 };
    assert.ok(await api.send(item, null, null, () => true));
    assert.deepEqual(received, { type: 'schedule', id, seconds: 60 });
    assert.equal(listener, null);
    await api.cancel(item);
    assert.deepEqual(received, { type: 'cancel', id });
    assert.ok(await api.command('disable'));
    assert.deepEqual(received, { type: 'disable' });
  }
});

function webHarness() {
  const posted = [], markers = [];
  let consent = 0;
  const subscription = { toJSON: () => ({ endpoint: 'test', keys: {} }) };
  const registration = {
    active: { postMessage(data, ports) { markers.push(data.type); ports[0].postMessage(true); ports[0].close(); } },
    pushManager: {
      subscribe: async opts => { consent++; assert.ok(opts.userVisibleOnly); assert.equal(opts.applicationServerKey.length, 65); return subscription; },
      getSubscription: async () => consent ? subscription : null,
    },
  };
  const api = boot({ indexedDB: {}, PushManager: {}, Notification: { permission: 'granted' },
    navigator: { serviceWorker: { getRegistration: async () => registration } } });
  return { api, registration, markers, posted, request: async (url, method, body, owner) => {
    posted.push({ url, method, body: JSON.parse(body), owner });
    return { status: 'scheduled' };
  } };
}

test('web push is opt-in and only a current, short break can reach the server', async () => {
  const { api, request, posted, markers } = webHarness();
  const item = { owner: 'demo', id: api.makeId(), endAt: Date.now() + 60000 };
  assert.equal(api.available('wrong'), false);
  assert.equal(await api.send(item, key, request, () => true), false);
  assert.equal(await api.subscribe(key), true);
  assert.equal(await api.send(item, key, request, () => false), false);
  assert.equal(posted.length, 0);
  assert.equal(await api.send(item, key, request, () => true), true);
  await api.cancel(item, request);
  assert.deepEqual(markers, ['REST_START', 'REST_STOP']);
  assert.deepEqual(posted, [
    { url: 'rest/reminder', method: 'POST', owner: 'demo', body: {
      id: item.id, seconds: 60, subscription: { endpoint: 'test', keys: {} },
    } },
    { url: 'rest/reminder', method: 'DELETE', owner: 'demo', body: { id: item.id } },
  ]);
  assert.equal(await api.send({ ...item, endAt: Date.now() - 10 }, key, request, () => true), false);
  assert.equal(posted.length, 2);
});

test('late permission, obsolete marker and missing browser capabilities degrade without sending', async () => {
  assert.ok(!boot({}).available(key));
  const { api, registration, posted, request } = webHarness();
  await api.subscribe(key);
  let current = true;
  const item = { owner: 'demo', id: api.makeId(), endAt: Date.now() + 40000 };
  registration.active.postMessage = (_, ports) => {
    current = false;
    ports[0].postMessage(true);
    ports[0].close();
  };
  assert.ok(!await api.send(item, key, request, () => current));
  assert.deepEqual(posted, []);
});

test('key rotation and rejected subscriptions require a deliberate reconnection', async () => {
  const { api, registration, request } = webHarness();
  const item = { owner: 'demo', id: api.makeId(), endAt: Date.now() + 60000 };
  let revoked = 0;
  const old = { options: { applicationServerKey: new Uint8Array([4, 3]).buffer },
    unsubscribe: async () => { revoked++; return true; } };
  registration.pushManager.getSubscription = async () => old;
  assert.equal(await api.send(item, key, request, () => true), false);
  assert.equal(item.reconnect, true);
  assert.equal(revoked, 0);
  assert.equal(await api.subscribe(key), true);
  assert.equal(revoked, 1);
  registration.pushManager.getSubscription = async () => ({ ...old, options: {}, toJSON: () => ({}) });
  const expired = { ...item, reconnect: false };
  assert.equal(await api.send(expired, key, async () => { throw { status: 410 }; }, () => true), false);
  assert.equal(expired.reconnect, true);
  assert.equal(revoked, 2);
});

test('worker announces each authorized break once and shows neutral silent updates for late pushes', async () => {
  const scope = 'https://demo.test/shape/';
  const visible = [], row = new Map();
  const indexedDB = { open() {
    const request = { result: { close() {}, transaction() {
      const tx = { objectStore() {
        return { put: (value, k) => row.set(k, value), delete: k => row.delete(k), get(k) {
          const read = { result: row.get(k) };
          queueMicrotask(() => read.onsuccess());
          return read;
        } };
      } };
      setImmediate(() => tx.oncomplete());
      return tx;
    } } };
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
  function worker() {
    const events = {};
    const self = { registration: { scope, showNotification: (title, opts) => visible.push([title, opts.body, opts.silent]) },
      clients: { matchAll: async () => [{ url: scope, visibilityState: 'visible' }] },
      addEventListener(type, fn) { events[type] = fn; } };
    vm.runInNewContext(source('sw.js').replace('__SHAPE_RELEASE__', '"demo"').replace('__SHAPE_PUBLIC_FILES__', '[]'),
      { self, indexedDB, URL });
    return events;
  }
  function event(name, props) {
    let promise;
    worker()[name]({ ...props, waitUntil(p) { promise = p; } });
    return promise;
  }
  const msg = (type, id, url = scope, endAt) => event('message', { source: { url }, ports: [{ postMessage() {} }], data: { type, id, endAt } });
  const fire = (id, delay = 15000) => event('push', { data: { json: () => ({
    type: 'shape-rest', id, expiresAt: Date.now() + delay, body: 'private',
  }) } });
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  await msg('REST_START', a, 'https://other.test/shape/');
  await fire(a);
  await msg('REST_START', a);
  await msg('REST_STOP', a);
  await fire(a);
  await msg('REST_START', a);
  await msg('REST_START', b);
  await fire(a);
  await fire(b, -10);
  await fire(b, 120000);
  const update = ['Shape', 'O cronômetro mudou. Confira o horário no app.', true];
  assert.deepEqual(visible.splice(0), Array(5).fill(update));
  // Device deadlines survive a server/client clock difference.
  await msg('REST_START', b, scope, Date.now());
  await msg('REST_STOP', a);
  await fire(b, -70000);
  await fire(b);
  await msg('REST_START', b, scope, Date.now() - 60000);
  await fire(b);
  assert.deepEqual(visible, [['Shape', 'Descanso concluído. Hora da próxima série!', true], update, update]);
  assert.equal(row.size, 0);
});
