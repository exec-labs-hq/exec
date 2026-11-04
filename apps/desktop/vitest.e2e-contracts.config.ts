import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { studioAliases } from './config/vite/studio.js';

const desktopRoot = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: desktopRoot,
  resolve: { alias: studioAliases(repoRoot) },
  test: {
    environment: 'node',
    include: ['e2e/contracts/**/*.test.ts'],
    isolate: true,
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
