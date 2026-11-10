import { webhookAlertSink } from './alert.js';
import { loadConfig } from './config.js';
import { runIngest } from './ingest.js';
import { jsonLogger } from './log.js';
import { FsStorage } from './storage.js';

/** Einstiegspunkt für den Kubernetes-CronJob. Exit 0 bei ok/skipped, 1 bei failed. */
async function main(): Promise<number> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    jsonLogger.log('error', 'ingest.config_invalid', { error: (err as Error).message });
    return 2;
  }
  const result = await runIngest({
    config,
    storage: new FsStorage(config.DATA_DIR),
    logger: jsonLogger,
    alert: webhookAlertSink(config.ALERT_WEBHOOK_URL, config.ENVIRONMENT, jsonLogger),
    now: () => Date.now(),
  });
  return result.result === 'failed' ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    jsonLogger.log('error', 'ingest.crashed', { error: String(err) });
    process.exitCode = 1;
  },
);
