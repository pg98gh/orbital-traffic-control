import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

const LAT = 48.2082;
const LON = 16.3738;

test.use({ geolocation: { latitude: LAT, longitude: LON }, permissions: ['geolocation'] });

test('Überflüge: Standort per Geolocation, Liste erscheint, Koordinaten verlassen nie das Gerät', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
  await openApp(page);
  await page.getByRole('button', { name: 'Überflüge' }).click();
  const panel = page.locator('#panel-passes');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Meinen Standort verwenden' }).click();
  await expect(panel.getByTestId('current-location')).toContainText('Mein Standort');
  await expect(panel.locator('.pass').first()).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator('.countdown').first()).not.toBeEmpty();
  // Polardiagramm
  await panel.locator('.pass-details summary').first().click();
  await expect(panel.locator('svg.polar').first()).toBeVisible();
  // Netzwerk-Mitschnitt: keine Koordinaten in URLs oder Bodies
  const coordPattern = /48[.,]2|16[.,]3|lat=|lon=|latitude|longitude/i;
  const leaking = requests.filter((r) => coordPattern.test(r));
  expect(leaking).toEqual([]);
  expect(page.url()).not.toMatch(coordPattern);
});

test('Überflüge: Stadt manuell wählen (gebündelte Liste), Opt-in-Speicherung und Löschen', async ({
  page,
}) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Überflüge' }).click();
  const panel = page.locator('#panel-passes');
  const city = panel.getByLabel('Stadt wählen');
  await city.fill('Wien');
  await city.press('Enter');
  await city.dispatchEvent('change');
  await expect(panel.getByTestId('current-location')).toContainText('Wien');
  await panel.getByRole('checkbox', { name: 'Standort auf diesem Gerät merken' }).check();
  expect(await page.evaluate(() => localStorage.getItem('otc.prefs.v1'))).toContain('Wien');
  await panel.getByRole('button', { name: 'Gespeicherte Daten löschen' }).click();
  expect(await page.evaluate(() => localStorage.getItem('otc.prefs.v1'))).toBeNull();
});
