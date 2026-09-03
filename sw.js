/* sw.js — Phone CRM service worker
   Precaches the app shell so the app opens and works with no network
   connection after the first successful visit. All customer data lives in
   IndexedDB, not here — this file only caches static files. */

const CACHE_VERSION = 'phonecrm-v2';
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

// ---- Web Share Target: "Share" a WhatsApp contact/message straight into
// the app. A static host can't accept POST requests on its own, so the
// service worker intercepts it here, stashes the shared data, and redirects
// to a normal GET load that the page can then read and act on.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const shareUrl = new URL(req.url);

  if (req.method === 'POST' && shareUrl.pathname.endsWith('/index.html')) {
    event.respondWith(handleShareTarget(event));
    return;
  }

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

async function handleShareTarget(event) {
  try {
    const formData = await event.request.formData();
    const file = formData.get('shared_file');
    const payload = {
      title: formData.get('title') || '',
      text: formData.get('text') || '',
      url: formData.get('url') || '',
      fileText: file && typeof file.text === 'function' ? await file.text() : '',
    };
    const cache = await caches.open('phonecrm-share-inbox');
    await cache.put('/__shared-payload', new Response(JSON.stringify(payload), {
      headers: { 'Content-Type': 'application/json' },
    }));
  } catch (err) {
    // If parsing fails for any reason, fall through to a normal app open
    // below rather than leaving the share sheet stuck.
  }
  return Response.redirect('./index.html?shared=1', 303);
}
