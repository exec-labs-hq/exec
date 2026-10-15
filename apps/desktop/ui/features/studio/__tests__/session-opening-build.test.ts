import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const entries = [
  '../runtime/project-session.ts',
  '../runtime/useCanvasPerformanceProbe.ts',
].map(relative => fileURLToPath(new URL(relative, import.meta.url)));
const labels = ['setupMs', 'nativeOpenMs', 'snapshotApplyMs', 'replicaCreateMs', 'finalizeMs', 'sessionStages'];
const compile = `
import { build } from 'vite';
import { stop } from 'esbuild';
import { isAbsolute } from 'node:path';
try {
  const [enabled, ...entryPoints] = process.argv.slice(1);
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'silent',
    define: { __EXEC_CANVAS_PERFORMANCE_QA__: enabled },
    build: {
      write: false, minify: true, target: 'esnext',
      lib: { entry: entryPoints, formats: ['es'] },
      rollupOptions: { external: id => !id.startsWith('.') && !isAbsolute(id) },
    },
  });
  const bundles = Array.isArray(result) ? result : [result];
  process.stdout.write(JSON.stringify(bundles.flatMap(bundle =>
    bundle.output.filter(file => file.type === 'chunk').map(file => file.code))));
} finally { stop(); }
`;

test.each([false, true])('actual isolated browser bundling uses the private QA constant %s', async enabled => {
  // esbuild's native typed arrays belong in its own Node realm, not Vitest's vmThreads realm.
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--input-type=module', '--eval', compile, JSON.stringify(enabled), ...entries,
  ], {
    cwd: resolve(dirname(entries[0]!), '../../../..'),
    timeout: 10_000, maxBuffer: 1024 * 1024,
  });
  const outputs = JSON.parse(stdout) as string[];
  const javascript = outputs.join('\n');
  for (const label of labels) expect(javascript.includes(label), label).toBe(enabled);
  expect(outputs.length).toBeGreaterThanOrEqual(2);
});
