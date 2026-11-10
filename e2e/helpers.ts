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
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { get: () => ['de-AT', 'de'] });
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp ??= [];
      (window as unknown as { __csp: string[] }).__csp.push(
        `${e.violatedDirective} ${e.sourceFile}:${e.lineNumber}`,
      );
    });
  });
  await page.goto(path);
  await expect(page.getByTestId('object-count')).toHaveText(/\d+ Objekte/);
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
