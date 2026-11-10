import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

test('Suche & Auswahl: „ISS“ suchen, auswählen, Detailpanel, teilbarer Link', async ({ page }) => {
  await openApp(page);
  const search = page.getByRole('combobox', { name: 'Objekt suchen' });
  await search.fill('ISS');
  const option = page.getByRole('option', { name: /ISS \(ZARYA\)/ });
  await expect(option).toBeVisible();
  await option.click();
  const panel = page.locator('#panel-detail');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'ISS (ZARYA)' })).toBeVisible();
  await expect(panel).toContainText('25544');
  await expect(panel.locator('dd').nth(3)).toHaveText(/\d+ km/); // Höhe live
  await expect(page).toHaveURL(/sat=25544/);
  expect(page.url()).not.toMatch(/lat=|lon=/);
});

test('Suche per Tastatur (NORAD-ID) und Schließen mit Escape', async ({ page }) => {
  await openApp(page);
  await page.getByRole('combobox', { name: 'Objekt suchen' }).focus();
  await page.keyboard.type('25544');
  await expect(page.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Enter');
  const panel = page.locator('#panel-detail');
  await expect(panel).toBeVisible();
  await panel.focus();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('Geteilter Link öffnet das Objekt direkt', async ({ page }) => {
  await openApp(page, '/?sat=25544');
  await expect(page.locator('#panel-detail')).toContainText('ISS (ZARYA)');
});

test('Zeitsteuerung: Pause, Zeitraffer, „Jetzt“', async ({ page }) => {
  await openApp(page);
  const time = page.locator('.sim-time');
  await page.getByRole('button', { name: 'Pause' }).click();
  const paused = await time.textContent();
  await page.waitForTimeout(2200);
  await expect(time).toHaveText(paused ?? '');
  await page.getByRole('button', { name: 'Abspielen' }).click();
  await page.getByRole('radio', { name: 'Geschwindigkeit 1000×' }).click();
  await expect(page.getByRole('radio', { name: 'Geschwindigkeit 1000×' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(time).toContainText('gegenüber jetzt', { timeout: 10_000 });
  await page.getByRole('button', { name: 'Jetzt' }).click();
  await expect(time).not.toContainText('gegenüber jetzt');
  await expect(page.getByRole('radio', { name: 'Geschwindigkeit 1×' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});

test('Filter: Kategorie ausblenden reduziert die Objektanzahl', async ({ page }) => {
  await openApp(page);
  const before = Number(
    ((await page.getByTestId('object-count').textContent()) ?? '').replace(/\D/g, ''),
  );
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('checkbox', { name: 'Starlink' }).uncheck();
  await expect
    .poll(async () =>
      Number(((await page.getByTestId('object-count').textContent()) ?? '').replace(/\D/g, '')),
    )
    .toBeLessThan(before);
});

test('Sprache umschalten (Deutsch ↔ Englisch)', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Einstellungen' }).click();
  await page.getByLabel('Sprache').selectOption('en');
  await expect(page.getByTestId('object-count')).toContainText('objects');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
