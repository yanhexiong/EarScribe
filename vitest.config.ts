import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({
  resolve: {
    alias: {
      '@listening/platform/hardware-rules': resolve('packages/platform/src/hardware-rules.mjs'),
      ...Object.fromEntries(
        [
          'contracts',
          'domain',
          'storage',
          'materials',
          'sources',
          'providers',
          'runtime',
          'platform',
        ].map((name) => ['@listening/' + name, resolve('packages', name, 'src/index.ts')]),
      ),
    },
  },
  test: {
    include: [
      'packages/**/*.test.ts',
      'apps/**/*.test.ts',
      'scripts/**/*.test.ts',
      'tests/**/*.test.ts',
    ],
    exclude: ['tests/e2e/**', '**/node_modules/**', '**/dist/**'],
    testTimeout: 20000,
  },
});
