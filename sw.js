/* NO RULES service worker: offline after first load */
const CACHE = 'no-rules-v3';
const ASSETS = ['./', './index.html', './game-1.js, './game-2.js, './game-3.js, './game-4.js,
  'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js'];
  'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
    return res;
  }).catch(() => caches.match('./index.html'))));
});
