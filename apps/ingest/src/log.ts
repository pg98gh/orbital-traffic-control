/**
 * Strukturierte JSON-Logs (OPERATIONS.md). Niemals IP-Adressen, User-Agents oder Query-Strings
 * mit Nutzerdaten loggen. Der Ingest hat ohnehin keinen Nutzerkontakt.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  log(level: LogLevel, event: string, fields?: Record<string, unknown>): void;
}

export const jsonLogger: Logger = {
  log(level, event, fields = {}) {
    const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
    if (level === 'error' || level === 'warn') process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  },
};

export const silentLogger: Logger = { log() {} };
