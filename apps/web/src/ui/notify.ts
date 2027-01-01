/**
 * Lokale Erinnerungen an Überflüge (5 Minuten vor Beginn). Läuft vollständig im Browser: keine
 * Push-Registrierung, kein Server, keine Daten verlassen das Gerät (SECURITY.md).
 */
export type NotifyResult = 'scheduled' | 'denied' | 'unsupported-ios' | 'unsupported';

export class PassNotifier {
  private readonly timers = new Map<number, number>();

  constructor(private readonly title: () => string) {}

  isScheduled(aosMs: number): boolean {
    return this.timers.has(aosMs);
  }

  async schedule(aosMs: number, body: string, leadMs = 5 * 60_000): Promise<NotifyResult> {
    const isIos =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia('(display-mode: standalone)').matches;
    if (!('Notification' in window))
      return isIos && !standalone ? 'unsupported-ios' : 'unsupported';
    const perm =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
    if (perm !== 'granted') return 'denied';
    const delay = aosMs - leadMs - Date.now();
    const fire = async () => {
      this.timers.delete(aosMs);
      const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
      if (reg) await reg.showNotification(this.title(), { body, tag: `pass-${aosMs}` });
      else new Notification(this.title(), { body });
    };
    const old = this.timers.get(aosMs);
    if (old !== undefined) window.clearTimeout(old); // kein doppelter Timer bei erneutem Klick
    if (delay <= 0) void fire();
    else
      this.timers.set(
        aosMs,
        window.setTimeout(() => void fire(), delay),
      );
    return 'scheduled';
  }

  clearAll(): void {
    for (const id of this.timers.values()) window.clearTimeout(id);
    this.timers.clear();
  }
}
