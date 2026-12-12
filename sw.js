// Працює без інтернету: файли додатку — на телефоні; спершу мережа (щоб оновлення доходили), без мережі — копія.
// Дані OpenDota кешує сам app.js (Cache API 'od-v1'), картинки героїв/предметів — тут.
const CACHE = 'd2s-v1';
const FILES = ['./', 'index.html', 'app.js?v=1', 'data.js?v=1', 'style.css?v=1', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {})); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== 'od-v1' && k !== 'd2s-img').map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.host === 'cdn.cloudflare.steamstatic.com') { // картинки: спершу кеш
    e.respondWith(caches.open('d2s-img').then(c => c.match(e.request).then(r => r || fetch(e.request).then(r2 => { if (r2.ok || r2.type === 'opaque') c.put(e.request, r2.clone()); return r2; }))));
    return;
  }
  if (u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./'))));
});
