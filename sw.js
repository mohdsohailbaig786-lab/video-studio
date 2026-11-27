const CACHE = 'video-studio-v8';
const ASSETS = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'kinetic.js',
  'motion.js',
  'caption-worker.js',
  'fonts/NotoNastaliqUrdu.ttf',
  'fonts/Anton.woff2',
  'fonts/BebasNeue.woff2',
  'fonts/DancingScript.woff2',
  'fonts/Pacifico.woff2',
  'fonts/Poppins-Black.woff2'
];

// Cache each asset on its own so one missing file never blocks the whole install.
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(ASSETS.map((a) => c.add(a).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(async () => {
        if (req.mode === 'navigate') {
          const shell = await caches.match('index.html') || await caches.match('./');
          if (shell) return shell;
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      });
    })
  );
});
