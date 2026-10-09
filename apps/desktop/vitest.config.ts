import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.js';

const desktopRoot = fileURLToPath(new URL('.', import.meta.url));

export default mergeConfig(
  viteConfig,
  defineConfig({
    root: desktopRoot,
    test: {
      environment: 'happy-dom',
      include: ['ui/**/__tests__/**/*.{test,spec}.{ts,tsx}'],
      testTimeout: 30_000,
      hookTimeout: 30_000,
      isolate: true,
      fileParallelism: true,
      pool: 'vmThreads',
    },
  }),
);
