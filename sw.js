/* NO RULES service worker: network-first so updates land, cache fallback so it plays offline */
const CACHE = 'no-rules-v22';
const ASSETS = ['./', './index.html', './game-1.js', './game-2.js', './game-3.js', './game-4.js', 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isCdn = url.origin !== location.origin;
  if (isCdn) {
    // third-party (three.js): cache-first, it is versioned by URL
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      return res;
    })));
    return;
  }
  // our own files: network-first, fall back to the cache when offline
  e.respondWith(fetch(req).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
    return res;
  }).catch(() => caches.match(req).then(hit => hit || caches.match('./index.html'))));
});
