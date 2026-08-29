/* sw.js — Phone CRM service worker
   Precaches the app shell so the app opens and works with no network
   connection after the first successful visit. All customer data lives in
   IndexedDB, not here — this file only caches static files. */

const CACHE_VERSION = 'phonecrm-v1';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './db.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
];

// Third-party assets we want available offline once fetched at least once.
const RUNTIME_HOSTS = [
  'cdn.jsdelivr.net',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const isSameOrigin = url.origin === self.location.origin;
  const isRuntimeAsset = RUNTIME_HOSTS.includes(url.hostname);

  if (!isSameOrigin && !isRuntimeAsset) return; // let the browser handle anything else normally

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, clone));
          }
          return res;
        })
        .catch(() => cached);

      // App shell: cache-first (instant, reliable offline).
      // Runtime/CDN assets: stale-while-revalidate (serve cache, refresh in background).
      if (isSameOrigin) {
        return cached || networkFetch;
      }
      return cached || networkFetch;
    })
  );
});
