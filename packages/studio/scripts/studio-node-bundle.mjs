import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

export function studioNodeBundle(root) {
  return {
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: false,
    tsconfig: join(root, 'tsconfig.base.json'),
    external: ['canvaskit-wasm', 'canvaskit-wasm/*', 'esbuild'],
    banner: {
      js: "import {createRequire as __studioCreateRequire} from 'node:module'; const require = __studioCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
    loader: { '.md': 'text', '.kiwi': 'text' },
    plugins: [{
      name: 'bundle-css-data',
      setup(builder) {
        // The CommonJS entry uses static imports that esbuild can retain.
        builder.onResolve({ filter: /^css-tree$/ }, () => ({ path: require.resolve('css-tree') }));
      },
    }],
  };
}
