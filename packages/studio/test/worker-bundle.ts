import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundles = new Map<string, Promise<string>>();

export function workerBundle(url: string | URL): Promise<string> {
  const path = fileURLToPath(url);
  let result = bundles.get(path);
  if (result) return result;
  result = build({
    entryPoints: [path],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    plugins: [{
      name: 'raw-worker-assets',
      setup(builder) {
        builder.onResolve({ filter: /\?raw$/ }, (args) => ({
          path: resolve(dirname(args.importer), args.path.slice(0, -4)),
          namespace: 'raw',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'raw' }, async (args) => ({
          contents: await readFile(args.path, 'utf8'),
          loader: 'text',
        }));
      },
    }],
  }).then((output) => output.outputFiles[0].text);
  bundles.set(path, result);
  return result;
}
