/* ROCCODURO – service worker : appli disponible hors ligne + fonds de carte en cache */
const SHELL = 'rcd-shell-__VERSION__', TILES = 'rcd-tiles', LIBS = 'rcd-libs-v1';
const FILES = ['./', './index.html', './app.js', './lmap.js', './core.js', './manifest.webmanifest', './logo.jpg', './favicon.png', './apple-touch-icon.png', './icon-192.png', './icon-512.png', './icon-maskable.png'];
// version : __VERSION__ (change à chaque publication, ce qui met à jour le service worker)
const LIB_URLS = ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'];
const TILE_HOSTS = /(data\.geopf\.fr\/(wmts|wms-r)|tile\.opentopomap\.org|tile\.openstreetmap\.org|elevation-tiles-prod)/;
const MAX_TILES = 20000;

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const s = await caches.open(SHELL); await s.addAll(FILES);
    const l = await caches.open(LIBS); await Promise.all(LIB_URLS.map(u => l.add(new Request(u, { mode: 'cors' })).catch(() => {})));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rcd-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

let tileCount = 0;
self.addEventListener('fetch', e => {
  const req = e.request, url = req.url;
  if (req.method !== 'GET') return;
  if (TILE_HOSTS.test(url)) { e.respondWith(tile(req)); return; }
  if (url.startsWith('https://unpkg.com/') || url.startsWith('https://fonts.g')) { e.respondWith(cacheFirst(req, LIBS)); return; }
  if (url.includes('/data/')) return; // fichiers de départements : stockés par l'appli elle-même
  if (new URL(url).origin === self.location.origin) { e.respondWith(networkFirst(req)); return; }
});
async function tile(req) {
  const c = await caches.open(TILES);
  const hit = await c.match(req.url);
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r.ok || r.type === 'opaque') {
      if (++tileCount % 200 === 0) trim(c);
      c.put(req.url, r.clone()).catch(() => {});
    }
    return r;
  } catch (err) {
    return new Response('', { status: 504 });
  }
}
async function trim(c) {
  const keys = await c.keys();
  if (keys.length > MAX_TILES) for (const k of keys.slice(0, keys.length - MAX_TILES)) await c.delete(k);
}
async function cacheFirst(req, name) {
  const c = await caches.open(name);
  const hit = await c.match(req, { ignoreVary: true });
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') c.put(req, r.clone()).catch(() => {});
  return r;
}
async function networkFirst(req) {
  const c = await caches.open(SHELL);
  try {
    // no-cache : on redemande toujours au site s'il y a une nouvelle version (sinon l'iPhone garde l'ancienne 10 min)
    const r = await fetch(req, { cache: 'no-cache' });
    if (r.ok) c.put(req, r.clone()).catch(() => {});
    return r;
  } catch (err) {
    return (await c.match(req, { ignoreSearch: true })) || (await c.match('./index.html')) || new Response('Hors ligne', { status: 503 });
  }
}
