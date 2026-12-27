import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { fetchGroup } from '../src/source.js';
import {
  UnsafeUrlError,
  createGuardedFetch,
  guardedLookup,
  assertPublicResolution,
  assertSafeOutboundUrl,
  isPrivateAddress,
} from '../src/urlguard.js';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // AWS-/Cloud-Metadatendienst
    '100.64.0.1',
    '0.0.0.0',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe', // 169.254.169.254 als IPv4-mapped (Hex-Schreibweise)
    'fd00:ec2::254', // AWS-IMDS über IPv6
    '64:ff9b::a9fe:a9fe', // NAT64 auf 169.254.169.254
    '::ffff:0:7f00:1', // IPv4-translated 127.0.0.1
    '::100', // IPv4-compatible (veraltet)
    '3fff::1', // Dokumentation (RFC 9637)
    '5f00::1', // SRv6
    '192.31.196.1',
  ])('%s ist privat/reserviert', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each(['1.1.1.1', '104.168.149.178', '172.32.0.1', '2606:4700::1111', '2a00:1450::1'])(
    '%s ist öffentlich',
    (ip) => {
      expect(isPrivateAddress(ip)).toBe(false);
    },
  );
});

describe('assertSafeOutboundUrl', () => {
  const ok = (u: string, hosts: string[] = []) => assertSafeOutboundUrl(u, hosts).hostname;

  it('akzeptiert https-URLs auf erlaubten Hosts und deren Subdomains', () => {
    expect(ok('https://celestrak.org/NORAD/x', ['celestrak.org'])).toBe('celestrak.org');
    expect(ok('https://www.celestrak.org/x', ['celestrak.org'])).toBe('www.celestrak.org');
    expect(ok('https://hooks.slack.com/services/x')).toBe('hooks.slack.com');
    expect(ok('https://example.org:443/x')).toBe('example.org');
  });

  it.each([
    ['http://celestrak.org/x', /https/],
    ['https://user:pw@celestrak.org/x', /Zugangsdaten/],
    ['https://celestrak.org:8443/x', /Port/],
    ['https://127.0.0.1/x', /privat/],
    ['https://169.254.169.254/latest/meta-data/', /privat/],
    ['https://[::1]/x', /privat/],
    ['https://[::ffff:169.254.169.254]/x', /privat/],
    ['https://2130706433/x', /privat/], // 127.0.0.1 als Dezimalzahl (WHATWG normalisiert)
    ['https://0x7f.1/x', /privat/],
    ['https://localhost/x', /intern/],
    ['https://api.localhost/x', /intern/],
    ['https://metadata.google.internal/x', /intern/],
    ['https://printer.local/x', /intern/],
    ['https://otc-server.otc.svc.cluster.local/x', /intern/],
    ['https://intranet/x', /intern/],
    ['https://localhost../x', /leere Labels/],
    ['https://foo.svc.cluster.local../x', /leere Labels/],
    ['https://kubernetes.default/x', /intern/],
    ['https://evil.example/x', /nicht erlaubt/],
    ['https://celestrak.org.evil.example/x', /nicht erlaubt/],
    ['https://notcelestrak.org/x', /nicht erlaubt/],
    ['kaputt', /ungültig/i],
  ])('lehnt %s ab', (u, msg) => {
    expect(() => assertSafeOutboundUrl(u, ['celestrak.org'])).toThrow(UnsafeUrlError);
    expect(() => assertSafeOutboundUrl(u, ['celestrak.org'])).toThrow(msg);
  });
});

describe('assertPublicResolution', () => {
  it('lehnt Hosts ab, deren DNS-Auflösung auf private Adressen zeigt (DNS-Rebinding)', async () => {
    await expect(
      assertPublicResolution('celestrak.org', async () => ['104.168.149.178', '10.0.0.5']),
    ).rejects.toThrow(/10\.0\.0\.5/);
    await expect(
      assertPublicResolution('celestrak.org', async () => ['104.168.149.178']),
    ).resolves.toBeUndefined();
  });

  it('IP-Literale werden ohne DNS geprüft', async () => {
    let called = false;
    const lookup = async () => {
      called = true;
      return [];
    };
    await expect(assertPublicResolution('1.1.1.1', lookup)).resolves.toBeUndefined();
    expect(called).toBe(false);
  });

  it('leere Auflösung ist ein Fehler', async () => {
    await expect(assertPublicResolution('x.example', async () => [])).rejects.toThrow(
      UnsafeUrlError,
    );
  });
});

describe('guardedLookup / guardedFetch (Prüfung bei jeder Verbindung)', () => {
  const run = (lookup: ReturnType<typeof guardedLookup>, all: boolean) =>
    new Promise<{ err: Error | null; address: unknown }>((resolve) => {
      lookup(
        'celestrak.org',
        { all } as never,
        ((err: Error | null, address: unknown) => resolve({ err, address })) as never,
      );
    });

  it('liefert öffentliche Adressen an die Verbindung', async () => {
    const r = await run(
      guardedLookup(async () => ['104.168.149.178']),
      false,
    );
    expect(r.err).toBeNull();
    expect(r.address).toBe('104.168.149.178');
    const all = await run(
      guardedLookup(async () => ['104.168.149.178', '2606:4700::1111']),
      true,
    );
    expect(all.address).toEqual([
      { address: '104.168.149.178', family: 4 },
      { address: '2606:4700::1111', family: 6 },
    ]);
  });

  it('DNS-Rebinding: zweite Auflösung auf private Adresse wird bei der Verbindung abgelehnt', async () => {
    const answers = [['104.168.149.178'], ['169.254.169.254']];
    const lookup = guardedLookup(async () => answers.shift() ?? []);
    expect((await run(lookup, false)).err).toBeNull();
    const second = await run(lookup, false);
    expect(second.err).toBeInstanceOf(UnsafeUrlError);
  });

  it('guardedFetch verbindet nie zu privaten Adressen', async () => {
    const f = createGuardedFetch(async () => ['127.0.0.1']);
    await expect(f('https://celestrak.org/x')).rejects.toThrow(UnsafeUrlError);
    await expect(f('http://celestrak.org/x')).rejects.toThrow(/https/);
  });
});

describe('Konfiguration mit URL-Schutz', () => {
  it('Quelle nur auf erlaubten Hosts', () => {
    expect(() => loadConfig({ SOURCE_URL_TEMPLATE: 'https://169.254.169.254/{group}' })).toThrow();
    expect(() => loadConfig({ SOURCE_URL_TEMPLATE: 'https://evil.example/{group}' })).toThrow(
      /nicht erlaubt/,
    );
    expect(() =>
      loadConfig({ SOURCE_URL_TEMPLATE: 'https://{group}.celestrak.org/gp?GROUP={group}' }),
    ).toThrow(/Pfad oder Query/);
    expect(() =>
      loadConfig({ SOURCE_URL_TEMPLATE: 'https://celestrak.org.{group}/x?G={group}' }),
    ).toThrow();
    const c = loadConfig({
      SOURCE_URL_TEMPLATE: 'https://mirror.example/gp?GROUP={group}',
      SOURCE_ALLOWED_HOSTS: 'mirror.example',
    });
    expect(c.SOURCE_ALLOWED_HOSTS).toEqual(['mirror.example']);
  });

  it('Webhook nie auf interne Ziele', () => {
    expect(() => loadConfig({ ALERT_WEBHOOK_URL: 'https://10.0.0.1/hook' })).toThrow();
    expect(() =>
      loadConfig({ ALERT_WEBHOOK_URL: 'https://alertmanager.monitoring.svc/' }),
    ).toThrow();
    expect(
      loadConfig({ ALERT_WEBHOOK_URL: 'https://hooks.slack.com/services/x' }).ALERT_WEBHOOK_URL,
    ).toBe('https://hooks.slack.com/services/x');
    expect(() =>
      loadConfig({
        ALERT_WEBHOOK_URL: 'https://evil.example/x',
        ALERT_WEBHOOK_ALLOWED_HOSTS: 'hooks.slack.com',
      }),
    ).toThrow(/nicht erlaubt/);
  });
});

describe('fetchGroup prüft die DNS-Auflösung vor dem Abruf', () => {
  it('kein Request, wenn der Host intern auflöst', async () => {
    let fetched = false;
    await expect(
      fetchGroup('stations', {
        urlTemplate: 'https://celestrak.org/gp.php?GROUP={group}',
        userAgent: 'test-agent',
        timeoutMs: 1000,
        maxBytes: 1024,
        fetchImpl: (async () => {
          fetched = true;
          return new Response('[]');
        }) as unknown as typeof fetch,
        resolveHost: async () => ['127.0.0.1'],
      }),
    ).rejects.toThrow(UnsafeUrlError);
    expect(fetched).toBe(false);
  });
});

describe('Alarm-Webhook', () => {
  const alert = {
    severity: 'high' as const,
    title: 'Test <!channel>',
    detail: 'Gruppe <https://evil.example|klick>',
    runbook: 'RB-1',
  };

  it('neutralisiert Chat-Markup, folgt keinen Redirects und prüft das Ziel', async () => {
    let init: RequestInit | undefined;
    const { webhookAlertSink } = await import('../src/alert.js');
    const { CapturingLogger } = await import('./helpers.js');
    const logger = new CapturingLogger();
    await webhookAlertSink(
      'https://hooks.example.org/x',
      'p',
      logger,
      (async (_u: URL, i: RequestInit) => {
        init = i;
        return new Response('', { status: 200 });
      }) as unknown as typeof fetch,
      async () => ['1.1.1.1'],
    )(alert);
    expect(init?.redirect).toBe('error');
    const text = (JSON.parse(String(init?.body)) as { text: string }).text;
    expect(text).not.toMatch(/[<>]/);
    expect(text).toContain('&lt;!channel&gt;');
    // auch die Einzelfelder sind neutralisiert
    expect(String(init?.body)).not.toMatch(/<!channel>|<https:/);
  });

  it('kein Versand, wenn der Webhook-Host intern auflöst', async () => {
    let sent = false;
    const { webhookAlertSink } = await import('../src/alert.js');
    const { CapturingLogger } = await import('./helpers.js');
    const logger = new CapturingLogger();
    await webhookAlertSink(
      'https://hooks.example.org/secret',
      'p',
      logger,
      (async () => {
        sent = true;
        return new Response('');
      }) as unknown as typeof fetch,
      async () => ['169.254.169.254'],
    )(alert);
    expect(sent).toBe(false);
    expect(JSON.stringify(logger.entries)).toContain('unsafe_target');
    expect(JSON.stringify(logger.entries)).not.toContain('secret');
  });
});
