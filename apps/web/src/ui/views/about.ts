import type { MessageKey } from '../../lib/i18n.js';
import { button, h } from '../dom.js';

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Inhalt des „Über“-Dialogs. Externe Links nur als Verweis (rel=noopener noreferrer), nie geladen. */
export function aboutContent(t: Translate, version: string, onClose: () => void): Node[] {
  const link = (href: string, text: string) =>
    h('a', { href, rel: 'noopener noreferrer', target: '_blank' }, text);
  return [
    h('h2', { id: 'about-title' }, t('about.title')),
    h('p', {}, t('about.text')),
    h('h3', {}, t('about.sources')),
    h(
      'ul',
      {},
      h('li', {}, link('https://celestrak.org/', t('about.celestrak'))),
      h('li', {}, link('https://www.naturalearthdata.com/', t('about.naturalEarth'))),
      h('li', {}, link('https://github.com/CesiumGS/cesium', t('about.cesium'))),
      h('li', {}, link('https://github.com/shashwatak/satellite-js', t('about.satellitejs'))),
      h('li', {}, h('a', { href: '/licenses.txt' }, 'Third-party licenses')),
    ),
    h('p', {}, t('about.privacy')),
    h('p', {}, h('a', { href: '/legal/' }, t('about.legal'))),
    h('p', { class: 'small' }, t('about.version', { version })),
    button(t('about.close'), { class: 'btn' }, onClose),
  ];
}

/** Fehlerseite, wenn keine Datenquelle (Snapshot, Cache, Fallback) geladen werden konnte. */
export function fatalView(t: Translate, attempts: string[], onRetry: () => void): HTMLElement {
  const retry = button(t('error.retry'), { class: 'btn primary' }, () => {
    fatal.remove();
    onRetry();
  });
  const fatal = h(
    'div',
    { class: 'fatal', role: 'alert', 'data-testid': 'fatal' },
    h('h2', {}, t('error.title')),
    h('p', {}, t('error.body')),
    retry,
    h(
      'details',
      {},
      h('summary', {}, 'Details'),
      h('ul', {}, ...attempts.map((a) => h('li', {}, a))),
    ),
  );
  return fatal;
}
