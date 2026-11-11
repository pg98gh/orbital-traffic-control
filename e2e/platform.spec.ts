import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

const REQUIRED = [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
];

test('Security-Header auf / und /api/*', async ({ request }) => {
  for (const path of ['/', '/api/manifest', '/api/health', '/api/nope']) {
    const res = await request.get(path);
    for (const h of REQUIRED) expect(res.headers()[h], `${path} ${h}`).toBeTruthy();
  }
  expect((await request.post('/api/manifest')).status()).toBe(405);
  expect((await request.get('/api/snapshot/..%2f..%2fmanifest.json')).status()).toBe(400);
  expect((await request.get('/api/snapshot/abc')).status()).toBe(400);
});

test('XSS: HTML im Objektnamen wird als Text angezeigt', async ({ page, request }) => {
  const manifest = (await (await request.get('/api/manifest')).json()) as {
    current: { hash: string };
  };
  const snap = (await (await request.get(`/api/snapshot/${manifest.current.hash}`)).json()) as {
    objects: { OBJECT_NAME: string; NORAD_CAT_ID: number }[];
  };
  const evil = '<img src=x onerror="window.__xss=1">EVIL';
  const first = snap.objects[0];
  if (first) first.OBJECT_NAME = evil;
  await page.route(`**/api/snapshot/${manifest.current.hash}`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(snap) }),
  );
  await openApp(page);
  await page.getByRole('combobox', { name: 'Objekt suchen' }).fill('EVIL');
  await page.getByRole('option').first().click();
  await expect(page.locator('#panel-detail h2')).toHaveText(evil);
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  expect(await page.locator('#panel-detail img').count()).toBe(0);
});

test('Barrierefreiheit: axe-core ohne ernste Befunde (Hauptansicht und Listenansicht)', async ({
  page,
}) => {
  // axe ist auf emulierten Mobilgeräten (Software-WebGL im Hintergrund) deutlich langsamer
  test.setTimeout(150_000);
  await openApp(page);
  const main = await new AxeBuilder({ page }).exclude('#stage').analyze();
  const serious = main.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
  await page.getByRole('button', { name: 'Liste' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  const list = await new AxeBuilder({ page }).include('#list-view').analyze();
  const serious2 = list.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious2.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
});

test('Listenansicht komplett per Tastatur bedienbar', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('Tab'); // Skip-Link
  await expect(page.getByRole('link', { name: 'Zur Listenansicht springen' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('table')).toBeVisible();
  const search = page.locator('#list-search');
  await search.focus();
  await page.keyboard.type('ISS');
  await expect(page.getByRole('button', { name: /ISS \(ZARYA\) auswählen/ })).toBeVisible();
  await page.getByRole('button', { name: /ISS \(ZARYA\) auswählen/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#panel-detail')).toContainText('25544');
});

test('Offline: nach erstem Laden offline, Neuladen → App funktioniert mit Cache', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Service-Worker-Offline-Emulation in WebKit unzuverlässig');
  await openApp(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Seite einmal unter Kontrolle des Service Workers laden, damit alle Assets im Cache sind
  await page.reload();
  await expect(page.getByTestId('object-count')).toHaveText(/\d+ Objekte/);
  await page.waitForTimeout(1500);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('object-count')).toHaveText(/\d+ Objekte/, { timeout: 30_000 });
  await context.setOffline(false);
});

test('Touch: Bottom-Sheet auf Mobilgeräten bedienbar', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'nur mobile Profile');
  await openApp(page);
  await page.getByRole('button', { name: 'Filter' }).tap();
  const panel = page.locator('#panel-filters');
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  const vp = page.viewportSize();
  expect(box && vp && box.y + box.height).toBeGreaterThan((vp?.height ?? 0) * 0.5);
  await panel.getByRole('checkbox', { name: 'Trümmer' }).tap();
  await panel.getByRole('button', { name: 'Schließen' }).tap();
  await expect(panel).toBeHidden();
});
