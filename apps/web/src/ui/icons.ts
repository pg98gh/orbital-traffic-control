import { svg } from './dom.js';

/** Pfade der Inline-Icons (eigene, einfache Linienicons; keine externe Icon-Bibliothek). */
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

export function iconSvg(name: string): SVGElement {
  return svg(
    'svg',
    { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true', focusable: 'false' },
    svg('path', { d: ICONS[name] ?? '' }),
  );
}

/** Filtert `null` aus einer Kindliste. */
export function nodes(...items: (Node | null)[]): Node[] {
  return items.filter((x): x is Node => x !== null);
}
