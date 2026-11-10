import type { Pass } from '@otc/orbit-core';
import { svg } from './dom.js';

/** Himmelsansicht als Polardiagramm: Zentrum = Zenit, Rand = Horizont, Norden oben. */
export function polarPlot(
  pass: Pass,
  labels: { N: string; E: string; S: string; W: string },
  title: string,
): SVGElement {
  const size = 220;
  const c = size / 2;
  const r = c - 18;
  const project = (az: number, el: number): [number, number] => {
    const rr = r * (1 - Math.max(0, el) / 90);
    const a = (az * Math.PI) / 180;
    return [c + rr * Math.sin(a), c - rr * Math.cos(a)];
  };
  const root = svg('svg', {
    viewBox: `0 0 ${size} ${size}`,
    class: 'polar',
    role: 'img',
    'aria-label': title,
  });
  root.appendChild(svg('title', {}, title));
  for (const el of [0, 30, 60]) {
    root.appendChild(svg('circle', { cx: c, cy: c, r: r * (1 - el / 90), class: 'polar-ring' }));
  }
  root.appendChild(svg('line', { x1: c, y1: c - r, x2: c, y2: c + r, class: 'polar-axis' }));
  root.appendChild(svg('line', { x1: c - r, y1: c, x2: c + r, y2: c, class: 'polar-axis' }));
  const lbl = (text: string, x: number, y: number) =>
    root.appendChild(
      svg(
        'text',
        { x, y, class: 'polar-label', 'text-anchor': 'middle', 'dominant-baseline': 'middle' },
        text,
      ),
    );
  lbl(labels.N, c, 8);
  lbl(labels.S, c, size - 8);
  lbl(labels.E, size - 8, c);
  lbl(labels.W, 8, c);
  let d = '';
  let dVisible = '';
  let prevVisible = false;
  pass.path.forEach((p, i) => {
    const [x, y] = project(p.azimuthDeg, p.elevationDeg);
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    if (p.visible) dVisible += `${prevVisible ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    prevVisible = p.visible;
  });
  root.appendChild(svg('path', { d, class: 'polar-path' }));
  if (dVisible) root.appendChild(svg('path', { d: dVisible, class: 'polar-path visible' }));
  const first = pass.path[0];
  if (first) {
    const [x, y] = project(first.azimuthDeg, first.elevationDeg);
    root.appendChild(svg('circle', { cx: x, cy: y, r: 4, class: 'polar-start' }));
  }
  return root;
}
