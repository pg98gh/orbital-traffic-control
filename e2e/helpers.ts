import { expect, type Page } from '@playwright/test';

export interface Collected {
  csp: string[];
  errors: string[];
}

/** Lädt die App (deutsch) und wartet, bis Objekte angezeigt werden. */
export async function openApp(page: Page, path = '/'): Promise<Collected> {
  const collected: Collected = { csp: [], errors: [] };
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|CSP/i.test(m.text()))
      collected.csp.push(m.text());
  });
  page.on('pageerror', (e) => collected.errors.push(e.message));
  // Nur zur Diagnose (nicht Teil der Assertions): Konsolenfehler und fehlgeschlagene Requests
  const diagnostics: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') diagnostics.push(`console: ${m.text()}`);
  });
  page.on('requestfailed', (r) =>
    diagnostics.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ''}`),
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { get: () => ['de-AT', 'de'] });
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp ??= [];
      (window as unknown as { __csp: string[] }).__csp.push(
        `${e.violatedDirective} ${e.sourceFile}:${e.lineNumber}`,
      );
    });
  });
  // Nicht auf 'load' warten: hängt in manchen Engines an nachgeladenen Ressourcen; die App-Bereitschaft prüft die folgende Assertion
  try {
    // CI-Runner sind langsamer (2 Worker mit Software-WebGL): Navigation darf einen Großteil des
    // Test-Budgets (90 s) nutzen. Kein Retry – ein echter Hänger schlägt weiterhin fehl.
    await page.goto(path, {
      waitUntil: 'domcontentloaded',
      timeout: process.env.CI ? 60_000 : 30_000,
    });
  } catch (err) {
    throw new Error(
      `${(err as Error).message}\nBrowser-Fehler bei der Navigation:\n${[...collected.errors, ...diagnostics].slice(0, 20).join('\n')}`,
      { cause: err },
    );
  }
  try {
    await expect(page.getByTestId('object-count')).toHaveText(/\d+ Objekte/);
  } catch (err) {
    // Browser-Fehler mit ausgeben, damit CI-Fehlschläge ohne Artefakt-Download diagnostizierbar sind
    throw new Error(
      `${(err as Error).message}\nBrowser-Fehler:\n${[...collected.errors, ...diagnostics].slice(0, 20).join('\n')}`,
      { cause: err },
    );
  }
  await expect(page.locator('#stage[data-renderer]')).toBeAttached();
  return collected;
}

export async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
}

export async function objectCount(page: Page): Promise<number> {
  const t = (await page.getByTestId('object-count').textContent()) ?? '';
  return Number(t.replace(/\D/g, ''));
}

/** Simuliert ein Gerät ohne WebGL (vor dem Laden aufrufen). */
export async function disableWebGL(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      ...args: unknown[]
    ) {
      if (/webgl/i.test(type)) return null;
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...args);
    } as typeof orig;
  });
}
