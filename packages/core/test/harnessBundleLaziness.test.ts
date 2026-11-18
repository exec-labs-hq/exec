/**
 * REV-024 on the artifact that ships: the bundler resolves the real module graph, so this catches a
 * vendor SDK that re-enters the host start-up path through any transitive import, which the
 * source-level guard in `harnessSdkLaziness.test.ts` cannot see.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import * as esbuild from 'esbuild';

const ENTRY = join(import.meta.dirname, '..', 'src', 'harness-host', 'main.ts');
const LAZY_SDK_DIRS = [
  'node_modules/@agentclientprotocol/sdk/',
  'node_modules/@anthropic-ai/claude-agent-sdk/',
  'node_modules/@anthropic-ai/sdk/',
];

/** Inputs reachable from the entry without crossing a dynamic `import()`, i.e. evaluated at start. */
async function startupInputs(): Promise<string[]> {
  const result = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: 'unused.js',
    logLevel: 'silent',
    external: ['bufferutil', 'utf-8-validate', 'fsevents'],
  });
  const { inputs } = result.metafile;
  const entry = Object.keys(inputs).find((path) => ENTRY.endsWith(path));
  assert.ok(entry, 'the host entry is part of its own bundle');
  const seen = new Set<string>();
  const pending = [entry];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (seen.has(path)) continue;
    seen.add(path);
    for (const edge of inputs[path]?.imports ?? []) {
      if (edge.kind !== 'dynamic-import' && !edge.external) pending.push(edge.path);
    }
  }
  return [...seen];
}

test('no vendor agent SDK is evaluated while the packaged host starts', async () => {
  const evaluated = await startupInputs();
  const offenders = evaluated.filter((path) => LAZY_SDK_DIRS.some((dir) => path.includes(dir)));
  assert.deepEqual(offenders, []);
});

test('the start-up graph is a real graph, not an empty result', async () => {
  const evaluated = await startupInputs();
  assert.ok(evaluated.some((path) => path.endsWith('harness-host/registry.ts')), 'registry is evaluated at start');
  assert.ok(evaluated.length > 100, `only ${evaluated.length} modules reached`);
});
