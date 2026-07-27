/**
 * Model provisioning tests — exercise src/audio/models.ts with injected
 * directories and a fake fetch. No network, no writes outside a temp dir;
 * the real download URLs are pinned as strings only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureModels,
  SILERO_FILENAME,
  SILERO_VAD_URL,
  SMART_TURN_FILENAME,
  SMART_TURN_URL,
} from '../src/audio/models.js';

/** A byte blob big enough to pass the module's plausibility floor (1 MB). */
function modelBytes(fill: string): Buffer {
  return Buffer.alloc(1_100_000, fill);
}

/** fetch stub serving fixed bodies per URL and recording what was asked. */
function fakeFetch(bodies: Record<string, Buffer>): { fn: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = bodies[url];
    if (!body) return new Response('not found', { status: 404, statusText: 'Not Found' });
    return new Response(new Uint8Array(body), { status: 200 });
  }) as typeof fetch;
  return { fn, calls };
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "exec-models-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('downloads both models when nothing is cached', async () => {
  await withTempDir(async (dir) => {
    const { fn, calls } = fakeFetch({
      [SILERO_VAD_URL]: modelBytes('s'),
      [SMART_TURN_URL]: modelBytes('t'),
    });
    const paths = await ensureModels({ modelsDir: join(dir, 'models'), fetchFn: fn });
    assert.equal(paths.sileroModel, join(dir, 'models', SILERO_FILENAME));
    assert.equal(paths.smartTurnModel, join(dir, 'models', SMART_TURN_FILENAME));
    assert.deepEqual(calls.sort(), [SILERO_VAD_URL, SMART_TURN_URL].sort());
    assert.equal((await stat(paths.sileroModel)).size, 1_100_000);
    assert.equal((await stat(paths.smartTurnModel)).size, 1_100_000);
  });
});

test('is idempotent: cached models mean zero fetches', async () => {
  await withTempDir(async (dir) => {
    const first = fakeFetch({
      [SILERO_VAD_URL]: modelBytes('s'),
      [SMART_TURN_URL]: modelBytes('t'),
    });
    const modelsDir = join(dir, 'models');
    await ensureModels({ modelsDir, fetchFn: first.fn });

    const second = fakeFetch({});
    const paths = await ensureModels({ modelsDir, fetchFn: second.fn });
    assert.deepEqual(second.calls, [], 'everything already cached');
    assert.equal((await stat(paths.sileroModel)).size, 1_100_000);
  });
});

test('a truncated cached file is re-provisioned, and HTTP errors throw', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    // Simulate an interrupted earlier download: tiny file at the cache path.
    await ensureModels({
      modelsDir,
      fetchFn: fakeFetch({
        [SILERO_VAD_URL]: modelBytes('s'),
        [SMART_TURN_URL]: modelBytes('t'),
      }).fn,
    });
    await writeFile(join(modelsDir, SILERO_FILENAME), Buffer.from('stub'));

    // Re-run with a 404-only fetch: the bad file forces a re-download,
    // which fails loudly instead of silently keeping the stub.
    await assert.rejects(ensureModels({ modelsDir, fetchFn: fakeFetch({}).fn }), /HTTP 404/);
  });
});
