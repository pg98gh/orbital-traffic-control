import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

/**
 * Schutz gegen SSRF für alle ausgehenden Anfragen des Ingest (Datenquelle, Alarm-Webhook).
 * Zwei Stufen (SECURITY.md, „Ausgehende Anfragen“):
 *  1. statisch beim Laden der Konfiguration: nur https, Port 443, keine Zugangsdaten in der URL,
 *     keine IP-Literale aus privaten/reservierten Netzen, keine internen Namen, optional Host-Allowlist;
 *  2. zur Laufzeit bei JEDER Verbindung (`guardedFetch`): die Adressen, zu denen tatsächlich verbunden
 *     wird, müssen öffentlich sein. Prüfung und Verbindung nutzen dieselbe DNS-Auflösung, daher
 *     kein DNS-Rebinding-Zeitfenster (TOCTOU), auch nicht bei Retries.
 * Die NetworkPolicy des Ingest blockiert private Netze zusätzlich auf Netzebene.
 */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.175.48.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const V6_BLOCKED: [string, number][] = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['3fff::', 20],
  ['5f00::', 16],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];

const blocked = new BlockList();
for (const [net, prefix] of V4_BLOCKED) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of V6_BLOCKED) blocked.addSubnet(net, prefix, 'ipv6');

/** IPv6 → 8 Hextets (oder null bei ungültiger Eingabe). */
function expandV6(ip: string): number[] | null {
  let addr = ip;
  // Eingebettetes IPv4 am Ende (::ffff:1.2.3.4) in zwei Hextets umrechnen
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4Tail?.[1]) {
    const p = v4Tail[1].split('.').map(Number);
    if (p.some((n) => n > 255)) return null;
    const hi = (((p[0] ?? 0) << 8) | (p[1] ?? 0)).toString(16);
    const lo = (((p[2] ?? 0) << 8) | (p[3] ?? 0)).toString(16);
    addr = `${addr.slice(0, -v4Tail[1].length)}${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const parts = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const nums = parts.map((h) => (/^[0-9a-f]{1,4}$/i.test(h) ? parseInt(h, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

function embeddedV4(h: number[]): string {
  const a = h[6] ?? 0;
  const b = h[7] ?? 0;
  return `${a >> 8}.${a & 0xff}.${b >> 8}.${b & 0xff}`;
}

/** true für Loopback, private, Link-Local (inkl. Metadatendienst), CGNAT, Multicast, reservierte Netze. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family !== 6) return true; // unbekannt → als unsicher behandeln
  const h = expandV6(ip);
  if (!h) return true;
  const prefix96 = h.slice(0, 6);
  // IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96) und NAT64 (64:ff9b::/96)
  // → eingebettetes IPv4 prüfen; IPv4-compatible (::/96, veraltet) ist immer gesperrt
  const mapped = prefix96.every((x, i) => (i === 5 ? x === 0xffff : x === 0));
  const translated = prefix96.every((x, i) => (i === 4 ? x === 0xffff : x === 0));
  const compat = prefix96.every((x) => x === 0);
  const nat64 = h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0);
  if (compat) return true;
  if (mapped || translated || nat64) return blocked.check(embeddedV4(h), 'ipv4');
  return blocked.check(h.map((x) => x.toString(16)).join(':'), 'ipv6');
}

const INTERNAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.intranet',
  '.lan',
  '.home.arpa',
  '.svc',
  '.cluster.local',
  '.default',
  '.kube-system',
];

function hostMatches(host: string, allowed: string): boolean {
  const a = allowed.toLowerCase().replace(/\.$/, '');
  return host === a || host.endsWith(`.${a}`);
}

/**
 * Prüft eine ausgehende URL statisch und gibt sie geparst zurück.
 * `allowedHosts` leer = jeder öffentliche Host (z. B. Webhook-Anbieter), sonst nur diese und Subdomains.
 */
export function assertSafeOutboundUrl(raw: string, allowedHosts: readonly string[] = []): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('URL ist ungültig');
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('Nur https:// ist erlaubt');
  if (url.username || url.password) {
    throw new UnsafeUrlError('Zugangsdaten in der URL sind nicht erlaubt');
  }
  if (url.port && url.port !== '443') throw new UnsafeUrlError('Nur Port 443 ist erlaubt');
  const name = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (/\.\./.test(name) || name.startsWith('.')) {
    throw new UnsafeUrlError('Hostname enthält leere Labels');
  }
  const host = name.replace(/\.$/, '');
  if (isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new UnsafeUrlError(`Ziel ${host} liegt in einem privaten/reservierten Netz`);
    }
  } else if (
    host === 'localhost' ||
    !host.includes('.') ||
    INTERNAL_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    throw new UnsafeUrlError(`Host ${host} ist ein interner Name`);
  }
  if (allowedHosts.length > 0 && !allowedHosts.some((a) => hostMatches(host, a))) {
    throw new UnsafeUrlError(
      `Host ${host} ist nicht erlaubt (Allowlist: ${allowedHosts.join(', ')})`,
    );
  }
  return url;
}

export type HostResolver = (hostname: string) => Promise<string[]>;

/**
 * Auflösung als FQDN (Schlusspunkt): Suchdomains des Pods (`*.svc.cluster.local`) greifen nicht,
 * Kurz-Namen wie `kubernetes.default` lösen also nicht ins Cluster auf.
 */
const fqdn = (h: string) => (isIP(h) || h.endsWith('.') ? h : `${h}.`);

export const dnsResolver: HostResolver = async (hostname) =>
  (await lookup(fqdn(hostname), { all: true, verbatim: true })).map((a) => a.address);

/**
 * `lookup` für node:https: löst auf und verweigert die Verbindung, sobald eine Adresse privat ist.
 * Prüfung und Verbindung verwenden damit dieselbe Antwort (kein DNS-Rebinding-Zeitfenster).
 */
export function guardedLookup(resolve: HostResolver = dnsResolver): LookupFunction {
  return (hostname, options, callback) => {
    const done = callback as (
      err: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    resolve(hostname)
      .then((addresses) => {
        if (addresses.length === 0) throw new UnsafeUrlError(`Host ${hostname} löst nicht auf`);
        const bad = addresses.filter(isPrivateAddress);
        if (bad.length > 0) {
          throw new UnsafeUrlError(
            `Host ${hostname} löst auf private Adresse(n) auf: ${bad.join(', ')}`,
          );
        }
        const list = addresses.map((address) => ({ address, family: isIP(address) }));
        if (options.all) done(null, list);
        else done(null, list[0]?.address ?? '', list[0]?.family ?? 4);
      })
      .catch((err: NodeJS.ErrnoException) => done(err, ''));
  };
}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * Minimales, `fetch`-kompatibles HTTPS-GET/POST über node:https mit `guardedLookup`.
 * Folgt nie Weiterleitungen (`redirect: 'error'` → Fehler bei 3xx, sonst 3xx-Antwort zurück).
 */
export function createGuardedFetch(resolve: HostResolver = dnsResolver): typeof fetch {
  const lookupFn = guardedLookup(resolve);
  const guarded = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = assertSafeOutboundUrl(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? Buffer.from(init.body) : undefined;
    if (init.body !== undefined && init.body !== null && body === undefined) {
      throw new TypeError('guardedFetch: nur String-Bodies');
    }
    if (body) headers.set('content-length', String(body.length));
    return new Promise<Response>((resolveRes, reject) => {
      const signal = init.signal ?? undefined;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const req = request(
        url,
        {
          method: init.method ?? 'GET',
          headers: Object.fromEntries(headers),
          lookup: lookupFn,
          // keine Wiederverwendung von Verbindungen über Prüfungen hinweg
          agent: false,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && init.redirect === 'error') {
            res.destroy();
            reject(new UnsafeUrlError(`Weiterleitung (HTTP ${status}) nicht erlaubt`));
            return;
          }
          const responseHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            for (const item of Array.isArray(v) ? v : v === undefined ? [] : [v]) {
              responseHeaders.append(k, item);
            }
          }
          const stream = NULL_BODY.has(status)
            ? null
            : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
          if (stream === null) res.resume();
          signal?.addEventListener('abort', () => res.destroy(signal.reason as Error), {
            once: true,
          });
          resolveRes(new Response(stream, { status, headers: responseHeaders }));
        },
      );
      signal?.addEventListener('abort', () => req.destroy(signal.reason as Error), { once: true });
      req.on('error', reject);
      req.end(body);
    });
  };
  return guarded as typeof fetch;
}

/** Vorabprüfung (schnelles Scheitern mit klarer Meldung); die maßgebliche Prüfung ist `guardedLookup`. */
export async function assertPublicResolution(
  hostname: string,
  resolve: HostResolver = dnsResolver,
): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new UnsafeUrlError(`Ziel ${host} ist privat`);
    return;
  }
  const addresses = await resolve(host);
  if (addresses.length === 0) throw new UnsafeUrlError(`Host ${host} löst nicht auf`);
  const bad = addresses.filter(isPrivateAddress);
  if (bad.length > 0) {
    throw new UnsafeUrlError(`Host ${host} löst auf private Adresse(n) auf: ${bad.join(', ')}`);
  }
}
