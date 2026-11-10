/**
 * DOM-Helfer. Text wird ausschließlich über textContent gesetzt – Quelldaten (z. B. Objektnamen)
 * sind untrusted und dürfen nie als HTML interpretiert werden (SECURITY.md). Kein innerHTML im Projekt.
 */
type Attrs = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'style') throw new Error('Inline-Styles sind per CSP verboten');
    if (k.startsWith('on')) throw new Error('Event-Handler über addEventListener setzen');
    el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(
      typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c,
    );
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg(
  tag: string,
  attrs: Record<string, string | number> = {},
  ...children: Child[]
): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  append(el, children);
  return el;
}

export function setText(el: Element | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export function button(
  label: string,
  attrs: Attrs = {},
  onClick?: (e: MouseEvent) => void,
): HTMLButtonElement {
  const b = h('button', { type: 'button', ...attrs }, label);
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/** Ein-/Ausblenden mit dem hidden-Attribut (keine Inline-Styles). */
export function show(el: HTMLElement, visible: boolean): void {
  el.hidden = !visible;
}
