import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: repoRoot,
  resolve: {
    alias: {
      '@': path.resolve(repoRoot, 'src'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/nimi/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    mockReset: true,
    isolate: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
