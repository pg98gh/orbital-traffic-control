import { compassPoint, type CompassPoint, type Pass } from '@otc/orbit-core';
import type { Formatter, MessageKey } from '../../lib/i18n.js';
import { button, h } from '../dom.js';
import { polarPlot } from '../polar.js';

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Text für die Countdown-Anzeige eines Überflugs (leer nach Ende oder bei ungültigen Zeiten). */
export function countdownText(
  nowMs: number,
  aosMs: number,
  losMs: number,
  t: (key: 'passes.in' | 'passes.inProgress', p?: Record<string, string | number>) => string,
  duration: (ms: number) => string,
): string {
  if (!Number.isFinite(aosMs) || !Number.isFinite(losMs)) return '';
  if (nowMs >= aosMs && nowMs <= losMs) return t('passes.inProgress');
  if (nowMs < aosMs) return t('passes.in', { countdown: duration(aosMs - nowMs) });
  return '';
}

/** Himmelsrichtung als übersetzter Text. */
export function dirName(t: Translate, azimuthDeg: number): string {
  return t(`dir.${compassPoint(azimuthDeg) satisfies CompassPoint}` as MessageKey);
}

export interface PassItemContext {
  t: Translate;
  fmt: Formatter;
  /** Ist für diesen Überflug bereits eine Erinnerung geplant? */
  notifyActive: boolean;
  onNotify: (btn: HTMLButtonElement) => void;
}

/** Listeneintrag eines Überflugs inklusive aufklappbarem Himmelsdiagramm und Erinnerungsknopf. */
export function passItem(pass: Pass, index: number, ctx: PassItemContext): HTMLElement {
  const { t, fmt: f } = ctx;
  const details = h('details', { class: 'pass-details' }, h('summary', {}, t('passes.sky')));
  details.addEventListener('toggle', () => {
    if (details.open && !details.querySelector('svg')) {
      details.appendChild(
        polarPlot(
          pass,
          { N: 'N', E: f.lang === 'de' ? 'O' : 'E', S: 'S', W: 'W' },
          t('passes.sky'),
        ),
      );
    }
  });
  const notifyBtn = button(
    ctx.notifyActive ? t('passes.notifyOn') : t('passes.notify'),
    { class: 'btn subtle' },
    () => ctx.onNotify(notifyBtn),
  );
  return h(
    'li',
    { class: `pass ${pass.visible ? 'is-visible' : ''}`, 'data-pass': index },
    h(
      'div',
      { class: 'pass-head' },
      h('strong', {}, f.weekdayTime(pass.aosMs)),
      h('span', { class: 'countdown', 'data-aos': pass.aosMs, 'data-los': pass.losMs }),
      h(
        'span',
        { class: `tag ${pass.visible ? 'tag-visible' : ''}` },
        pass.visible ? t('passes.visible') : t('passes.notVisible'),
      ),
    ),
    h(
      'p',
      {},
      t('passes.maxEl', {
        el: f.number(pass.maxElevationDeg),
        dir: dirName(t, pass.tcaAzimuthDeg),
      }),
    ),
    h(
      'p',
      { class: 'small' },
      `${t('passes.from', { dir: dirName(t, pass.aosAzimuthDeg) })} · ${t('passes.to', { dir: dirName(t, pass.losAzimuthDeg) })} · ${t('passes.duration', { duration: f.duration(pass.losMs - pass.aosMs) })}`,
    ),
    details,
    notifyBtn,
  );
}
