'use strict';

// Filled by scripts/stage-shape.mjs from the exact production bundle.
const RELEASE = __SHAPE_RELEASE__;
const FILES = __SHAPE_PUBLIC_FILES__;
const CACHE_PREFIX = 'shape-standalone-shell-';
const CACHE_NAME = CACHE_PREFIX + RELEASE;
const SCOPE = self.registration.scope;
const HOME_URLS = new Set([
  new URL('', SCOPE).href,
  new URL('?mode=standalone', SCOPE).href
]);
const PUBLIC_URLS = new Map(FILES.map(([path, integrity]) => [new URL(path, SCOPE).href, integrity]));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(
    [...PUBLIC_URLS].map(([url, integrity]) => new Request(url, {
      credentials: 'omit',
      redirect: 'error',
      cache: 'reload',
      integrity
    }))
  )));
});

// Default activation waits for clients of the previous worker to close,
// unless the client explicitly asks this waiting worker to take over.
// One opaque ID and a local deadline. No account, subscription or API response.
function restMarker(id, action, endAt) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('shape-rest-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('timer');
    request.onerror = request.onblocked = () => reject(new Error('storage'));
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('timer', 'readwrite');
      const store = tx.objectStore('timer');
      let accepted = false;
      if (action === 'REST_START') {
        store.put({ id, endAt }, 'active');
        accepted = true;
      } else {
        const read = store.get('active');
        read.onsuccess = () => {
          const saved = read.result;
          if (!saved || (saved.id || saved) !== id) return;
          accepted = action === 'REST_STOP' || (Number.isFinite(saved.endAt)
            ? saved.endAt <= Date.now() + 2000 && saved.endAt >= Date.now() - 30000
            : endAt > Date.now() && endAt <= Date.now() + 60000);
          store.delete('active');
        };
      }
      tx.oncomplete = () => { db.close(); resolve(accepted); };
      tx.onabort = () => { db.close(); reject(new Error('aborted')); };
    };
  });
}

function restId(id) { return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id); }

self.addEventListener('push', (event) => {
  let payload;
  try { payload = event.data && event.data.json(); } catch { return; }
  if (!payload || payload.type !== 'shape-rest' || !restId(payload.id) ||
      !Number.isSafeInteger(payload.expiresAt)) return;
  event.waitUntil((async () => {
    const active = await restMarker(payload.id, 'consume', payload.expiresAt).catch(() => false);
    // Safari requires a visible notification for every accepted push. Never announce an
    // obsolete break as completed, even if the local service was offline during logout.
    if (!active) return self.registration.showNotification('Shape', {
      tag: 'shape-rest-update', silent: true, body: 'O cronômetro mudou. Confira o horário no app.',
    });
    let silent = false;
    try {
      const windows = await self.clients.matchAll({ type: 'window' });
      silent = windows.some(client => HOME_URLS.has(client.url.split('#')[0]) && client.visibilityState === 'visible');
      if (!silent && self.registration.getNotifications) {
        const prior = await self.registration.getNotifications({ tag: 'shape-rest' });
        silent = prior.some(n => n.data && n.data.id === payload.id);
      }
    } catch { /* The notification can still be shown without inspecting clients. */ }
    return self.registration.showNotification('Shape', {
      tag: 'shape-rest', silent, data: { id: payload.id }, body: 'Descanso concluído. Hora da próxima série!',
    });
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && (data.type === 'REST_START' || data.type === 'REST_STOP') && restId(data.id) &&
      event.ports && event.ports[0] && event.source && HOME_URLS.has(event.source.url.split('#')[0])) {
    const endAt = Number.isSafeInteger(data.endAt) ? data.endAt : null;
    event.waitUntil(restMarker(data.id, data.type, endAt).catch(() => false).then(ok => event.ports[0].postMessage(ok)));
    return;
  }
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
    .map((key) => caches.delete(key)))));
});

self.addEventListener('notificationclick', (event) => {
  if (event.notification.tag !== 'shape-rest' && event.notification.tag !== 'shape-rest-update') return;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' });
    const app = windows.find(client => HOME_URLS.has(client.url.split('#')[0]));
    if (app) await app.focus();
    else await self.clients.openWindow(new URL('?mode=standalone', SCOPE).href);
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !PUBLIC_URLS.has(request.url) ||
      (request.mode === 'navigate') !== HOME_URLS.has(request.url) ||
      request.headers.has('Authorization') || request.headers.has('Range')) return;

  // Match the fixed public URL. Never write a runtime request or response.
  event.respondWith(caches.open(CACHE_NAME)
    .then((cache) => cache.match(request.url))
    .then((response) => response || fetch(request)));
});
