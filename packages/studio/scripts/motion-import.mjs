import { build } from 'esbuild';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { studioNodeBundle } from './studio-node-bundle.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');
await mkdir(dist, { recursive: true });
const stage = await mkdtemp(join(dist, 'motion-import-'));

try {
  const outfile = join(stage, 'motion-import.mjs');
  await build({
    ...studioNodeBundle(root),
    entryPoints: [join(root, 'scripts/motion-import.ts')],
    outfile,
  });
  await import(pathToFileURL(outfile).href);
} finally {
  await rm(stage, { recursive: true, force: true });
}
