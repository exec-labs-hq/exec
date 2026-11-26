import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.js';

const desktopRoot = fileURLToPath(new URL('.', import.meta.url));
const browserPackages = ['scene-graph', 'core', 'kiwi', 'fig', 'pen',
  'design-jsx', 'dom-css', 'emit', 'input', 'sync'];

export default defineConfig(environment => mergeConfig(
  viteConfig(environment),
  defineConfig({
    root: desktopRoot,
    server: { fs: { allow: [desktopRoot, fileURLToPath(new URL('../../packages/core/src/exec-ui/', import.meta.url)), fileURLToPath(new URL('../../packages/editor/', import.meta.url)), ...browserPackages.map(name =>
      fileURLToPath(new URL(`../../packages/studio/packages/${name}/`, import.meta.url)))] } },
    // Tests discover their own imports; Console HTML is not a test entry.
    optimizeDeps: { entries: [] },
    environments: { __vitest_vm__: { optimizeDeps: { entries: [] } } },
    test: {
      globalSetup: ['./vitest.studio-host.global.ts'],
      environment: 'happy-dom',
      include: ['ui/**/__tests__/**/*.{test,spec}.{ts,tsx}', 'config/**/__tests__/**/*.test.ts'],
      testTimeout: 30_000,
      hookTimeout: 30_000,
      isolate: true,
      fileParallelism: true,
      pool: 'vmThreads',
      // A vm worker keeps every finished file's context alive until it is recycled. The default
      // recycle threshold is a share of system RAM, which on a small CI runner sits above Node 22's
      // ~2 GB heap cap, so the worker is killed (exit 1, no message) before it is ever recycled.
      vmMemoryLimit: '1GB',
    },
  }),
));
