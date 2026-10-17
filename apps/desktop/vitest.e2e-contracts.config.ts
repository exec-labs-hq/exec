import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const desktopRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: desktopRoot,
  test: {
    environment: 'node',
    include: ['e2e/contracts/**/*.test.ts'],
    isolate: true,
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
