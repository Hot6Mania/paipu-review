/**
 * Lightweight offline-first PWA Service Worker for paipu-review.
 * - Enables "Add to Home Screen" / browser PWA install (including iOS Safari standalone mode).
 * - Network-first for HTML navigations so fresh deploys always load immediately.
 * - Stale-while-revalidate / cache-first for static app shell assets & WASM engines.
 * - Never intercepts `/api/*`, non-GET, or cross-origin requests.
 */

const CACHE_NAME = 'paipu-review-pwa-v2';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest?v=3',
  '/favicon.svg?v=3',
  '/icon-192.png?v=3',
  '/icon-512.png?v=3',
  '/portal/portal.css',
  '/portal/ai.css',
  '/portal/boot.js',
  '/portal/theme.js',
  '/portal/tiles.js',
  '/portal/i18n.js',
  '/portal/ai.js',
  '/portal/viewer.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/local-test.html' ||
    /^\/(?:privacy|terms|support|delete-account)(?:\/|$)/i.test(url.pathname)
  ) {
    return;
  }

  // HTML navigations: network-first, fall back to cached shell offline
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html'))),
    );
    return;
  }

  // Static hashed assets, portal scripts, tiles, audio, and engine WASMs: cache-first + refresh
  const isCacheableStatic =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/portal/') ||
    url.pathname.startsWith('/prism/') ||
    url.pathname.startsWith('/pxr/') ||
    url.pathname.startsWith('/mikiri/') ||
    url.pathname.startsWith('/audio/') ||
    /\.(?:png|svg|ico|webp|webmanifest)$/i.test(url.pathname);

  if (!isCacheableStatic) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const netFetch = fetch(req)
        .then((res) => {
          if (res.ok && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || netFetch;
    }),
  );
});
