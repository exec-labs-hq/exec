import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_MODEL_BYTES } from '../src/audio/models.js';
import {
  ensureWakeModels,
  HEY_EXEC_SHA256,
  WAKE_PHRASE_FILENAME,
  WAKE_SHARED_MODELS,
  wakeSupported,
  type WakeModelFile,
} from '../src/audio/wakeModels.js';

const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const BODIES = { 'mel.onnx': Buffer.from('mel'), 'embed.onnx': Buffer.from('embed') };
const PHRASE = { bytes: Buffer.from('phrase'), sha256: digest(Buffer.from('phrase')) };
const FILES: WakeModelFile[] = Object.entries(BODIES).map(([name, bytes]) => ({
  name,
  url: `https://models.test/${name}`,
  sha256: digest(bytes),
}));

function fakeFetch() {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = Object.entries(BODIES).find(([name]) => url.endsWith(name))?.[1];
    return body ? new Response(new Uint8Array(body)) : new Response('no', { status: 404, statusText: 'Not Found' });
  }) as typeof fetch;
  return { fn, calls };
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'exec-wake-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('downloads every file once into the wake directory, then reuses them', async () => {
  await withDir(async (dir) => {
    const { fn, calls } = fakeFetch();
    const opts = { modelsDir: dir, fetchFn: fn, files: FILES, phrase: PHRASE, env: {} };
    const wake = await ensureWakeModels(opts);
    assert.equal(wake, join(dir, 'wake'));
    assert.deepEqual((await readdir(wake)).sort(), ['embed.onnx', 'hey_exec.onnx', 'mel.onnx']);
    assert.equal(calls.length, 2);
    await ensureWakeModels(opts);
    assert.equal(calls.length, 2, 'already provisioned: no second download');
  });
});

test('a file that does not match its pin is never kept, and the next try downloads again', async () => {
  await withDir(async (dir) => {
    const bad = [{ ...FILES[0]!, sha256: '0'.repeat(64) }];
    await assert.rejects(
      ensureWakeModels({ modelsDir: dir, fetchFn: fakeFetch().fn, files: bad, phrase: PHRASE, env: {} }),
      /expected 0000/,
    );
    assert.deepEqual(await readdir(join(dir, 'wake')), [], 'nothing half-written is left behind');
    const { fn, calls } = fakeFetch();
    await ensureWakeModels({ modelsDir: dir, fetchFn: fn, files: FILES, phrase: PHRASE, env: {} });
    assert.equal(calls.length, 2);
  });
});

test('a damaged cached file is replaced and oversized HTTP responses fail before allocation', async () => {
  await withDir(async (dir) => {
    const { fn } = fakeFetch();
    const opts = { modelsDir: dir, fetchFn: fn, files: FILES, phrase: PHRASE, env: {} };
    const wake = await ensureWakeModels(opts);
    await writeFile(join(wake, 'mel.onnx'), 'damaged');
    await ensureWakeModels(opts);
    assert.equal((await readFile(join(wake, 'mel.onnx'))).toString(), 'mel');

    const hugeFetch = (async () =>
      new Response('x', { headers: { 'content-length': String(MAX_MODEL_BYTES + 1) } })) as typeof fetch;
    await writeFile(join(wake, 'mel.onnx'), 'damaged');
    await assert.rejects(ensureWakeModels({ ...opts, fetchFn: hugeFetch }), /exceeds/);
  });
});

test('a failed download surfaces its reason and says it will be retried', async () => {
  await withDir(async (dir) => {
    await assert.rejects(
      ensureWakeModels({
        modelsDir: dir,
        fetchFn: (async () => new Response('no', { status: 503 })) as typeof fetch,
        files: FILES,
        phrase: PHRASE,
        env: {},
      }),
      /HTTP 503.*wake word model.*downloaded again/,
    );
  });
});

test('the shipped binary classifier matches HEY_EXEC_SHA256 and manifest.json', async () => {
  await withDir(async (dir) => {
    const { fn, calls } = fakeFetch();
    const wake = await ensureWakeModels({ modelsDir: dir, fetchFn: fn, files: [], env: {} });
    const written = await readFile(join(wake, WAKE_PHRASE_FILENAME));
    assert.ok(written.length > 1000 && written.length < 500_000, `unexpected size ${written.length}`);
    assert.equal(digest(written), HEY_EXEC_SHA256);
    assert.equal(calls.length, 0);

    const manifestUrl = new URL('../../engine/wake-up-model/manifest.json', import.meta.url);
    if (existsSync(manifestUrl)) {
      const manifest = JSON.parse(await readFile(manifestUrl, 'utf8')) as { onnx_sha256: string };
      assert.equal(manifest.onnx_sha256, HEY_EXEC_SHA256);
    }
  });
});

test('kill switch disables support and EXEC_WAKE_MODEL_DIR validates directory existence', async () => {
  await withDir(async (dir) => {
    assert.equal(wakeSupported({}), true);
    assert.equal(wakeSupported({ EXEC_OPT_WAKE_WORD: '0' }), false);
    assert.equal(await ensureWakeModels({ env: { EXEC_WAKE_MODEL_DIR: dir } }), dir);
    await assert.rejects(
      ensureWakeModels({ env: { EXEC_WAKE_MODEL_DIR: join(dir, 'missing') } }),
      /not an existing directory/,
    );
    await assert.rejects(ensureWakeModels({ env: {} }), /private storage root/);
  });
});

test('the file names and open() calls agree with the ones the Rust engine loads', async () => {
  const rust = await readFile(new URL('../../engine/execd/src/detect/wake_model.rs', import.meta.url), 'utf8');
  const engineNames = [...rust.matchAll(/pub const \w+_FILE: &str = "([^"]+)";/g)].map((m) => m[1]).sort();
  assert.deepEqual([...WAKE_SHARED_MODELS.map((f) => f.name), WAKE_PHRASE_FILENAME].sort(), engineNames);
  for (const sym of ['MEL_FILE', 'EMBEDDING_FILE', 'PHRASE_FILE']) {
    assert.match(rust, new RegExp(`open\\(${sym},`), `wake_model.rs must open ${sym}`);
  }
});
