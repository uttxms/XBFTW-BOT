import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The scenarios need a database. See tests/support/migrate.ts.
    include: [
      'tests/unit/**/*.test.ts',
      ...(process.env.TEST_DATABASE_URL ? ['tests/scenarios/**/*.test.ts'] : []),
    ],
    globalSetup: 'tests/support/migrate.ts',
    maxWorkers: 4,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    coverage: {
      include: ['src/**'],
      exclude: ['src/generated/**'],
      reporter: ['text', 'text-summary'],
      // A little below the current numbers, so that new features need tests too.
      thresholds: { statements: 85, branches: 72, functions: 87, lines: 88 },
    },
  },
});
