import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import security from 'eslint-plugin-security';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Überall verboten, auch in Tests und Skripten (laufen in CI mit Repo-Zugriff) */
const CODE_EXECUTION = [
  { selector: "CallExpression[callee.name='eval']", message: 'eval ist verboten.' },
  { selector: "NewExpression[callee.name='Function']", message: 'new Function ist verboten.' },
  { selector: "CallExpression[callee.name='Function']", message: 'Function() ist verboten.' },
];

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
        { object: 'document', property: 'writeln', message: 'Verboten (SECURITY.md).' },
        { property: 'srcdoc', message: 'Kein HTML aus Strings (SECURITY.md).' },
        { property: 'createContextualFragment', message: 'Kein HTML aus Strings (SECURITY.md).' },
        { property: 'parseFromString', message: 'Kein HTML-Parsing von Quelldaten (SECURITY.md).' },
        { property: 'setHTMLUnsafe', message: 'Kein HTML aus Strings (SECURITY.md).' },
      ],
      // RCE: keine Prozess-/Code-Ausführung im Anwendungscode (Skripte/Tests ausgenommen)
      'no-restricted-imports': [
        'error',
        {
          paths: ['child_process', 'node:child_process', 'vm', 'node:vm', 'worker_threads'].map(
            (name) => ({
              name,
              message: 'Keine Prozess-/Code-Ausführung im App-Code (SECURITY.md).',
            }),
          ),
        },
      ],
      'no-implied-eval': 'error',
      'no-script-url': 'error',
      'no-restricted-syntax': [
        'error',
        ...CODE_EXECUTION,
        {
          selector:
            "CallExpression[callee.name=/^set(Timeout|Interval)$/][arguments.0.type!='ArrowFunctionExpression'][arguments.0.type!='FunctionExpression'][arguments.0.type!='Identifier'][arguments.0.type!='MemberExpression']",
          message: 'setTimeout/setInterval nur mit Funktion, nie mit String.',
        },
        {
          selector:
            "AssignmentExpression[left.property.name=/^(href|src|action|formAction)$/][right.type!='Literal']",
          message:
            'URL-Attribute nur mit geprüften Werten setzen (safeUrl() o. Ä., SECURITY.md) – sonst javascript:-URLs.',
        },
        {
          selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^on/i]",
          message: 'Keine Inline-Event-Handler.',
        },
        {
          selector:
            "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(href|src|action|formaction|xlink:href)$/i][arguments.1.type!='Literal']",
          message: 'URL-Attribute nur mit geprüften Werten setzen (SECURITY.md).',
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
    files: ['**/test/**', 'e2e/**', 'scripts/**', '.claude/hooks/**'],
    rules: {
      'no-restricted-properties': 'off',
      'no-restricted-imports': 'off',
      'no-restricted-syntax': ['error', ...CODE_EXECUTION],
      'no-script-url': 'off',
      'security/detect-non-literal-regexp': 'off',
      'security/detect-child-process': 'off',
    },
  },
  prettier,
);
