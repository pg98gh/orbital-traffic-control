import { expect, test } from '@playwright/test';
import { cspViolations, openApp } from './helpers';

/**
 * Browser-Schutz (ADR-015) im echten Browser prüfen: nicht nur „Header vorhanden“, sondern
 * „Angriff scheitert“. Läuft nur, wo der Browser Trusted Types unterstützt.
 */
test('Trusted Types: HTML wird bereinigt, fremde Skripte/Worker und eigene Policies blockiert', async ({
  page,
}) => {
  await openApp(page);
  const supported = await page.evaluate(() => 'trustedTypes' in window);
  test.skip(!supported, 'Browser ohne Trusted Types (Direktive wird ignoriert)');

  const r = await page.evaluate(() => {
    const out: Record<string, string> = {};
    const w = window as unknown as Record<string, unknown>;
    w.__pwned = false;
    const div = document.createElement('div');
    // 1) innerHTML mit Event-Handler: Default-Policy bereinigt per DOMPurify
    div.innerHTML =
      '<img src="x" onerror="window.__pwned=true"><a href="javascript:alert(1)">x</a>';
    out.html = div.innerHTML;
    // 2) fremde Skript-URL
    try {
      const s = document.createElement('script');
      s.src = 'https://evil.example.net/x.js';
      out.script = 'erlaubt';
    } catch {
      out.script = 'blockiert';
    }
    // 3) Worker aus data:-URL (ohne Trusted Types nicht synchron blockiert; fremde Origins
    //    würden auch ohne TT immer scheitern und bewiesen nichts)
    try {
      new Worker('data:text/javascript,postMessage(1)');
      out.worker = 'erlaubt';
    } catch {
      out.worker = 'blockiert';
    }
    // 4) eigene Policy mit frei wählbarem Namen (würde Sinks öffnen)
    try {
      (
        window as unknown as { trustedTypes: { createPolicy: (n: string, r: object) => unknown } }
      ).trustedTypes.createPolicy('evil', { createHTML: (s: string) => s });
      out.policy = 'erlaubt';
    } catch {
      out.policy = 'blockiert';
    }
    // 5) zweite „dompurify“-Policy (Name ist erlaubt, aber schon von DOMPurify belegt;
    //    ohne 'allow-duplicates' muss das scheitern)
    try {
      (
        window as unknown as { trustedTypes: { createPolicy: (n: string, r: object) => unknown } }
      ).trustedTypes.createPolicy('dompurify', { createHTML: (s: string) => s });
      out.dompurify = 'erlaubt';
    } catch {
      out.dompurify = 'blockiert';
    }
    // 6) Default-Policy ein zweites Mal anlegen (Übernahme)
    try {
      (
        window as unknown as { trustedTypes: { createPolicy: (n: string, r: object) => unknown } }
      ).trustedTypes.createPolicy('default', { createHTML: (s: string) => s });
      out.default = 'erlaubt';
    } catch {
      out.default = 'blockiert';
    }
    return out;
  });
  await page.waitForTimeout(300); // onerror hätte asynchron gefeuert
  expect(await page.evaluate(() => (window as unknown as { __pwned: boolean }).__pwned)).toBe(
    false,
  );
  expect(r.html).not.toContain('onerror');
  expect(r.html).not.toContain('javascript:');
  expect(r).toMatchObject({
    script: 'blockiert',
    worker: 'blockiert',
    policy: 'blockiert',
    dompurify: 'blockiert',
    default: 'blockiert',
  });
  // Abgelehnte Sinks und Policies werden gemeldet (Monitoring über /api/csp-report);
  // securitypolicyviolation wird asynchron zugestellt, daher warten
  for (const d of ['require-trusted-types-for', 'trusted-types'])
    await expect
      .poll(async () => (await cspViolations(page)).some((x) => x.startsWith(d)), { message: d })
      .toBe(true);
});

test('Eigene Worker funktionieren weiter (Same-Origin über die Default-Policy)', async ({
  page,
}) => {
  await openApp(page);
  // Objekte werden nur angezeigt, wenn der Propagations-Worker läuft (openApp wartet darauf);
  // zusätzlich ein blob:-Worker der eigenen Origin (so erzeugt auch Cesium Worker)
  const ok = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'])));
        w.onmessage = () => resolve(true);
        w.onerror = () => resolve(false);
      }),
  );
  expect(ok).toBe(true);
});
