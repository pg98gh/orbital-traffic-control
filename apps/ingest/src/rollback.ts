import { clearHalt, rollbackData } from './ingest.js';
import { jsonLogger } from './log.js';
import { FsStorage } from './storage.js';

/**
 * Betriebswerkzeug (OPERATIONS.md RB-1/RB-3):
 *   node rollback.js data --confirm        Manifest auf previous zurücksetzen
 *   node rollback.js clear-halt --confirm  Ingest-Halt nach Klärung aufheben
 * In Kubernetes: kubectl exec deploy/<release>-otc-server -- node /app/ingest/rollback.js data --confirm
 */
async function main(): Promise<number> {
  const [cmd, flag] = process.argv.slice(2);
  if (flag !== '--confirm' || (cmd !== 'data' && cmd !== 'clear-halt')) {
    process.stderr.write('Verwendung: rollback.js <data|clear-halt> --confirm\n');
    return 2;
  }
  const storage = new FsStorage(process.env.DATA_DIR ?? '/data');
  if (cmd === 'data') {
    const m = await rollbackData(storage);
    jsonLogger.log('info', 'ops.rollback_data', {
      snapshotHash: m.current.hash,
      createdAt: m.current.createdAt,
    });
  } else {
    await clearHalt(storage);
    jsonLogger.log('info', 'ops.clear_halt', {});
  }
  return 0;
}

main().then(
  (c) => (process.exitCode = c),
  (err: unknown) => {
    jsonLogger.log('error', 'ops.failed', { error: (err as Error).message });
    process.exitCode = 1;
  },
);
