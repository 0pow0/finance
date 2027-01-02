// Caches the app's own files and the pictures of cards it showed (never any ledger data) so the app opens offline.
const CACHE = 'household-ledger-v1';
const PICTURES = 'card-pictures-v1'; // looks.tsx knows it by this name too

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './index.html'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== PICTURES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET') return;

  // Pictures of cards come from the banks' websites. Each is asked for once, then it stays here and also shows offline.
  // An error page looks the same as a picture from here, so the app throws away what doesn't show (looks.tsx).
  if (url.origin !== self.location.origin) {
    if (req.destination !== 'image') return;
    event.respondWith(
      caches.open(PICTURES).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        c.put(req, res.clone()).catch(() => {});
        return res;
      }))).catch(() => fetch(req)),
    );
    return;
  }

  // Pages: try the network first so updates arrive, fall back to cache when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }

  // Hashed assets never change, so cache-first is safe.
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    })),
  );
});
