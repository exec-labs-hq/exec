/**
 * Model provisioning tests — exercise src/audio/models.ts with injected
 * directories and a fake fetch. No network, no writes outside a temp dir;
 * the real download URLs are pinned as strings only.
 */

import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureModels,
  SILERO_FILENAME,
  SILERO_VAD_SHA256,
  SILERO_VAD_URL,
} from '../src/audio/models.js';

/** A stand-in model blob. Tests pass its digest in place of the pinned one. */
function modelBytes(fill: string): Buffer {
  return Buffer.alloc(1_100_000, fill);
}

const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const GOOD = digestOf(modelBytes('s'));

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

test('downloads Silero when nothing is cached', async () => {
  await withTempDir(async (dir) => {
    const { fn, calls } = fakeFetch({
      [SILERO_VAD_URL]: modelBytes('s'),
    });
    const paths = await ensureModels({ modelsDir: join(dir, 'models'), fetchFn: fn, expectedSha256: GOOD });
    assert.equal(paths.sileroModel, join(dir, 'models', SILERO_FILENAME));
    assert.deepEqual(calls, [SILERO_VAD_URL]);
    assert.equal((await stat(paths.sileroModel)).size, 1_100_000);
  });
});

test('is idempotent: cached model means zero fetches', async () => {
  await withTempDir(async (dir) => {
    const first = fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') });
    const modelsDir = join(dir, 'models');
    await ensureModels({ modelsDir, fetchFn: first.fn, expectedSha256: GOOD });

    const second = fakeFetch({});
    const paths = await ensureModels({ modelsDir, fetchFn: second.fn, expectedSha256: GOOD });
    assert.deepEqual(second.calls, [], 'model already cached');
    assert.equal((await stat(paths.sileroModel)).size, 1_100_000);
  });
});

test('a truncated cached file is re-provisioned, and HTTP errors throw', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    // Simulate an interrupted earlier download: tiny file at the cache path.
    await ensureModels({
      modelsDir,
      fetchFn: fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') }).fn,
      expectedSha256: GOOD,
    });
    await writeFile(join(modelsDir, SILERO_FILENAME), Buffer.from('stub'));

    // Re-run with a 404-only fetch: the bad file forces a re-download,
    // which fails loudly instead of silently keeping the stub.
    await assert.rejects(
      ensureModels({ modelsDir, fetchFn: fakeFetch({}).fn, expectedSha256: GOOD }),
      /HTTP 404/,
    );
  });
});

test('a same-size file with different bytes is replaced, never trusted by size', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    await ensureModels({ modelsDir, fetchFn: fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') }).fn, expectedSha256: GOOD });
    await writeFile(join(modelsDir, SILERO_FILENAME), modelBytes('x')); // the old size-only check passed this
    const { fn, calls } = fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') });
    const paths = await ensureModels({ modelsDir, fetchFn: fn, expectedSha256: GOOD });
    assert.deepEqual(calls, [SILERO_VAD_URL], 'the wrong bytes forced a download');
    assert.equal(digestOf(await readFile(paths.sileroModel)), GOOD);
  });
});

test('a download that does not match the pinned digest is refused and leaves nothing behind', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    await assert.rejects(
      ensureModels({ modelsDir, fetchFn: fakeFetch({ [SILERO_VAD_URL]: modelBytes('x') }).fn, expectedSha256: GOOD }),
      /SHA-256/,
    );
    await assert.rejects(stat(join(modelsDir, SILERO_FILENAME)));
    await assert.rejects(stat(join(modelsDir, `${SILERO_FILENAME}.tmp`)));
  });
});

test('the pin names an immutable commit and the shipped model digest', () => {
  assert.match(SILERO_VAD_URL, /silero-vad\/[0-9a-f]{40}\/src\/silero_vad\/data\/silero_vad\.onnx$/);
  assert.match(SILERO_VAD_SHA256, /^[0-9a-f]{64}$/);
});

test('offline with a damaged cache fails with a retryable diagnostic and keeps no partial file', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    await ensureModels({ modelsDir, fetchFn: fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') }).fn, expectedSha256: GOOD });
    await writeFile(join(modelsDir, SILERO_FILENAME), Buffer.from('damaged'));
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await assert.rejects(
      ensureModels({ modelsDir, fetchFn: offline, expectedSha256: GOOD }),
      /fetch failed\. .*downloaded again the next time voice starts/,
    );
    await assert.rejects(stat(join(modelsDir, `${SILERO_FILENAME}.tmp`)));
  });
});

test('a valid cache is reused with no network access at all', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    await ensureModels({ modelsDir, fetchFn: fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') }).fn, expectedSha256: GOOD });
    const forbidden = (async () => {
      throw new Error('network must not be touched');
    }) as unknown as typeof fetch;
    const paths = await ensureModels({ modelsDir, fetchFn: forbidden, expectedSha256: GOOD });
    assert.equal(digestOf(await readFile(paths.sileroModel)), GOOD);
  });
});

test('a rename failure unlinks the unique temporary file and leaves zero .tmp residue', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    await mkdir(join(modelsDir, SILERO_FILENAME), { recursive: true });
    await assert.rejects(
      ensureModels({ modelsDir, fetchFn: fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') }).fn, expectedSha256: GOOD }),
    );
    const entries = await readdir(modelsDir);
    assert.deepEqual(entries.filter((name) => name.endsWith('.tmp')), []);
  });
});

test('concurrent provisioning uses unique temp files and ignores stale .tmp collisions', async () => {
  await withTempDir(async (dir) => {
    const modelsDir = join(dir, 'models');
    await mkdir(join(modelsDir, `${SILERO_FILENAME}.tmp`), { recursive: true });
    const { fn } = fakeFetch({ [SILERO_VAD_URL]: modelBytes('s') });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => ensureModels({ modelsDir, fetchFn: fn, expectedSha256: GOOD })),
    );
    for (const paths of results) {
      assert.equal(digestOf(await readFile(paths.sileroModel)), GOOD);
    }
    const entries = await readdir(modelsDir);
    assert.deepEqual(entries.filter((name) => name.endsWith('.tmp') && name !== `${SILERO_FILENAME}.tmp`), []);
  });
});
