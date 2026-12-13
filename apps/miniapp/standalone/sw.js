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
self.addEventListener('message', (event) => {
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
  if (event.notification.tag !== 'shape-rest') return;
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
