import { expect, test } from '@playwright/test';
import { cspViolations, disableWebGL, objectCount, openApp } from './helpers';

test('Smoke: Startseite lädt, Globus/Karte sichtbar, Objekte > 0, Datenalter, keine CSP-Fehler', async ({
  page,
}) => {
  const c = await openApp(page);
  expect(await objectCount(page)).toBeGreaterThan(500);
  await expect(page.getByTestId('data-age')).toContainText('Bahndaten von');
  await expect(page.locator('#stage canvas').first()).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await cspViolations(page)).toEqual([]);
  // Erstbesuch: Service Worker wird installiert, darf aber keinen „Neue Version“-Hinweis auslösen
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForTimeout(500);
  await expect(page.locator('[data-banner="update"]')).toHaveCount(0);
  expect(c.csp).toEqual([]);
  expect(c.errors).toEqual([]);
});

test('Kein WebGL → 2D-Fallback funktioniert', async ({ page }) => {
  await disableWebGL(page);
  await openApp(page);
  await expect(page.locator('#stage')).toHaveAttribute('data-renderer', '2d');
  await expect(page.locator('[data-banner="webgl"]')).toBeVisible();
  await expect(page.locator('canvas.map2d')).toBeVisible();
  expect(await objectCount(page)).toBeGreaterThan(500);
});

test('Fallback-Kette: aktueller Snapshot nicht erreichbar → vorheriger mit Banner', async ({
  page,
  request,
}) => {
  const manifest = (await (await request.get('/api/manifest')).json()) as {
    current: { hash: string };
    previous: { hash: string } | null;
  };
  expect(manifest.previous).not.toBeNull();
  await page.route(`**/api/snapshot/${manifest.current.hash}`, (r) =>
    r.fulfill({ status: 503, body: 'down' }),
  );
  await openApp(page);
  await expect(page.locator('[data-banner="src-previous"]')).toBeVisible();
});

test('Fallback-Kette: API komplett blockiert → gebündelter Fallback mit Warnbanner', async ({
  page,
  request,
  context,
}) => {
  const manifest = (await (await request.get('/api/manifest')).json()) as {
    current: { hash: string };
  };
  const snap = await (await request.get(`/api/snapshot/${manifest.current.hash}`)).body();
  const { gzipSync } = await import('node:zlib');
  await context.route('**/api/**', (r) => r.abort());
  await context.route('**/fallback/snapshot.json.gz', (r) =>
    r.fulfill({ status: 200, contentType: 'application/gzip', body: gzipSync(snap) }),
  );
  await openApp(page);
  await expect(page.locator('[data-banner="src-fallback"]')).toBeVisible();
});

test('Fallback-Kette: alles blockiert → Fehlerseite mit „Erneut versuchen“', async ({
  page,
  context,
}) => {
  await context.route('**/api/**', (r) => r.abort());
  await context.route('**/fallback/**', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('fatal')).toBeVisible();
  await expect(page.getByRole('button', { name: /Erneut versuchen|Try again/ })).toBeVisible();
});
