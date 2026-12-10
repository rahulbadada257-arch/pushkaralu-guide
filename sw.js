/* Pushkaralu Guide service worker: lets the site open with no internet.
   Bump CACHE when you want every phone to refresh its saved copy. */
const CACHE = 'pushkaralu-v4';
const TILES = 'pushkaralu-tiles';
const CORE = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png',
  './dashboard/index.html', './dashboard/admin.html', './dashboard/volunteer.html', './js/firebase.js'];
const CDN = [
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js'
];
const STATIC_HOSTS = ['cdnjs.cloudflare.com', 'www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.allSettled(CORE.concat(CDN).map(u => c.add(u)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE && k !== TILES).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

function withTimeout(p, ms) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    p.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); });
  });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Pages: network first (so updates arrive). If the network fails, use the saved copy of THAT page.
  // A dashboard page never falls back to the pilgrim portal.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      const inDash = url.pathname.indexOf('/dashboard') > -1;
      try {
        const res = await withTimeout(fetch(req), 10000);
        if (res && res.ok) c.put(req, res.clone());
        return res;
      } catch (_) {
        const hit = await c.match(req);
        if (hit) return hit;
        if (inDash) return (await c.match('./dashboard/index.html')) || Response.error();
        return (await c.match('./index.html')) || (await c.match('./')) || Response.error();
      }
    })());
    return;
  }

  // Map pictures: saved ones first (works offline), otherwise the network.
  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith((async () => {
      const c = await caches.open(TILES);
      const hit = await c.match(req.url);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok) c.put(req.url, res.clone());
        return res;
      } catch (_) { return Response.error(); }
    })());
    return;
  }

  // Our own files and the script/font hosts: saved copy first, refreshed in the background.
  if (url.origin === self.location.origin || STATIC_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      const hit = await c.match(req);
      const refresh = fetch(req).then(res => {
        if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone());
        return res;
      }).catch(() => null);
      return hit || (await refresh) || Response.error();
    })());
  }
  // Everything else (maps data, routes, Firebase) goes straight to the network.
});
