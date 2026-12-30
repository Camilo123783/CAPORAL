const CACHE_NAME = 'caporal-v4';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/css/style.css?v=4',
  '/js/app.js?v=4',
  '/manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE);
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Nunca interceptar Socket.IO, APIs ni peticiones que no sean GET
  if (
    event.request.method !== 'GET' ||
    event.request.url.includes('/socket.io/') ||
    event.request.url.includes('/api/')
  ) {
    return;
  }

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((networkRes) => {
        const clone = networkRes.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        return networkRes;
      })
      .catch(() => caches.match(event.request))
  );
});
