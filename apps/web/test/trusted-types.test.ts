import { describe, expect, it } from 'vitest';
import { checkScriptURL, createDefaultPolicyRules } from '../src/trusted-types.js';

const BASE = 'https://otc.example.com/app/';

describe('Trusted Types: Skript-URLs', () => {
  it.each([
    [
      '/assets/propagation.worker-abc.js',
      'https://otc.example.com/assets/propagation.worker-abc.js',
    ],
    ['https://otc.example.com/cesium/Workers/x.js', 'https://otc.example.com/cesium/Workers/x.js'],
    ['blob:https://otc.example.com/1234-5678', 'blob:https://otc.example.com/1234-5678'],
  ])('erlaubt eigene Origin: %s', (url, expected) => {
    expect(checkScriptURL(url, BASE)).toBe(expected);
  });

  it.each([
    'https://evil.example.net/x.js',
    '//evil.example.net/x.js',
    'http://otc.example.com/x.js', // andere Origin (Schema)
    'blob:https://evil.example.net/1234',
    'data:text/javascript,alert(1)',
    'javascript:alert(1)',
    'https://otc.example.com.evil.net/x.js',
  ])('blockiert fremde oder gefährliche URL: %s', (url) => {
    expect(() => checkScriptURL(url, BASE)).toThrow(/Trusted Types/);
  });
});

describe('Trusted Types: Default-Policy', () => {
  it('HTML wird bereinigt, Skripte werden nie erzeugt', () => {
    const rules = createDefaultPolicyRules(
      () => BASE,
      (html) => html.replace(/<script.*?<\/script>/g, ''),
    );
    expect(rules.createHTML('<a href="/x">x</a><script>alert(1)</script>')).toBe(
      '<a href="/x">x</a>',
    );
    // Ablehnung = null (Browser meldet und blockiert selbst), nie eine Exception
    expect(rules.createScript('alert(1)')).toBeNull();
    expect(rules.createScriptURL('https://evil.example.net/x.js')).toBeNull();
    expect(rules.createScriptURL('javascript:alert(1)')).toBeNull();
    expect(rules.createScriptURL('/assets/a.js')).toBe('https://otc.example.com/assets/a.js');
  });

  it('Wiedereintritt (Sanitizer ruft selbst einen Sink auf) wird abgelehnt statt endlos zu rekursieren', () => {
    let calls = 0;
    let inner: string | null | undefined;
    const rules = createDefaultPolicyRules(
      () => BASE,
      (html) => {
        calls++;
        inner = rules.createHTML(html); // simuliert innerHTML innerhalb des Sanitizers
        return html;
      },
    );
    expect(rules.createHTML('<b>x</b>')).toBe('<b>x</b>');
    expect(inner).toBeNull();
    expect(calls).toBe(1);
  });

  it('Sperre wird auch nach einer Exception im Sanitizer wieder freigegeben', () => {
    let fail = true;
    const rules = createDefaultPolicyRules(
      () => BASE,
      (html) => {
        if (fail) throw new Error('kaputt');
        return html;
      },
    );
    expect(() => rules.createHTML('<b>x</b>')).toThrow('kaputt');
    fail = false;
    expect(rules.createHTML('<i>y</i>')).toBe('<i>y</i>');
  });
});
