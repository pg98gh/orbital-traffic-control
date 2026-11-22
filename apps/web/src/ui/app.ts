import { CATEGORIES, type Category, type Manifest, type SnapshotObject } from '@otc/schema';
import { compassPoint, type CompassPoint, type OrbitState, type Pass } from '@otc/orbit-core';
import {
  Catalog,
  CATEGORY_STYLE,
  ORBIT_CLASSES,
  defaultFilter,
  visibilityMask,
  type CatalogEntry,
  type FilterState,
} from '../lib/catalog.js';
import {
  Formatter,
  LANGS,
  detectLang,
  type Lang,
  type MessageKey,
  type Units,
} from '../lib/i18n.js';
import {
  isStale,
  loadData,
  loadManifest,
  loadSnapshotByHash,
  LoadError,
  type LoaderDeps,
  type LoadResult,
} from '../lib/loader.js';
import { PrefsStore, type Prefs, type SavedLocation } from '../lib/prefs.js';
import {
  FpsGovernor,
  initialTier,
  tierSettings,
  type QualitySetting,
  type QualityTier,
} from '../lib/quality.js';
import { RATES, SimClock, MAX_OFFSET_MS, type Rate } from '../lib/simclock.js';
import { buildUrlState, parseUrlState } from '../lib/url-state.js';
import { create2D, create3D, probeWebGL } from '../render/load3d.js';
import type { Renderer } from '../render/types.js';
import { PassesClient, PropagationClient } from '../workers/client.js';
import { button, h, setText, show, svg } from './dom.js';
import { polarPlot } from './polar.js';
import { browserLoaderDeps } from './platform.js';

declare const __APP_VERSION__: string;

const ISS_NORAD = 25544;
const PASS_HOURS = 48;
const MANIFEST_RECHECK_MS = 30 * 60_000;

interface City {
  de: string;
  en: string;
  lat: number;
  lon: number;
}

type PanelId = 'detail' | 'passes' | 'filters' | 'settings';

export class App {
  private fmt: Formatter;
  private readonly prefsStore: PrefsStore;
  private prefs: Prefs;
  private readonly clock = new SimClock(Date.now());
  private filter: FilterState = defaultFilter();
  private catalog: Catalog | null = null;
  private objects: SnapshotObject[] = [];
  private data: LoadResult | null = null;
  private renderer: Renderer | null = null;
  private propagation: PropagationClient | null = null;
  private readonly passesClient = new PassesClient();
  private positions: Float64Array | null = null;
  private invalid: Uint8Array = new Uint8Array();
  private mask: Uint8Array = new Uint8Array();
  private selected: number | null = null;
  private selectedState: OrbitState | null = null;
  private observer: SavedLocation | null = null;
  private passes: Pass[] | null = null;
  private passTarget: number | null = null;
  private passError = false;
  private notifyTimers = new Map<number, number>();
  private tier: QualityTier = 'high';
  private readonly governor = new FpsGovernor();
  private tickTimer: number | null = null;
  private secondTimer: number | null = null;
  private listLimit = 100;
  private listQuery = '';
  private view: 'globe' | 'list' = 'globe';
  private readonly openPanels = new Set<PanelId>();
  private cities: City[] | null = null;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly loaderDeps: LoaderDeps = browserLoaderDeps();
  private readonly initialUrl = parseUrlState(window.location.search);
  private dismissed = new Set<string>();
  private readonly errors: string[] = [];

  // DOM-Referenzen
  private readonly root: HTMLElement;
  private stage!: HTMLElement;
  private banners!: HTMLElement;
  private statusbar!: HTMLElement;
  private panels = new Map<PanelId, HTMLElement>();
  private listView!: HTMLElement;
  private aboutDialog!: HTMLDialogElement;
  private searchInput!: HTMLInputElement;
  private searchResults!: HTMLUListElement;
  private loading!: HTMLElement;
  private liveRegion!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.prefsStore = new PrefsStore(
      (() => {
        try {
          return window.localStorage;
        } catch {
          return null; // privater Modus / blockierter Speicher
        }
      })(),
    );
    this.prefs = this.prefsStore.load();
    this.observer = this.prefs.location ?? null;
    this.fmt = new Formatter(
      this.prefs.lang ?? detectLang(navigator.languages ?? [navigator.language]),
      this.prefs.units ?? 'metric',
    );
    window.addEventListener('error', (e) => this.reportError(e.message));
    window.addEventListener('unhandledrejection', (e) =>
      this.reportError(String((e.reason as Error)?.message ?? e.reason)),
    );
  }

  private t(key: MessageKey, params?: Record<string, string | number>): string {
    return this.fmt.t(key, params);
  }

  /** Fehler nie verschlucken: sichtbarer Hinweis für den Nutzer */
  private reportError(message: string): void {
    if (this.errors.length > 5) return;
    this.errors.push(message);
    this.renderBanners();
  }

  async start(): Promise<void> {
    document.documentElement.lang = this.fmt.lang;
    this.buildShell();
    await this.load();
    window.setInterval(() => void this.recheckManifest(), MANIFEST_RECHECK_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stopTicker();
      else {
        this.startTicker();
        void this.recheckManifest();
      }
    });
  }

  // ---------- Daten ----------

  private async load(): Promise<void> {
    show(this.loading, true);
    setText(this.loading.querySelector('.loading-text'), this.t('status.loading'));
    try {
      this.data = await loadData(this.loaderDeps);
    } catch (err) {
      show(this.loading, false);
      this.showFatal(err instanceof LoadError ? err.attempts : [String(err)]);
      return;
    }
    await this.applySnapshot(this.data);
    show(this.loading, false);
  }

  private async applySnapshot(data: LoadResult): Promise<void> {
    const prevNorad =
      this.selected !== null ? this.catalog?.entries[this.selected]?.norad : undefined;
    const camera = this.renderer?.getCamera() ?? this.initialUrl.camera;
    this.data = data;
    this.objects = data.snapshot.objects;
    this.catalog = new Catalog(this.objects);
    this.propagation?.terminate();
    this.propagation = new PropagationClient();
    this.propagation.onError = (m) => this.reportError(m);
    const ready = await this.propagation.init(this.objects);
    this.invalid = ready.invalid;
    this.propagation.onPositions = (timeMs, buf) => this.onPositions(timeMs, buf);
    await this.createRenderer(camera);
    this.updateMask();
    this.renderBanners();
    this.renderStatus();
    this.renderList();
    this.startTicker();
    const norad = prevNorad ?? this.initialUrl.norad;
    if (norad !== undefined) {
      const e = this.catalog.byId(norad);
      if (e) void this.select(e.index, prevNorad === undefined);
    }
    if (this.openPanels.has('passes')) void this.computePasses();
  }

  private async recheckManifest(): Promise<void> {
    if (!this.data || document.hidden) return;
    let manifest: Manifest;
    try {
      manifest = await loadManifest(this.loaderDeps);
    } catch {
      return; // offline: bestehende Daten bleiben, Banner zeigt Alter
    }
    if (manifest.current.hash === this.data.hash) return;
    try {
      const snapshot = await loadSnapshotByHash(this.loaderDeps, manifest.current.hash);
      await this.loaderDeps.lastSnapshot.write(snapshot).catch(() => undefined);
      await this.applySnapshot({
        snapshot,
        source: 'current',
        manifest,
        hash: manifest.current.hash,
      });
    } catch (err) {
      this.reportError((err as Error).message);
    }
  }

  // ---------- Rendering ----------

  private qualitySetting(): QualitySetting {
    return this.prefs.quality ?? 'auto';
  }

  private async createRenderer(camera?: {
    lonDeg: number;
    latDeg: number;
    heightKm: number;
  }): Promise<void> {
    this.renderer?.destroy();
    this.renderer = null;
    const probe = probeWebGL();
    const webgl = probe.available;
    const setting = this.qualitySetting();
    const nav = navigator as Navigator & { deviceMemory?: number };
    this.tier =
      setting === 'auto'
        ? initialTier({
            webgl,
            deviceMemoryGb: nav.deviceMemory,
            coarsePointer: window.matchMedia('(pointer: coarse)').matches,
            devicePixelRatio: window.devicePixelRatio,
            hardwareConcurrency: navigator.hardwareConcurrency,
            softwareRenderer: probe.software,
          })
        : setting;
    if (!webgl) {
      this.tier = '2d';
      this.pushBanner('webgl', this.t('banner.webglFallback'));
    }
    const catalog = this.catalog;
    if (!catalog) return;
    const init = {
      container: this.stage,
      categories: CATEGORIES,
      categoryIndex: catalog.categoryIndex,
      names: catalog.entries.map((e) => e.name),
      colors: CATEGORIES.map((c) => CATEGORY_STYLE[c].color),
      settings: tierSettings(this.tier, window.devicePixelRatio, this.prefs.showDebrisLow ?? false),
      reducedMotion: this.reducedMotion,
      camera,
      onPick: (i: number | null) => void this.select(i, false),
      onContextLost: () => this.onContextLost(),
    };
    try {
      this.renderer = this.tier === '2d' ? await create2D(init) : await create3D(init);
    } catch (err) {
      console.error(err);
      this.tier = '2d';
      this.pushBanner('webgl', this.t('banner.webglFallback'));
      this.renderer = await create2D(init);
    }
    this.stage.dataset.renderer = this.renderer.kind;
    this.renderer.onFrame((t, durationMs) => this.onFrame(t, durationMs));
    if (this.positions) this.renderer.updatePositions(this.positions);
    if (this.observer) this.renderer.setObserver(this.observer.latDeg, this.observer.lonDeg);
  }

  private onContextLost(): void {
    this.pushBanner('webgl-lost', this.t('banner.webglLost'));
    window.setTimeout(() => {
      // Cesium stellt verlorene Kontexte nicht selbst wieder her → 2D-Fallback
      this.prefs.quality = '2d';
      void this.createRenderer().then(() => this.updateMask());
    }, 2000);
  }

  private onFrame(t: number, durationMs: number): void {
    if (this.qualitySetting() !== 'auto' || this.tier === '2d') return;
    this.governor.frame(durationMs);
    const next = this.governor.suggest(this.tier, t);
    if (next !== this.tier) {
      this.tier = next;
      this.renderer?.applySettings(
        tierSettings(next, window.devicePixelRatio, this.prefs.showDebrisLow ?? false),
      );
      this.updateMask();
      this.restartTicker();
    }
  }

  private updateMask(): void {
    if (!this.catalog) return;
    const showDebris = tierSettings(this.tier, 1, this.prefs.showDebrisLow ?? false).showDebris;
    this.mask = visibilityMask(this.catalog, this.filter, showDebris);
    this.renderer?.setVisibility(this.mask);
    this.renderStatus();
  }

  private startTicker(): void {
    if (this.tickTimer !== null || document.hidden || !this.propagation) return;
    const hz = tierSettings(this.tier, 1, false).updateHz;
    this.tick();
    this.tickTimer = window.setInterval(() => this.tick(), 1000 / hz);
    if (this.secondTimer === null)
      this.secondTimer = window.setInterval(() => this.everySecond(), 1000);
  }

  private stopTicker(): void {
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  private restartTicker(): void {
    this.stopTicker();
    this.startTicker();
  }

  private tick(): void {
    const now = this.clock.now(Date.now());
    this.propagation?.tick(now);
    if (this.selected !== null) {
      const idx = this.selected;
      void this.propagation?.state(idx, now).then((s) => {
        if (this.selected === idx) {
          this.selectedState = s;
          this.renderDetail();
        }
      });
    }
  }

  private onPositions(_timeMs: number, buf: Float64Array): void {
    const prev = this.positions;
    this.positions = buf;
    this.renderer?.updatePositions(buf);
    if (prev) this.propagation?.release(prev);
  }

  private everySecond(): void {
    this.renderTimeDisplay();
    this.renderPassCountdowns();
  }

  // ---------- Auswahl ----------

  private async select(index: number | null, flyTo: boolean): Promise<void> {
    this.selected = index;
    this.selectedState = null;
    if (index === null || !this.catalog) {
      this.renderer?.setSelected(null, null, false);
      this.closePanel('detail');
      this.updateUrl();
      return;
    }
    const entry = this.catalog.entries[index];
    if (!entry) return;
    const now = this.clock.now(Date.now());
    const track =
      this.invalid[index] === 1
        ? null
        : await this.propagation?.track(index, now, Math.min(entry.params.periodMinutes, 1440));
    if (this.selected !== index) return;
    this.renderer?.setSelected(index, track ?? null, flyTo);
    this.openPanel('detail', false);
    this.renderDetail();
    this.tick();
    this.updateUrl();
    if (this.openPanels.has('passes')) void this.computePasses();
  }

  private updateUrl(): void {
    const norad = this.selected !== null ? this.catalog?.entries[this.selected]?.norad : undefined;
    const cam = this.renderer?.getCamera() ?? undefined;
    const qs = buildUrlState({
      ...(norad !== undefined ? { norad } : {}),
      ...(cam ? { camera: cam } : {}),
    });
    window.history.replaceState(null, '', `${window.location.pathname}${qs}`);
  }

  // ---------- Shell ----------

  private buildShell(): void {
    this.root.replaceChildren();
    this.liveRegion = h('div', { class: 'sr-only', 'aria-live': 'polite', role: 'status' });
    this.stage = h('div', { id: 'stage', class: 'stage', 'aria-hidden': 'true' });
    this.banners = h('div', { class: 'banners', role: 'region', 'aria-label': 'Hinweise' });
    this.loading = h(
      'div',
      { class: 'loading', role: 'status' },
      h('div', { class: 'spinner', 'aria-hidden': 'true' }),
      h('p', { class: 'loading-text' }),
    );
    this.listView = h('section', {
      id: 'list-view',
      class: 'list-view',
      tabindex: -1,
      hidden: true,
    });
    this.statusbar = h('footer', { class: 'statusbar' });
    this.aboutDialog = h('dialog', { class: 'about', 'aria-labelledby': 'about-title' });
    const panelHost = h('div', { class: 'panels' });
    for (const id of ['detail', 'passes', 'filters', 'settings'] as PanelId[]) {
      const p = h('section', {
        id: `panel-${id}`,
        class: `panel panel-${id}`,
        hidden: true,
        'aria-labelledby': `panel-${id}-title`,
        tabindex: -1,
      });
      p.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') this.closePanel(id);
      });
      this.panels.set(id, p);
      panelHost.appendChild(p);
    }
    this.root.append(
      h('a', { class: 'skip-link', href: '#list-view' }, this.t('app.skip')),
      this.buildTopbar(),
      h('main', { class: 'main' }, this.stage, this.banners, panelHost, this.listView),
      this.statusbar,
      this.loading,
      this.aboutDialog,
      this.liveRegion,
    );
    this.root.querySelector('.skip-link')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.setView('list');
    });
    this.renderStatus();
    this.renderAbout();
  }

  private buildTopbar(): HTMLElement {
    this.searchInput = h('input', {
      id: 'search-input',
      type: 'search',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: this.t('search.placeholder'),
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': 'false',
      'aria-controls': 'search-results',
    });
    this.searchResults = h('ul', {
      id: 'search-results',
      class: 'search-results',
      role: 'listbox',
      hidden: true,
    });
    let debounce: number | undefined;
    let active = -1;
    const results: CatalogEntry[] = [];
    const renderResults = () => {
      this.searchResults.replaceChildren(
        ...results.map((e, i) => {
          const li = h(
            'li',
            {
              id: `sr-${i}`,
              role: 'option',
              'aria-selected': i === active ? 'true' : 'false',
              class: 'search-result',
            },
            h('span', { class: `swatch cat-${e.category}`, 'aria-hidden': 'true' }),
            h('span', { class: 'sr-name' }, e.name),
            h('span', { class: 'sr-id' }, `#${e.norad}`),
          );
          li.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            choose(i);
          });
          return li;
        }),
      );
      const open = results.length > 0 && this.searchInput.value.trim() !== '';
      show(this.searchResults, open);
      this.searchInput.setAttribute('aria-expanded', String(open));
      if (active >= 0) this.searchInput.setAttribute('aria-activedescendant', `sr-${active}`);
      else this.searchInput.removeAttribute('aria-activedescendant');
      setText(
        this.liveRegion,
        this.searchInput.value.trim()
          ? results.length
            ? this.t('search.results', { count: results.length })
            : this.t('search.noResults')
          : '',
      );
    };
    const choose = (i: number) => {
      const e = results[i];
      if (!e) return;
      this.searchInput.value = e.name;
      results.length = 0;
      active = -1;
      renderResults();
      this.setView('globe');
      void this.select(e.index, true);
    };
    this.searchInput.addEventListener('input', () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        results.length = 0;
        results.push(...(this.catalog?.search(this.searchInput.value, 12) ?? []));
        active = -1;
        renderResults();
      }, 150);
    });
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        active = Math.min(results.length - 1, active + 1);
        renderResults();
        e.preventDefault();
      } else if (e.key === 'ArrowUp') {
        active = Math.max(0, active - 1);
        renderResults();
        e.preventDefault();
      } else if (e.key === 'Enter') {
        choose(active >= 0 ? active : 0);
        e.preventDefault();
      } else if (e.key === 'Escape') {
        results.length = 0;
        renderResults();
      }
    });
    this.searchInput.addEventListener('blur', () =>
      window.setTimeout(() => show(this.searchResults, false), 150),
    );

    const toggle = (id: PanelId, key: MessageKey, icon: string) => {
      const b = button(
        '',
        {
          class: 'icon-btn',
          'aria-controls': `panel-${id}`,
          'aria-expanded': 'false',
          title: this.t(key),
          'aria-label': this.t(key),
          'data-panel': id,
        },
        () => (this.openPanels.has(id) ? this.closePanel(id) : this.openPanel(id, true)),
      );
      b.appendChild(iconSvg(icon));
      return b;
    };
    const viewBtn = button(
      '',
      {
        class: 'icon-btn view-toggle',
        'aria-pressed': 'false',
        title: this.t('view.list'),
        'aria-label': this.t('view.list'),
      },
      () => this.setView(this.view === 'globe' ? 'list' : 'globe'),
    );
    viewBtn.appendChild(iconSvg('list'));
    const about = button(
      '',
      { class: 'icon-btn', title: this.t('about.title'), 'aria-label': this.t('about.title') },
      () => this.aboutDialog.showModal(),
    );
    about.appendChild(iconSvg('info'));

    return h(
      'header',
      { class: 'topbar' },
      h(
        'h1',
        { class: 'brand' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }),
        h('span', { class: 'brand-text' }, this.t('app.title')),
      ),
      h(
        'div',
        { class: 'search', role: 'search' },
        h('label', { for: 'search-input', class: 'sr-only' }, this.t('search.label')),
        this.searchInput,
        this.searchResults,
      ),
      h(
        'nav',
        { class: 'actions', 'aria-label': this.t('menu.open') },
        toggle('passes', 'passes.title', 'passes'),
        toggle('filters', 'filter.title', 'filter'),
        viewBtn,
        toggle('settings', 'settings.title', 'settings'),
        about,
      ),
    );
  }

  private setView(view: 'globe' | 'list'): void {
    this.view = view;
    show(this.listView, view === 'list');
    this.stage.classList.toggle('dimmed', view === 'list');
    const b = this.root.querySelector<HTMLButtonElement>('.view-toggle');
    if (b) {
      b.setAttribute('aria-pressed', String(view === 'list'));
      const label = view === 'list' ? this.t('view.globe') : this.t('view.list');
      b.title = label;
      b.setAttribute('aria-label', label);
      b.replaceChildren(iconSvg(view === 'list' ? 'globe' : 'list'));
    }
    if (view === 'list') {
      this.renderList();
      this.listView.focus();
    }
  }

  private openPanel(id: PanelId, focus: boolean): void {
    // Auf schmalen Bildschirmen nur ein Panel gleichzeitig (Bottom-Sheet)
    if (window.matchMedia('(max-width: 720px)').matches) {
      for (const other of [...this.openPanels]) if (other !== id) this.closePanel(other);
    }
    this.openPanels.add(id);
    const p = this.panels.get(id);
    if (!p) return;
    show(p, true);
    this.root.querySelector(`[data-panel="${id}"]`)?.setAttribute('aria-expanded', 'true');
    this.renderPanel(id);
    if (focus) p.focus();
    if (id === 'passes') void this.computePasses();
  }

  private closePanel(id: PanelId): void {
    this.openPanels.delete(id);
    const p = this.panels.get(id);
    if (p) show(p, false);
    const trigger = this.root.querySelector<HTMLElement>(`[data-panel="${id}"]`);
    trigger?.setAttribute('aria-expanded', 'false');
    if (id === 'detail' && this.selected !== null) {
      this.selected = null;
      this.renderer?.setSelected(null, null, false);
      this.updateUrl();
    }
    if (p?.contains(document.activeElement)) trigger?.focus();
  }

  private panelHeader(id: PanelId, title: string): HTMLElement {
    return h(
      'div',
      { class: 'panel-header' },
      h('h2', { id: `panel-${id}-title` }, title),
      (() => {
        const b = button(
          '',
          {
            class: 'icon-btn close',
            'aria-label': this.t(id === 'detail' ? 'detail.close' : 'about.close'),
            title: this.t('about.close'),
          },
          () => this.closePanel(id),
        );
        b.appendChild(iconSvg('close'));
        return b;
      })(),
    );
  }

  private renderPanel(id: PanelId): void {
    if (id === 'detail') this.renderDetail();
    if (id === 'filters') this.renderFilters();
    if (id === 'settings') this.renderSettings();
    if (id === 'passes') this.renderPasses();
  }

  /** Nach Sprach-/Einheitenwechsel alles neu aufbauen (Renderer bleibt erhalten). */
  private rerenderChrome(): void {
    document.documentElement.lang = this.fmt.lang;
    const stage = this.stage;
    const openPanels = [...this.openPanels];
    this.buildShell();
    this.stage.replaceWith(stage);
    this.stage = stage;
    for (const id of openPanels) this.openPanel(id, false);
    if (this.view === 'list') this.setView('list');
    this.renderBanners();
    this.renderList();
  }

  // ---------- Banner & Status ----------

  private extraBanners = new Map<string, string>();

  private pushBanner(id: string, text: string): void {
    this.extraBanners.set(id, text);
    this.renderBanners();
  }

  private renderBanners(): void {
    if (!this.banners) return;
    const items: {
      id: string;
      text: string;
      level: 'info' | 'warn' | 'error';
      action?: HTMLElement;
    }[] = [];
    const d = this.data;
    if (d && d.source !== 'current') {
      items.push({
        id: `src-${d.source}`,
        level: 'warn',
        text: this.t(
          d.source === 'previous'
            ? 'banner.previous'
            : d.source === 'cache'
              ? 'banner.cache'
              : 'banner.fallback',
        ),
      });
    }
    if (d && isStale(d.snapshot, Date.now()))
      items.push({ id: 'stale', level: 'error', text: this.t('banner.stale') });
    for (const [id, text] of this.extraBanners)
      items.push({
        id,
        level: id === 'update' ? 'info' : 'warn',
        text,
        ...(id === 'update'
          ? {
              action: button(this.t('banner.reload'), { class: 'btn' }, () =>
                this.onReloadRequested?.(),
              ),
            }
          : {}),
      });
    this.errors.forEach((m, i) =>
      items.push({ id: `err-${i}`, level: 'error', text: this.t('error.generic', { message: m }) }),
    );
    this.banners.replaceChildren(
      ...items
        .filter((b) => !this.dismissed.has(b.id))
        .map((b) =>
          h(
            'div',
            {
              class: `banner banner-${b.level}`,
              role: b.level === 'error' ? 'alert' : 'status',
              'data-banner': b.id,
            },
            h('p', {}, b.text),
            b.action ?? null,
            (() => {
              const x = button(
                '',
                {
                  class: 'icon-btn',
                  'aria-label': this.t('banner.dismiss'),
                  title: this.t('banner.dismiss'),
                },
                () => {
                  this.dismissed.add(b.id);
                  this.renderBanners();
                },
              );
              x.appendChild(iconSvg('close'));
              return x;
            })(),
          ),
        ),
    );
  }

  onReloadRequested: (() => void) | null = null;

  showUpdateAvailable(): void {
    this.pushBanner('update', this.t('banner.update'));
  }

  private renderStatus(): void {
    if (!this.statusbar) return;
    const legend = h(
      'ul',
      { class: 'legend', 'aria-label': this.t('filter.categories') },
      ...CATEGORIES.map((c) =>
        h(
          'li',
          {},
          h('span', { class: `swatch cat-${c}`, 'aria-hidden': 'true' }),
          this.t(`category.${c}` as MessageKey),
        ),
      ),
    );
    const visible = this.mask.reduce((a, v) => a + v, 0);
    const d = this.data;
    this.statusbar.replaceChildren(
      this.buildTimeControls(),
      h(
        'div',
        { class: 'status-info' },
        h(
          'span',
          { class: 'object-count', 'data-testid': 'object-count' },
          d ? this.t('status.objects', { count: this.fmt.number(visible) }) : '',
        ),
        d
          ? h(
              'span',
              {
                class: 'data-age',
                'data-testid': 'data-age',
                title: this.fmt.dateTime(Date.parse(d.snapshot.createdAt)),
              },
              this.t('status.dataAge', {
                age: this.fmt.relative(Date.parse(d.snapshot.createdAt), Date.now()),
              }),
            )
          : null,
      ),
      legend,
    );
    this.renderTimeDisplay();
  }

  // ---------- Zeitsteuerung ----------

  private buildTimeControls(): HTMLElement {
    const now = () => Date.now();
    const playPause = button(
      '',
      {
        class: 'icon-btn play-pause',
        'aria-label': this.t(this.clock.paused ? 'time.play' : 'time.pause'),
        title: this.t(this.clock.paused ? 'time.play' : 'time.pause'),
      },
      () => {
        if (this.clock.paused) this.clock.play(now());
        else this.clock.pause(now());
        this.renderStatus();
        this.tick();
      },
    );
    playPause.appendChild(iconSvg(this.clock.paused ? 'play' : 'pause'));
    const rates = h(
      'div',
      { class: 'rates', role: 'radiogroup', 'aria-label': this.t('time.title') },
      ...RATES.map((r) => {
        const b = button(
          `${r}×`,
          {
            class: 'rate',
            role: 'radio',
            'aria-checked': String(this.clock.rate === r),
            'aria-label': this.t('time.rate', { rate: r }),
          },
          () => {
            this.clock.setRate(r as Rate, now());
            this.renderStatus();
          },
        );
        return b;
      }),
    );
    const slider = h('input', {
      type: 'range',
      class: 'time-slider',
      min: -MAX_OFFSET_MS / 60_000,
      max: MAX_OFFSET_MS / 60_000,
      step: 1,
      value: Math.round(this.clock.offset(now()) / 60_000),
      'aria-label': this.t('time.slider'),
    });
    slider.addEventListener('input', () => {
      this.clock.setOffset(Number(slider.value) * 60_000, now());
      this.renderTimeDisplay();
      this.tick();
    });
    const nowBtn = button(this.t('time.now'), { class: 'btn now-btn' }, () => {
      this.clock.reset(now());
      this.renderStatus();
      this.tick();
    });
    return h(
      'div',
      { class: 'time-controls', role: 'group', 'aria-label': this.t('time.title') },
      playPause,
      rates,
      slider,
      nowBtn,
      h('output', { class: 'sim-time', 'aria-label': this.t('status.simTime') }),
    );
  }

  private renderTimeDisplay(): void {
    const out = this.statusbar?.querySelector('.sim-time');
    const realNow = Date.now();
    const sim = this.clock.now(realNow);
    const offset = sim - realNow;
    setText(
      out,
      Math.abs(offset) < 30_000
        ? this.fmt.dateTime(sim)
        : `${this.fmt.dateTime(sim)} (${this.t('time.offset', { offset: this.fmt.signedDuration(offset) })})`,
    );
    const slider = this.statusbar?.querySelector<HTMLInputElement>('.time-slider');
    if (slider && document.activeElement !== slider)
      slider.value = String(Math.round(offset / 60_000));
    const age = this.statusbar?.querySelector('.data-age');
    if (age && this.data)
      setText(
        age,
        this.t('status.dataAge', {
          age: this.fmt.relative(Date.parse(this.data.snapshot.createdAt), realNow),
        }),
      );
  }

  // ---------- Detailpanel ----------

  private renderDetail(): void {
    const p = this.panels.get('detail');
    if (!p || p.hidden || this.selected === null || !this.catalog) return;
    const e = this.catalog.entries[this.selected];
    if (!e) return;
    const s = this.selectedState;
    const f = this.fmt;
    const rows: [MessageKey, string][] = [
      ['detail.norad', String(e.norad)],
      ['detail.cospar', e.cospar || '–'],
      ['detail.category', this.t(`category.${e.category}` as MessageKey)],
      ['detail.altitude', s ? f.distance(s.geodetic.heightKm) : '–'],
      ['detail.speed', s ? f.speed(s.speedKmS) : '–'],
      [
        'detail.position',
        s ? `${f.degrees(s.geodetic.latDeg, 2)}, ${f.degrees(s.geodetic.lonDeg, 2)}` : '–',
      ],
      ['detail.period', this.t('unit.min', { value: f.number(e.params.periodMinutes, 1) })],
      ['detail.apogee', f.distance(e.params.apogeeKm)],
      ['detail.perigee', f.distance(e.params.perigeeKm)],
      ['detail.inclination', f.degrees(e.params.inclinationDeg, 2)],
      ['detail.eccentricity', f.number(e.params.eccentricity, 5)],
      ['detail.orbitClass', this.t(`orbit.${e.params.orbitClass}` as MessageKey)],
      ['detail.epoch', `${f.relative(e.epochMs, Date.now())} (${f.dateTime(e.epochMs)})`],
    ];
    const existing = p.querySelector('dl');
    if (existing && p.dataset.index === String(this.selected)) {
      // nur Werte aktualisieren (Fokus bleibt erhalten)
      existing.querySelectorAll('dd').forEach((dd, i) => setText(dd, rows[i]?.[1] ?? ''));
      return;
    }
    p.dataset.index = String(this.selected);
    const share = button(this.t('detail.share'), { class: 'btn' }, () => {
      this.updateUrl();
      void navigator.clipboard?.writeText(window.location.href).then(
        () => setText(share, this.t('detail.shared')),
        () => setText(share, window.location.href),
      );
    });
    const passesBtn = button(this.t('detail.passes'), { class: 'btn' }, () =>
      this.openPanel('passes', true),
    );
    p.replaceChildren(
      ...nodes(
        this.panelHeader('detail', e.name),
        this.invalid[e.index] === 1
          ? h('p', { class: 'notice', role: 'alert' }, this.t('detail.invalid'))
          : null,
        h(
          'dl',
          { class: 'detail-list' },
          ...rows.flatMap(([k, v]) => [h('dt', {}, this.t(k)), h('dd', {}, v)]),
        ),
        h('div', { class: 'panel-actions' }, share, passesBtn),
      ),
    );
  }

  // ---------- Filter ----------

  private renderFilters(): void {
    const p = this.panels.get('filters');
    if (!p) return;
    const cb = (
      checked: boolean,
      label: string,
      onChange: (v: boolean) => void,
      extra?: HTMLElement,
    ) => {
      const input = h('input', { type: 'checkbox', checked });
      input.addEventListener('change', () => onChange(input.checked));
      return h('label', { class: 'check' }, input, extra ?? null, label);
    };
    p.replaceChildren(
      this.panelHeader('filters', this.t('filter.title')),
      h(
        'fieldset',
        {},
        h('legend', {}, this.t('filter.categories')),
        ...CATEGORIES.map((c) =>
          cb(
            this.filter.categories.has(c),
            this.t(`category.${c}` as MessageKey),
            (v) => {
              if (v) this.filter.categories.add(c);
              else this.filter.categories.delete(c);
              this.updateMask();
              this.renderList();
            },
            h('span', { class: `swatch cat-${c}`, 'aria-hidden': 'true' }),
          ),
        ),
      ),
      h(
        'fieldset',
        {},
        h('legend', {}, this.t('filter.orbits')),
        ...ORBIT_CLASSES.map((o) =>
          cb(this.filter.orbits.has(o), this.t(`orbit.${o}` as MessageKey), (v) => {
            if (v) this.filter.orbits.add(o);
            else this.filter.orbits.delete(o);
            this.updateMask();
            this.renderList();
          }),
        ),
      ),
    );
  }

  // ---------- Einstellungen ----------

  private renderSettings(): void {
    const p = this.panels.get('settings');
    if (!p) return;
    const select = <T extends string>(
      label: string,
      value: T,
      options: [T, string][],
      onChange: (v: T) => void,
    ) => {
      const id = `set-${Math.random().toString(36).slice(2, 8)}`;
      const s = h(
        'select',
        { id },
        ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)),
      );
      s.addEventListener('change', () => onChange(s.value as T));
      return h('div', { class: 'field' }, h('label', { for: id }, label), s);
    };
    const debris = h('input', { type: 'checkbox', checked: this.prefs.showDebrisLow ?? false });
    debris.addEventListener('change', () => {
      this.prefs = this.prefsStore.update({ showDebrisLow: debris.checked });
      this.updateMask();
    });
    p.replaceChildren(
      this.panelHeader('settings', this.t('settings.title')),
      select<Lang>(
        this.t('settings.language'),
        this.fmt.lang,
        LANGS.map((l) => [l, l === 'de' ? 'Deutsch' : 'English']),
        (lang) => {
          this.prefs = this.prefsStore.update({ lang });
          this.fmt = new Formatter(lang, this.fmt.units);
          this.rerenderChrome();
        },
      ),
      select<Units>(
        this.t('settings.units'),
        this.fmt.units,
        [
          ['metric', this.t('settings.metric')],
          ['imperial', this.t('settings.imperial')],
        ],
        (units) => {
          this.prefs = this.prefsStore.update({ units });
          this.fmt = new Formatter(this.fmt.lang, units);
          this.rerenderChrome();
        },
      ),
      select<QualitySetting>(
        this.t('settings.quality'),
        this.qualitySetting(),
        (['auto', 'high', 'medium', 'low', '2d'] as QualitySetting[]).map((q) => [
          q,
          this.t(`settings.quality.${q}` as MessageKey),
        ]),
        (quality) => {
          this.prefs = this.prefsStore.update({ quality });
          const camera = this.renderer?.getCamera() ?? undefined;
          void this.createRenderer(camera).then(() => {
            this.updateMask();
            if (this.selected !== null) void this.select(this.selected, false);
            this.restartTicker();
          });
        },
      ),
      h('label', { class: 'check' }, debris, this.t('settings.showDebris')),
    );
  }

  // ---------- Listenansicht (Screenreader-taugliche Alternative zur 3D-Szene) ----------

  private renderList(): void {
    if (!this.listView || this.listView.hidden || !this.catalog) return;
    const q = this.listQuery;
    const filtered = (q ? this.catalog.search(q, 5000) : this.catalog.entries).filter(
      (e) => this.mask[e.index] === 1 || this.mask.length === 0,
    );
    const rows = filtered.slice(0, this.listLimit);
    const search = h('input', {
      type: 'search',
      id: 'list-search',
      value: q,
      placeholder: this.t('search.placeholder'),
      autocomplete: 'off',
    });
    let deb: number | undefined;
    search.addEventListener('input', () => {
      window.clearTimeout(deb);
      deb = window.setTimeout(() => {
        this.listQuery = search.value;
        this.listLimit = 100;
        this.renderList();
        this.listView.querySelector<HTMLInputElement>('#list-search')?.focus();
      }, 200);
    });
    const table = h(
      'table',
      { class: 'object-table' },
      h(
        'caption',
        {},
        this.t('list.caption', {
          shown: this.fmt.number(rows.length),
          total: this.fmt.number(filtered.length),
        }),
      ),
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          ...(
            [
              'list.name',
              'detail.norad',
              'detail.category',
              'detail.orbitClass',
              'detail.perigee',
              'detail.apogee',
              'detail.period',
            ] as MessageKey[]
          ).map((k) => h('th', { scope: 'col' }, this.t(k))),
        ),
      ),
      h(
        'tbody',
        {},
        ...rows.map((e) => {
          const b = button(
            e.name,
            { class: 'link-btn', 'aria-label': this.t('list.select', { name: e.name }) },
            () => {
              this.setView('globe');
              void this.select(e.index, true);
            },
          );
          return h(
            'tr',
            {},
            h('th', { scope: 'row' }, b),
            h('td', {}, String(e.norad)),
            h('td', {}, this.t(`category.${e.category}` as MessageKey)),
            h('td', {}, e.params.orbitClass),
            h('td', {}, this.fmt.distance(e.params.perigeeKm)),
            h('td', {}, this.fmt.distance(e.params.apogeeKm)),
            h('td', {}, this.t('unit.min', { value: this.fmt.number(e.params.periodMinutes, 1) })),
          );
        }),
      ),
    );
    const more =
      filtered.length > rows.length
        ? button(this.t('list.more'), { class: 'btn' }, () => {
            this.listLimit += 200;
            this.renderList();
          })
        : null;
    this.listView.replaceChildren(
      ...nodes(
        h(
          'div',
          { class: 'list-header' },
          h('h2', {}, this.t('list.title')),
          h('label', { for: 'list-search', class: 'sr-only' }, this.t('search.label')),
          search,
        ),
        h('div', { class: 'table-wrap' }, table),
        more,
      ),
    );
  }

  // ---------- Überflüge ----------

  private passTargetIndex(): number | null {
    if (!this.catalog) return null;
    if (this.selected !== null) return this.selected;
    return this.catalog.byId(ISS_NORAD)?.index ?? null;
  }

  private async computePasses(): Promise<void> {
    const idx = this.passTargetIndex();
    if (!this.observer || idx === null) {
      this.passes = null;
      this.renderPasses();
      return;
    }
    const obj = this.objects[idx];
    if (!obj) return;
    this.passTarget = idx;
    this.passes = null;
    this.passError = false;
    this.renderPasses();
    const obs = {
      latDeg: this.observer.latDeg,
      lonDeg: this.observer.lonDeg,
      heightKm: this.observer.heightKm,
    };
    try {
      const passes = await this.passesClient.compute(obj, obs, Date.now(), PASS_HOURS, 10);
      if (this.passTarget !== idx) return;
      this.passes = passes;
      setText(this.liveRegion, this.t('passes.for', { name: obj.OBJECT_NAME }));
    } catch (err) {
      this.passError = true;
      this.reportError((err as Error).message);
    }
    this.renderPasses();
  }

  private dirName(az: number): string {
    return this.t(`dir.${compassPoint(az) satisfies CompassPoint}` as MessageKey);
  }

  private renderPasses(): void {
    const p = this.panels.get('passes');
    if (!p || p.hidden) return;
    const idx = this.passTargetIndex();
    const name = idx !== null ? (this.catalog?.entries[idx]?.name ?? '') : '';
    const locBtn = button(this.t('passes.useLocation'), { class: 'btn primary' }, () =>
      this.locate(locBtn),
    );
    const cityInput = h('input', {
      id: 'city-input',
      type: 'search',
      list: 'city-list',
      autocomplete: 'off',
      placeholder: this.t('passes.cityPlaceholder'),
    });
    const cityList = h('datalist', { id: 'city-list' });
    void this.loadCities().then((cities) => {
      cityList.replaceChildren(
        ...cities.map((c) => h('option', { value: this.fmt.lang === 'de' ? c.de : c.en })),
      );
    });
    cityInput.addEventListener('change', () => {
      const v = cityInput.value.trim().toLowerCase();
      const c = this.cities?.find((x) => x.de.toLowerCase() === v || x.en.toLowerCase() === v);
      if (c)
        this.setObserver({
          name: this.fmt.lang === 'de' ? c.de : c.en,
          latDeg: c.lat,
          lonDeg: c.lon,
          heightKm: 0,
        });
    });
    const remember = h('input', { type: 'checkbox', checked: !!this.prefs.location });
    remember.addEventListener('change', () => {
      this.prefs = this.prefsStore.update({
        location: remember.checked && this.observer ? this.observer : undefined,
      });
    });
    const onlyVisible = h('input', {
      type: 'checkbox',
      checked: this.prefs.onlyVisiblePasses ?? false,
    });
    onlyVisible.addEventListener('change', () => {
      this.prefs = this.prefsStore.update({ onlyVisiblePasses: onlyVisible.checked });
      this.renderPasses();
    });
    const clear = button(this.t('passes.clear'), { class: 'btn subtle' }, () => {
      this.prefsStore.clear();
      this.prefs = {};
      this.observer = null;
      this.renderer?.setObserver(null, null);
      this.passes = null;
      void caches?.delete('otc-data').catch(() => undefined);
      setText(this.liveRegion, this.t('passes.cleared'));
      this.renderPasses();
    });

    let list: HTMLElement;
    if (!this.observer) list = h('p', { class: 'hint' }, this.t('passes.privacy'));
    else if (this.passes === null && !this.passError)
      list = h('p', { class: 'hint', role: 'status' }, this.t('passes.computing'));
    else {
      const shown = (this.passes ?? []).filter(
        (x) => !(this.prefs.onlyVisiblePasses ?? false) || x.visible,
      );
      list =
        shown.length === 0
          ? h('p', { class: 'hint' }, this.t('passes.none', { hours: PASS_HOURS }))
          : h(
              'ol',
              { class: 'pass-list' },
              ...shown.map((pass, i) => this.passItem(pass, i, name)),
            );
    }

    p.replaceChildren(
      this.panelHeader('passes', this.t('passes.title')),
      h('p', { class: 'pass-target' }, this.t('passes.for', { name })),
      h(
        'fieldset',
        { class: 'location' },
        h('legend', {}, this.t('passes.location')),
        this.observer
          ? h(
              'p',
              { class: 'current-location', 'data-testid': 'current-location' },
              this.t('passes.current', { name: this.observer.name }),
            )
          : null,
        locBtn,
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'city-input' }, this.t('passes.city')),
          cityInput,
          cityList,
        ),
        h('label', { class: 'check' }, remember, this.t('passes.remember')),
        h('p', { class: 'hint small' }, this.t('passes.privacy')),
      ),
      h('label', { class: 'check' }, onlyVisible, this.t('passes.onlyVisible')),
      list,
      clear,
    );
    this.renderPassCountdowns();
  }

  private passItem(pass: Pass, i: number, name: string): HTMLElement {
    const f = this.fmt;
    const details = h('details', { class: 'pass-details' }, h('summary', {}, this.t('passes.sky')));
    details.addEventListener('toggle', () => {
      if (details.open && !details.querySelector('svg')) {
        details.appendChild(
          polarPlot(
            pass,
            { N: 'N', E: this.fmt.lang === 'de' ? 'O' : 'E', S: 'S', W: 'W' },
            this.t('passes.sky'),
          ),
        );
      }
    });
    const notifyBtn = button(
      this.notifyTimers.has(pass.aosMs) ? this.t('passes.notifyOn') : this.t('passes.notify'),
      { class: 'btn subtle' },
      () => void this.scheduleNotification(pass, name, notifyBtn),
    );
    return h(
      'li',
      { class: `pass ${pass.visible ? 'is-visible' : ''}`, 'data-pass': i },
      h(
        'div',
        { class: 'pass-head' },
        h('strong', {}, f.weekdayTime(pass.aosMs)),
        h('span', { class: 'countdown', 'data-aos': pass.aosMs, 'data-los': pass.losMs }),
        h(
          'span',
          { class: `tag ${pass.visible ? 'tag-visible' : ''}` },
          pass.visible ? this.t('passes.visible') : this.t('passes.notVisible'),
        ),
      ),
      h(
        'p',
        {},
        this.t('passes.maxEl', {
          el: f.number(pass.maxElevationDeg),
          dir: this.dirName(pass.tcaAzimuthDeg),
        }),
      ),
      h(
        'p',
        { class: 'small' },
        `${this.t('passes.from', { dir: this.dirName(pass.aosAzimuthDeg) })} · ${this.t('passes.to', { dir: this.dirName(pass.losAzimuthDeg) })} · ${this.t('passes.duration', { duration: f.duration(pass.losMs - pass.aosMs) })}`,
      ),
      details,
      notifyBtn,
    );
  }

  private renderPassCountdowns(): void {
    const p = this.panels.get('passes');
    if (!p || p.hidden) return;
    const now = Date.now();
    p.querySelectorAll<HTMLElement>('.countdown').forEach((el) => {
      const aos = Number(el.dataset.aos);
      const los = Number(el.dataset.los);
      setText(
        el,
        now >= aos && now <= los
          ? this.t('passes.inProgress')
          : now < aos
            ? this.t('passes.in', { countdown: this.fmt.duration(aos - now) })
            : '',
      );
    });
  }

  private locate(btn: HTMLButtonElement): void {
    // Geolocation ausschließlich nach Klick des Nutzers
    if (!('geolocation' in navigator)) {
      setText(btn, this.t('passes.locationDenied'));
      return;
    }
    setText(btn, this.t('passes.locating'));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.setObserver({
          name: this.t('passes.myLocation'),
          latDeg: pos.coords.latitude,
          lonDeg: pos.coords.longitude,
          heightKm: (pos.coords.altitude ?? 0) / 1000,
        });
      },
      () => {
        setText(btn, this.t('passes.useLocation'));
        this.passError = false;
        const p = this.panels.get('passes');
        p?.querySelector('.location')?.appendChild(
          h('p', { class: 'notice', role: 'alert' }, this.t('passes.locationDenied')),
        );
      },
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 },
    );
  }

  private setObserver(loc: SavedLocation): void {
    this.observer = loc;
    if (this.prefs.location) this.prefs = this.prefsStore.update({ location: loc }); // nur bei Opt-in
    this.renderer?.setObserver(loc.latDeg, loc.lonDeg);
    void this.computePasses();
  }

  private async loadCities(): Promise<City[]> {
    if (this.cities) return this.cities;
    const res = await fetch('/data/cities.json');
    if (!res.ok) throw new Error(`cities.json: HTTP ${res.status}`);
    this.cities = (await res.json()) as City[];
    return this.cities;
  }

  private async scheduleNotification(
    pass: Pass,
    name: string,
    btn: HTMLButtonElement,
  ): Promise<void> {
    const isIos =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia('(display-mode: standalone)').matches;
    if (!('Notification' in window)) {
      setText(
        btn,
        isIos && !standalone ? this.t('passes.notifyIos') : this.t('passes.notifyDenied'),
      );
      return;
    }
    const perm =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
    if (perm !== 'granted') {
      setText(btn, this.t('passes.notifyDenied'));
      return;
    }
    const delay = pass.aosMs - 5 * 60_000 - Date.now();
    const text = this.t('passes.notifyText', {
      name,
      el: this.fmt.number(pass.maxElevationDeg),
      dir: this.dirName(pass.tcaAzimuthDeg),
    });
    const fire = async () => {
      this.notifyTimers.delete(pass.aosMs);
      const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
      if (reg)
        await reg.showNotification(this.t('app.title'), { body: text, tag: `pass-${pass.aosMs}` });
      else new Notification(this.t('app.title'), { body: text });
    };
    if (delay <= 0) void fire();
    else
      this.notifyTimers.set(
        pass.aosMs,
        window.setTimeout(() => void fire(), delay),
      );
    setText(btn, this.t('passes.notifyOn'));
  }

  // ---------- Über ----------

  private renderAbout(): void {
    const link = (href: string, text: string) =>
      h('a', { href, rel: 'noopener noreferrer', target: '_blank' }, text);
    const close = button(this.t('about.close'), { class: 'btn' }, () => this.aboutDialog.close());
    this.aboutDialog.replaceChildren(
      h('h2', { id: 'about-title' }, this.t('about.title')),
      h('p', {}, this.t('about.text')),
      h('h3', {}, this.t('about.sources')),
      h(
        'ul',
        {},
        h('li', {}, link('https://celestrak.org/', this.t('about.celestrak'))),
        h('li', {}, link('https://www.naturalearthdata.com/', this.t('about.naturalEarth'))),
        h('li', {}, link('https://github.com/CesiumGS/cesium', this.t('about.cesium'))),
        h(
          'li',
          {},
          link('https://github.com/shashwatak/satellite-js', this.t('about.satellitejs')),
        ),
        h('li', {}, h('a', { href: '/licenses.txt' }, 'Third-party licenses')),
      ),
      h('p', {}, this.t('about.privacy')),
      h('p', {}, h('a', { href: '/legal/' }, this.t('about.legal'))),
      h('p', { class: 'small' }, this.t('about.version', { version: __APP_VERSION__ })),
      close,
    );
  }

  private showFatal(attempts: string[]): void {
    const retry = button(this.t('error.retry'), { class: 'btn primary' }, () => {
      fatal.remove();
      void this.load();
    });
    const fatal = h(
      'div',
      { class: 'fatal', role: 'alert', 'data-testid': 'fatal' },
      h('h2', {}, this.t('error.title')),
      h('p', {}, this.t('error.body')),
      retry,
      h(
        'details',
        {},
        h('summary', {}, 'Details'),
        h('ul', {}, ...attempts.map((a) => h('li', {}, a))),
      ),
    );
    this.root.appendChild(fatal);
    retry.focus();
  }
}

const ICONS: Record<string, string> = {
  passes: 'M12 3a9 9 0 1 0 9 9M12 7v5l3 2M17 3l4 4',
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  list: 'M4 6h16M4 12h16M4 18h16',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  settings:
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2l-1-2-3 1 .5 2L6 8.5 4 8l-1 3 2 1v2l-2 1 1 3 2-.5 1.5 1.5-.5 2 3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7v.5',
  close: 'M6 6l12 12M18 6L6 18',
  play: 'M8 5l11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
};

function nodes(...items: (Node | null)[]): Node[] {
  return items.filter((x): x is Node => x !== null);
}

function iconSvg(name: string): SVGElement {
  return svg(
    'svg',
    { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true', focusable: 'false' },
    svg('path', { d: ICONS[name] ?? '' }),
  );
}

export type { Category };
