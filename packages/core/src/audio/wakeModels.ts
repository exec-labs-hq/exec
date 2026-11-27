/**
 * Wake phrase model provisioning - puts the "Hey Exec" ONNX files where exec-audiod can load them.
 *
 * Three files in one directory, each pinned by SHA-256 and written atomically: the shared mel and
 * embedding networks (downloaded once), and the shipped `hey_exec.onnx` phrase classifier read as a
 * binary file on demand (zero base64 cold-boot cost).
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { download, hasDigest } from './models.js';

export interface WakeModelFile {
  name: string;
  url: string;
  sha256: string;
}

const OPENWAKEWORD = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1';

export const WAKE_SHARED_MODELS: readonly WakeModelFile[] = [
  {
    name: 'melspectrogram.onnx',
    url: `${OPENWAKEWORD}/melspectrogram.onnx`,
    sha256: 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f',
  },
  {
    name: 'embedding_model.onnx',
    url: `${OPENWAKEWORD}/embedding_model.onnx`,
    sha256: '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f',
  },
];

export const WAKE_PHRASE_FILENAME = 'hey_exec.onnx';

/** SHA-256 of `packages/engine/wake-up-model/hey_exec.onnx` (verified against `manifest.json`). */
export const HEY_EXEC_SHA256 = '56ca0cf4ff7670c62cb227b0c65e6cd00cd63f769e4b4b04984f013ccdf3096e';

const RETRY_NOTE =
  'The wake word model is missing or damaged; it will be downloaded again the next time it is turned on.';

export function wakeSupported(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EXEC_OPT_WAKE_WORD !== '0';
}

export interface EnsureWakeModelsOptions {
  modelsDir?: string;
  fetchFn?: typeof fetch;
  files?: readonly WakeModelFile[];
  phrase?: { bytes: Buffer; sha256: string };
  env?: NodeJS.ProcessEnv;
}

export async function ensureWakeModels(opts: EnsureWakeModelsOptions = {}): Promise<string> {
  const env = opts.env ?? process.env;
  if (env.EXEC_WAKE_MODEL_DIR) {
    const info = await stat(env.EXEC_WAKE_MODEL_DIR).catch(() => null);
    if (!info?.isDirectory()) {
      throw new Error(`EXEC_WAKE_MODEL_DIR is not an existing directory: ${env.EXEC_WAKE_MODEL_DIR}`);
    }
    return env.EXEC_WAKE_MODEL_DIR;
  }
  const root = opts.modelsDir ?? (env.EXEC_PRIVATE_ROOT ? join(env.EXEC_PRIVATE_ROOT, 'models') : null);
  if (!root) throw new Error('the Exec private storage root is unavailable');
  const dir = join(root, 'wake');
  await mkdir(dir, { recursive: true });
  const fetchFn = opts.fetchFn ?? fetch;
  for (const file of opts.files ?? WAKE_SHARED_MODELS) {
    const path = join(dir, file.name);
    if (!(await hasDigest(path, file.sha256))) await download(fetchFn, file.url, path, file.sha256, RETRY_NOTE);
  }
  const phrase = opts.phrase ?? (await shippedPhrase());
  const phrasePath = join(dir, WAKE_PHRASE_FILENAME);
  if (!(await hasDigest(phrasePath, phrase.sha256))) await writeAtomic(phrasePath, phrase.bytes);
  return dir;
}

async function shippedPhrase(): Promise<{ bytes: Buffer; sha256: string }> {
  const candidates = [
    new URL('./hey_exec.onnx', import.meta.url),
    new URL('../../../engine/wake-up-model/hey_exec.onnx', import.meta.url),
  ];
  for (const url of candidates) {
    const bytes = await readFile(url).catch(() => null);
    if (!bytes) continue;
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== HEY_EXEC_SHA256) {
      throw new Error(`shipped hey_exec.onnx digest mismatch: got ${actual}, expected ${HEY_EXEC_SHA256}`);
    }
    return { bytes, sha256: HEY_EXEC_SHA256 };
  }
  throw new Error('shipped hey_exec.onnx asset was not found');
}

async function writeAtomic(path: string, bytes: Buffer): Promise<void> {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, path);
  } catch (err) {
    await unlink(temp).catch(() => undefined);
    throw err;
  }
}
