import path from 'path';
import { defineConfig } from 'vitest/config';

/**
 * Real-process multi-agent tests: three separate `holochain` 0.7.2 processes plus one
 * project-owned kitsune2 bootstrap/relay on 127.0.0.1 (scripts/lib/network.ts).
 * Run: npx vitest run --config tests/multi-agent/vitest.config.ts
 */
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, '../..') } },
  test: {
    root: path.resolve(__dirname, '../..'),
    environment: 'node',
    include: ['tests/multi-agent/**/*.test.ts'],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
