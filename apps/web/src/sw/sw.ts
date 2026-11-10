/// <reference lib="webworker" />
/**
 * Service Worker: App-Shell vorab cachen, Assets cache-first, Manifest network-first,
 * Snapshots network-first mit Cache-Fallback (max. 2 Snapshots). Keine Drittanbieter-Anfragen.
 */
declare const __PRECACHE__: string[];
declare const __VERSION__: string;

const sw = globalThis as unknown as ServiceWorkerGlobalScope;

const SHELL = `otc-shell-${__VERSION__}`;
const STATIC = 'otc-static';
const DATA = 'otc-data';
const SNAPSHOTS = 'otc-snapshots';
const KNOWN = new Set([SHELL, STATIC, DATA, SNAPSHOTS]);

sw.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(__PRECACHE__)));
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (!KNOWN.has(key)) await caches.delete(key);
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void sw.skipWaiting();
});

async function networkFirst(req: Request, cacheName: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) await cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req: Request, cacheName: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  const hit = (await cache.match(req)) ?? (await caches.match(req));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await cache.put(req, res.clone());
  return res;
}

async function snapshot(req: Request): Promise<Response> {
  const res = await networkFirst(req, SNAPSHOTS);
  const cache = await caches.open(SNAPSHOTS);
  const keys = await cache.keys();
  // Nur die neuesten 2 Snapshots behalten
  for (const old of keys.slice(0, Math.max(0, keys.length - 2))) await cache.delete(old);
  return res;
}

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== sw.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => (await caches.match('/index.html')) ?? Response.error()),
    );
    return;
  }
  if (url.pathname === '/api/manifest') {
    event.respondWith(networkFirst(req, DATA));
  } else if (url.pathname.startsWith('/api/snapshot/')) {
    event.respondWith(snapshot(req));
  } else if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/cesium/')) {
    event.respondWith(cacheFirst(req, STATIC));
  } else if (
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/data/') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(cacheFirst(req, SHELL));
  }
});

export {};
