// Speichert nur die App selbst zwischen (keine Bilder, keine Drive-Daten).
const V = 'ba-v38';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/auth.js', 'js/config.js', 'js/drive.js',
  'js/grid.js', 'js/viewer.js', 'js/store.js', 'js/demo.js', 'js/datesearch.js', 'js/dates.js', 'js/family.js', 'fonts/instrument-sans.woff2', 'icon.svg', 'icon-192.png', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  // Netz zuerst, damit Updates sofort ankommen; offline aus dem Zwischenspeicher
  e.respondWith(
    // immer beim Server nachfragen (sonst hält der Browser alte Dateien bis zu 10 Minuten)
    fetch(e.request, { cache: 'no-cache' }).then((r) => {
      const copy = r.clone();
      caches.open(V).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request))
  );
});
