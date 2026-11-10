import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import security from 'eslint-plugin-security';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'apps/web/public/**',
      'playwright-report/**',
      'test-results/**',
      '.data/**',
      'deploy/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  security.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      // Quelldaten sind untrusted: keine HTML-Senken (SECURITY.md)
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'textContent verwenden (SECURITY.md).' },
        { property: 'outerHTML', message: 'textContent verwenden (SECURITY.md).' },
        { property: 'insertAdjacentHTML', message: 'DOM-API verwenden (SECURITY.md).' },
        { object: 'document', property: 'write', message: 'Verboten (SECURITY.md).' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "CallExpression[callee.name='eval']", message: 'eval ist verboten.' },
        {
          selector: "NewExpression[callee.name='Function']",
          message: 'new Function ist verboten.',
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Viele Fehlalarme bei Array-Indizes mit Zahlen; Indexzugriffe sind durch noUncheckedIndexedAccess abgesichert
      'security/detect-object-injection': 'off',
      // Pfade werden in FsStorage/StaticFiles explizit gegen Traversal geprüft (Tests vorhanden)
      'security/detect-non-literal-fs-filename': 'off',
    },
  },
  {
    files: ['**/test/**', 'e2e/**', 'scripts/**'],
    rules: {
      'no-restricted-properties': 'off',
      'security/detect-non-literal-regexp': 'off',
      'security/detect-child-process': 'off',
    },
  },
  prettier,
);
