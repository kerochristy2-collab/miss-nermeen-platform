/**
 * Service Worker — منصة MISS/ NERMEEN SAAD
 * Enables PWA mobile installation, offline shell caching, and fast startup
 * while keeping Google Apps Script / Google Drive API calls live (never cached).
 */

const CACHE_VERSION = 'miss-nermeen-pwa-v1.3.4';
const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './config.js',
  './cloud-sync.js',
  './security-shield.js',
  './pwa.js',
  './manifest.webmanifest',
  './platform-logo.jpg',
  './platform-bg.jpg',
  './platform-hero.jpg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon-64.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never intercept APK downloads, live version manifest, or cloud sync / Google Drive / Apps Script endpoints
  if (
    url.pathname.toLowerCase().endsWith('.apk') ||
    url.pathname.toLowerCase().endsWith('app-version.json') ||
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com') ||
    url.hostname.includes('googleapis.com') ||
    url.hostname.includes('drive.google.com')
  ) {
    return;
  }

  // Same-origin app shell: Network-First with HTTP cache revalidation so updates arrive immediately
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // External static CDN assets (Tailwind, Fonts, Font Awesome): Stale-While-Revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && (res.status === 200 || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
