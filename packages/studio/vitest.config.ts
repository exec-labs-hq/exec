import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const packages = ['scene-graph', 'core', 'kiwi', 'fig', 'pen', 'design-jsx', 'dom-css', 'emit', 'input', 'sync', 'project', 'tools', 'host'];
const alias = packages.flatMap((name) => [
  { find: new RegExp(`^#${name}-tests/(.+)$`), replacement: source(`./packages/${name}/tests/$1`) },
  { find: new RegExp(`^#${name}/(.+)$`), replacement: source(`./packages/${name}/src/$1`) },
  { find: new RegExp(`^@exec-studio/${name}$`), replacement: source(`./packages/${name}/src/index.ts`) },
  { find: new RegExp(`^@exec-studio/${name}/(.+)$`), replacement: source(`./packages/${name}/src/$1`) },
]);

export default defineConfig({
  plugins: [{
    name: 'bun-css-module-tests',
    enforce: 'pre',
    resolveId(id) {
      if (id.endsWith('.module.css')) return `\0bun-css-module:${id}.js`;
    },
    load(id) {
      if (id.startsWith('\0bun-css-module:')) return 'export default {}';
    },
  }],
  resolve: {
    alias: [
      { find: 'bun:test', replacement: source('./test/bun-test-shim.ts') },
      { find: '@exec-studio/dom-css/jsx-runtime', replacement: source('./packages/dom-css/src/import/jsx/runtime.ts') },
      { find: '@exec-studio/dom-css/jsx-dev-runtime', replacement: source('./packages/dom-css/src/import/jsx/dev-runtime.ts') },
      { find: /^@exec-studio\/sync\/tree\/(.+)$/, replacement: source('./packages/sync/src/shared-tree/$1') },
      { find: '@exec-studio/sync/layer-tree', replacement: source('./packages/sync/src/tree/layer-tree.ts') },
      { find: /^exec-video$/, replacement: source('../editor/src/index.ts') },
      { find: /^exec-video\/(model|compile|export|motion|blocks|templates|lint|scene3d)$/, replacement: source('../editor/src/$1/index.ts') },
      { find: /^exec-video\/(.+)$/, replacement: source('../editor/src/$1') },
      ...alias,
    ],
  },
  test: {
    include: ['packages/*/tests/**/*.test.{ts,tsx}', 'test/**/*.test.ts'],
    environment: 'node',
    fileParallelism: true,
    maxWorkers: 4,
    pool: 'forks',
    isolate: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    setupFiles: [source('./test/worker-setup.ts')],
  },
});
