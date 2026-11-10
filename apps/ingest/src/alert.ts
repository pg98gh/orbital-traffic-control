import type { Logger } from './log.js';

export interface Alert {
  severity: 'low' | 'medium' | 'high';
  title: string;
  detail: string;
  runbook: string;
}

export type AlertSink = (alert: Alert) => Promise<void>;

/**
 * Sendet einen Alarm an einen Webhook (Slack-/Teams-/Mattermost-kompatibles `text`-Feld).
 * Fehler beim Senden werden geloggt, brechen den Ingest aber nicht ab.
 */
export function webhookAlertSink(
  url: string | undefined,
  environment: string,
  logger: Logger,
  fetchImpl: typeof fetch = fetch,
): AlertSink {
  return async (alert) => {
    logger.log(alert.severity === 'high' ? 'error' : 'warn', 'alert', {
      severity: alert.severity,
      title: alert.title,
      detail: alert.detail,
      runbook: alert.runbook,
    });
    if (!url) return;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `[OTC ${environment}] ${alert.severity.toUpperCase()}: ${alert.title}\n${alert.detail}\nRunbook: ${alert.runbook}`,
          ...alert,
          environment,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) logger.log('error', 'alert.delivery_failed', { status: res.status });
    } catch {
      logger.log('error', 'alert.delivery_failed', { status: 'network' });
    }
  };
}
