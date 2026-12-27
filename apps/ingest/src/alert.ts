import type { Logger } from './log.js';
import {
  assertPublicResolution,
  assertSafeOutboundUrl,
  createGuardedFetch,
  dnsResolver,
  type HostResolver,
} from './urlguard.js';

export interface Alert {
  severity: 'low' | 'medium' | 'high';
  title: string;
  detail: string;
  runbook: string;
}

export type AlertSink = (alert: Alert) => Promise<void>;

/** Verhindert Massen-Erwähnungen/Links in Chat-Webhooks (<!channel>, <@user>, <url|text>). */
export function neutralizeChatMarkup(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 2000);
}

/**
 * Sendet einen Alarm an einen Webhook (Slack-/Teams-/Mattermost-kompatibles `text`-Feld).
 * Fehler beim Senden werden geloggt, brechen den Ingest aber nicht ab.
 */
export function webhookAlertSink(
  url: string | undefined,
  environment: string,
  logger: Logger,
  fetchImpl?: typeof fetch,
  resolveHost: HostResolver | null = fetchImpl ? null : dnsResolver,
): AlertSink {
  // Standard: guardedFetch (Adressprüfung bei jeder Verbindung, keine Redirects)
  const doFetch = fetchImpl ?? createGuardedFetch(resolveHost ?? dnsResolver);
  return async (alert) => {
    logger.log(alert.severity === 'high' ? 'error' : 'warn', 'alert', {
      severity: alert.severity,
      title: alert.title,
      detail: alert.detail,
      runbook: alert.runbook,
    });
    if (!url) return;
    try {
      const target = assertSafeOutboundUrl(url);
      if (resolveHost) await assertPublicResolution(target.hostname, resolveHost);
      const text = neutralizeChatMarkup(
        `[OTC ${environment}] ${alert.severity.toUpperCase()}: ${alert.title}\n${alert.detail}\nRunbook: ${alert.runbook}`,
      );
      const res = await doFetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Alle Textfelder neutralisiert – auch Empfänger, die nicht nur `text` auswerten
        body: JSON.stringify({
          text,
          severity: alert.severity,
          title: neutralizeChatMarkup(alert.title),
          detail: neutralizeChatMarkup(alert.detail),
          runbook: neutralizeChatMarkup(alert.runbook),
          environment,
        }),
        // Kein Folgen von Weiterleitungen: ein Redirect könnte auf interne Ziele zeigen
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) logger.log('error', 'alert.delivery_failed', { status: res.status });
    } catch (err) {
      // Fehlertyp ja, Meldung nein: sie könnte die Webhook-URL (Secret) enthalten
      logger.log('error', 'alert.delivery_failed', {
        status: (err as Error).name === 'UnsafeUrlError' ? 'unsafe_target' : 'network',
      });
    }
  };
}
