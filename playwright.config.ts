import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4310);
const chromiumArgs = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
// Lokal kann ein vorinstalliertes Chromium verwendet werden (z. B. /opt/pw-browsers/chromium).
const executablePath = process.env.PW_CHROMIUM_PATH;
const chromiumLaunch = { args: chromiumArgs, ...(executablePath ? { executablePath } : {}) };

export default defineConfig({
  testDir: 'e2e',
  // CI-Runner rendern WebGL ohne GPU (Software-Rasterisierung) – großzügiger, aber fester Rahmen
  timeout: process.env.CI ? 90_000 : 60_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0, // Flaky Tests werden behoben, nicht per Retry versteckt (TESTING.md)
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    serviceWorkers: 'allow',
  },
  webServer: {
    command: 'node scripts/e2e-server.mjs',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    // CI-Runner rendern WebGL ohne GPU (Software-Rasterisierung) – großzügiger, aber fester Rahmen
    timeout: process.env.CI ? 90_000 : 60_000,
    env: { E2E_PORT: String(PORT) },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: chromiumLaunch } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'Pixel 7', use: { ...devices['Pixel 7'], launchOptions: chromiumLaunch } },
    { name: 'iPhone 14', use: { ...devices['iPhone 14'] } },
    { name: 'iPad', use: { ...devices['iPad (gen 7)'] } },
  ],
});
