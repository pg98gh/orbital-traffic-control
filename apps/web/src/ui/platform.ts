import type { Snapshot } from '@otc/schema';
import type { LoaderDeps } from '../lib/loader.js';

const DATA_CACHE = 'otc-data';
const LAST_KEY = '/__otc/last-snapshot';

async function streamToText(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

export async function gunzipText(data: ArrayBuffer): Promise<string> {
  const ds = new DecompressionStream('gzip');
  return streamToText(new Blob([data]).stream().pipeThrough(ds));
}

/** Browser-Implementierung der Lade-Abhängigkeiten (Cache Storage, Dekompression). */
export function browserLoaderDeps(): LoaderDeps {
  return {
    fetch: (input, init) => window.fetch(input, init),
    decompressGzip: gunzipText,
    lastSnapshot: {
      async read() {
        if (!('caches' in window)) return null;
        const cache = await caches.open(DATA_CACHE);
        const res = await cache.match(LAST_KEY);
        if (!res?.body) return null;
        return JSON.parse(
          await streamToText(res.body.pipeThrough(new DecompressionStream('gzip'))),
        ) as Snapshot;
      },
      async write(snapshot) {
        if (!('caches' in window)) return;
        const body = new Blob([JSON.stringify(snapshot)])
          .stream()
          .pipeThrough(new CompressionStream('gzip'));
        const blob = await new Response(body).blob();
        const cache = await caches.open(DATA_CACHE);
        await cache.put(
          LAST_KEY,
          new Response(blob, { headers: { 'Content-Type': 'application/gzip' } }),
        );
      },
    },
  };
}

/** Service Worker registrieren; neue Version → dezenter Hinweis, kein erzwungenes Neuladen. */
export function registerServiceWorker(onUpdate: (apply: () => void) => void): void {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  // Nur ein Update, wenn diese Seite schon von einem (älteren) Service Worker gesteuert wurde –
  // bei der Erstinstallation gibt es nichts zu aktualisieren.
  const hadController = navigator.serviceWorker.controller !== null;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        // Nur nach ausdrücklichem Klick auf „Neu laden“ neu laden – nicht beim ersten
        // Install, wenn clients.claim() ebenfalls ein controllerchange auslöst.
        let updateRequested = false;
        const notify = (w: ServiceWorker) =>
          onUpdate(() => {
            updateRequested = true;
            w.postMessage({ type: 'SKIP_WAITING' });
          });
        if (hadController && reg.waiting) notify(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const w = reg.installing;
          w?.addEventListener('statechange', () => {
            if (w.state === 'installed' && hadController) notify(w);
          });
        });
        let reloading = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (reloading || !updateRequested) return;
          reloading = true;
          window.location.reload();
        });
      })
      .catch((err: unknown) => console.warn('Service Worker nicht registriert', err));
  });
}
