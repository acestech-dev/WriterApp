const CACHE_NAME = 'writerapp-cache-v8';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './style.css?v=8',
  './app.js?v=8',
  './firebase-sync.js?v=1',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// Pasang cache versi terbaru dan langsung aktifkan tanpa menunggu tab ditutup
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
});

// Hapus semua cache versi lama (v7 dan sebelumnya)
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

// Layani file lokal dari cache; biarkan koneksi ke server Firebase lewat langsung
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // Lewati permintaan eksternal (Firebase Auth, Firestore, & SDK gstatic)
  if (!event.request.url.startsWith(self.location.origin)) {
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: false }).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((networkResponse) => {
        if (!networkResponse || networkResponse.status !== 200) {
          return networkResponse;
        }
        const responseClone = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseClone);
        });
        return networkResponse;
      });
    })
  );
});
