import path from 'path';
import { defineConfig } from 'vitest/config';

/**
 * Unit / contract / privacy tests (`npm run test:unit`). Node environment; tests that need
 * IndexedDB import `fake-indexeddb/auto` (also installed globally by tests/unit/setup.ts).
 * Real-conductor multi-agent tests use tests/multi-agent/vitest.config.ts instead.
 */
export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname, '.') },
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
    testTimeout: 30_000,
    pool: 'forks',
    reporters: ['default'],
  },
});
