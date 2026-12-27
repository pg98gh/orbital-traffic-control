import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
      '.claude/hooks/test/**/*.test.ts',
    ],
    environment: 'node',
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'text', 'lcov'],
      include: [
        'packages/orbit-core/src/**/*.ts',
        'packages/schema/src/**/*.ts',
        'apps/ingest/src/**/*.ts',
        'apps/server/src/**/*.ts',
        'apps/web/src/lib/**/*.ts',
      ],
      exclude: ['**/index.ts', '**/main.ts', '**/cli.ts', '**/rollback.ts'],
      thresholds: {
        'packages/orbit-core/src/**': { lines: 90, branches: 90, functions: 90, statements: 90 },
        'packages/schema/src/**': { lines: 85, branches: 85, functions: 85, statements: 85 },
        'apps/ingest/src/**': { lines: 85, branches: 80, functions: 85, statements: 85 },
      },
    },
  },
});
