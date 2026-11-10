import type { IncomingMessage } from 'node:http';

/**
 * Token-Bucket pro Client-IP, nur im Arbeitsspeicher (IPs werden weder geloggt noch gespeichert).
 * Ergänzt das Rate-Limit am Ingress (Defense in Depth).
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; updated: number }>();
  private readonly ratePerMs: number;

  constructor(
    private readonly perMinute: number,
    private readonly burst = Math.max(1, Math.ceil(perMinute / 6)),
    private readonly maxEntries = 50_000,
  ) {
    this.ratePerMs = perMinute / 60_000;
  }

  /** true = erlaubt */
  take(key: string, now: number): boolean {
    if (this.perMinute <= 0) return true;
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxEntries) this.prune(now);
      b = { tokens: this.burst, updated: now };
    } else {
      this.buckets.delete(key); // ans Ende (LRU-Reihenfolge)
    }
    this.buckets.set(key, b);
    b.tokens = Math.min(this.burst, b.tokens + (now - b.updated) * this.ratePerMs);
    b.updated = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  prune(now: number): void {
    const fullAfterMs = this.burst / this.ratePerMs;
    for (const [k, b] of this.buckets) {
      if (now - b.updated > fullAfterMs) this.buckets.delete(k);
    }
    // Immer noch voll: älteste Einträge (Map-Reihenfolge = LRU) entfernen statt alle Limits zu löschen
    for (const k of this.buckets.keys()) {
      if (this.buckets.size < this.maxEntries) break;
      this.buckets.delete(k);
    }
  }

  get size(): number {
    return this.buckets.size;
  }
}

/** Client-IP: hinter `hops` vertrauenswürdigen Proxys der entsprechende Eintrag von rechts in X-Forwarded-For. */
export function clientKey(req: IncomingMessage, hops: number): string {
  const remote = req.socket.remoteAddress ?? 'unknown';
  if (hops <= 0) return normalizeIp(remote);
  const xff = req.headers['x-forwarded-for'];
  const list = (Array.isArray(xff) ? xff.join(',') : (xff ?? ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return normalizeIp(list[list.length - hops] ?? remote);
}

/** IPv6 auf das /64-Präfix kürzen (ein Anschluss erhält typischerweise ein ganzes /64). */
export function normalizeIp(ip: string): string {
  const v = ip.replace(/^::ffff:/, '');
  if (!v.includes(':')) return v;
  const [head = '', tail = ''] = v.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = v.includes('::')
    ? [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
    : h;
  return `${full
    .slice(0, 4)
    .map((x) => x.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
