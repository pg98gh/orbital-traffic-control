import DOMPurify from 'dompurify';

/**
 * Trusted Types (ADR-015): Die CSP verlangt `require-trusted-types-for 'script'`. Damit akzeptieren
 * DOM-XSS-Sinks (innerHTML, script.src, new Worker, importScripts …) keine Strings mehr, nur noch
 * Werte, die eine erlaubte Policy erzeugt hat. Die Default-Policy greift für Code, der selbst keine
 * Policy nutzt (v. a. CesiumJS):
 *  - HTML wird immer mit DOMPurify bereinigt (Cesium-Credits, Fehlerpanel),
 *  - Skript-URLs nur von der eigenen Origin (auch `blob:` der eigenen Origin),
 *  - Skript-Quelltext wird nie erzeugt (entspricht script-src ohne 'unsafe-eval').
 * Ablehnung = `null` zurückgeben, nicht werfen: Dann meldet der Browser den Verstoß selbst
 * (securitypolicyviolation, /api/csp-report) und blockiert im Enforce-Modus; im Report-Only-Modus
 * lässt er durch. Eine geworfene Exception würde ohne Meldung und auch unter Report-Only blockieren.
 * Ohne Trusted-Types-Unterstützung (alte Browser) wird die Policy nie aufgerufen; dort gilt nur die CSP.
 * In Worker-Realms gibt es keine Default-Policy: String-Sinks dort (importScripts, new Worker) werden
 * blockiert (fail closed). Muss als erstes Modul ausgewertet werden (erster Import in main.ts).
 */

const ERR = 'Trusted Types';

/** Nur absolute URLs der eigenen Origin; wirft sonst (der Sink wird blockiert und gemeldet). */
export function checkScriptURL(url: string, base: string): string {
  let u: URL;
  try {
    u = new URL(url, base);
  } catch {
    throw new TypeError(`${ERR}: ungültige Skript-URL`);
  }
  const own = new URL(base).origin;
  const ok =
    u.protocol === 'blob:'
      ? u.origin === own
      : (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === own;
  if (!ok) throw new TypeError(`${ERR}: Skript-URL außerhalb der eigenen Origin blockiert`);
  return u.href;
}

export interface PolicyRules {
  createHTML(input: string): string | null;
  createScript(input: string): string | null;
  createScriptURL(input: string): string | null;
}

/** Regeln der Default-Policy, testbar ohne Browser. */
export function createDefaultPolicyRules(
  base: () => string,
  sanitize: (html: string) => string,
): PolicyRules {
  let busy = false;
  return {
    createHTML(input) {
      // Ruft der Sanitizer seinerseits einen Sink mit einem String auf, landet das hier erneut:
      // ablehnen statt endlos zu rekursieren (fail closed).
      if (busy) return null;
      busy = true;
      try {
        return sanitize(input);
      } finally {
        busy = false;
      }
    },
    createScript() {
      return null; // dynamischer Skript-Quelltext ist nie erlaubt
    },
    createScriptURL(input) {
      try {
        return checkScriptURL(input, base());
      } catch {
        return null;
      }
    },
  };
}

interface TrustedTypesLike {
  createPolicy(name: string, rules: PolicyRules): unknown;
}

/** Legt die Default-Policy an (Browser ohne Trusted Types: nichts zu tun, CSP-Direktive wird ignoriert). */
export function installDefaultPolicy(): void {
  const tt = (globalThis as { trustedTypes?: TrustedTypesLike }).trustedTypes;
  if (!tt) return;
  tt.createPolicy(
    'default',
    createDefaultPolicyRules(
      () => globalThis.location.href,
      (html) => DOMPurify.sanitize(html, { RETURN_TRUSTED_TYPE: false }),
    ),
  );
  // Selbsttest: Konnte DOMPurify seine eigene Policy nicht anlegen, liefert sanitize still '' –
  // dann verschwände jede HTML-Ausgabe (z. B. Cesium-Credits) unbemerkt. Laut scheitern statt dessen.
  if (DOMPurify.sanitize('<b>x</b>', { RETURN_TRUSTED_TYPE: false }) !== '<b>x</b>') {
    throw new Error(`${ERR}: DOMPurify arbeitet nicht (Policy „dompurify“ nicht verfügbar)`);
  }
}

installDefaultPolicy();
