/** Minimaler Prometheus-Export ohne Abhängigkeiten. Nur aggregierte Zähler, keine Nutzerdaten. */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

export class Metrics {
  private readonly requests = new Map<string, number>();
  private readonly durations = new Map<string, { buckets: number[]; sum: number; count: number }>();
  private readonly counters = new Map<string, number>();

  observeRequest(route: string, method: string, status: number, seconds: number): void {
    const key = `route="${route}",method="${method}",status="${status}"`;
    this.requests.set(key, (this.requests.get(key) ?? 0) + 1);
    const dkey = `route="${route}"`;
    let d = this.durations.get(dkey);
    if (!d) {
      d = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
      this.durations.set(dkey, d);
    }
    for (let i = 0; i < BUCKETS.length; i++)
      if (seconds <= (BUCKETS[i] ?? 0)) d.buckets[i] = (d.buckets[i] ?? 0) + 1;
    d.sum += seconds;
    d.count += 1;
  }

  inc(name: string, labels = ''): void {
    const key = labels ? `${name}{${labels}}` : name;
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }

  render(gauges: Record<string, { help: string; value: number | null }>): string {
    const lines: string[] = [];
    lines.push('# HELP otc_http_requests_total HTTP-Anfragen nach Route und Status');
    lines.push('# TYPE otc_http_requests_total counter');
    for (const [k, v] of this.requests) lines.push(`otc_http_requests_total{${k}} ${v}`);
    lines.push('# HELP otc_http_request_duration_seconds Antwortzeit');
    lines.push('# TYPE otc_http_request_duration_seconds histogram');
    for (const [k, d] of this.durations) {
      BUCKETS.forEach((b, i) =>
        lines.push(`otc_http_request_duration_seconds_bucket{${k},le="${b}"} ${d.buckets[i] ?? 0}`),
      );
      lines.push(`otc_http_request_duration_seconds_bucket{${k},le="+Inf"} ${d.count}`);
      lines.push(`otc_http_request_duration_seconds_sum{${k}} ${d.sum}`);
      lines.push(`otc_http_request_duration_seconds_count{${k}} ${d.count}`);
    }
    const names = new Set([...this.counters.keys()].map((k) => k.split('{')[0] ?? k));
    for (const n of names) {
      lines.push(`# TYPE ${n} counter`);
      for (const [k, v] of this.counters) if ((k.split('{')[0] ?? k) === n) lines.push(`${k} ${v}`);
    }
    for (const [name, g] of Object.entries(gauges)) {
      lines.push(`# HELP ${name} ${g.help}`);
      lines.push(`# TYPE ${name} gauge`);
      lines.push(`${name} ${g.value === null ? 'NaN' : g.value}`);
    }
    return `${lines.join('\n')}\n`;
  }
}
