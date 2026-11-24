/**
 * Model provisioning - puts the perception ONNX files where exec-audiod can load them.
 *
 * The engine needs a Silero VAD model on disk; this module makes
 * the app-private models directory exists and is populated, then hands back the absolute path
 * for the engine `config` message (`silero_model`).
 * Data flow: `ensureModels() → download-if-missing → private models directory →
 * paths → EngineClient.config({silero_model})`.
 *
 * Sources (checked in this order, per model):
 * 1. Already cached in the models directory and matching the pinned SHA-256 → reuse as-is.
 * 2. Download from the pinned commit of the snakers4/silero-vad GitHub repo. The bytes must match
 *    the pinned SHA-256 before they replace anything, so a moved branch, a truncated download or a
 *    saved error page can never become the detector the engine loads.
 *
 * Node stdlib only (fs/path/os + global fetch) — this must run before any
 * dependency has a reason to exist.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Where the Silero VAD ONNX model is downloaded from (~2.2 MB). The URL names a commit, not a
 * branch: `master` moved from v5 to v6 under installed apps once already.
 */
export const SILERO_VAD_URL =
  'https://raw.githubusercontent.com/snakers4/silero-vad/bfdc0193023f121ea5b3cc7b176dbed570a68a59/src/silero_vad/data/silero_vad.onnx';

/** SHA-256 of the exact model file the detector was qualified against (Silero VAD v6.2). */
export const SILERO_VAD_SHA256 = '1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3';

/** File name inside the models directory (exec-audiod looks it up by name too). */
export const SILERO_FILENAME = 'silero_vad.onnx';
export const MAX_MODEL_BYTES = 16 * 1024 * 1024;

/** Absolute paths to the provisioned model files, for the engine config. */
export interface ModelPaths {
  /** Silero VAD v5 model (config key `silero_model`). */
  sileroModel: string;
}

/** Injection points so tests never touch the network or the real home dir. */
export interface EnsureModelsOptions {
  /** Target directory. Default: `$EXEC_PRIVATE_ROOT/models`. */
  modelsDir?: string;
  /** HTTP fetch. Default: the global fetch (Node ≥ 18 builtin). */
  fetchFn?: typeof fetch;
  /** Digest the model must have. Default: the pinned Silero digest; tests pass their own. */
  expectedSha256?: string;
}

/**
 * Ensure required perception models exist locally and return their absolute
 * path. Idempotent and cheap when already provisioned (one stat call);
 * downloads happen at most once. Throws with a descriptive
 * message when a model can neither be found nor fetched — callers should
 * surface that and run voice without perception rather than crash.
 */
export async function ensureModels(opts: EnsureModelsOptions = {}): Promise<ModelPaths> {
  const privateRoot = process.env.EXEC_PRIVATE_ROOT;
  const dir = opts.modelsDir ?? (privateRoot ? join(privateRoot, 'models') : null);
  if (!dir) throw new Error('the Exec private storage root is unavailable');
  const fetchFn = opts.fetchFn ?? fetch;
  const expected = opts.expectedSha256 ?? SILERO_VAD_SHA256;
  await mkdir(dir, { recursive: true });

  const sileroModel = join(dir, SILERO_FILENAME);
  if (!(await hasDigest(sileroModel, expected))) {
    await download(fetchFn, SILERO_VAD_URL, sileroModel, expected);
  }

  return { sileroModel };
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** True when `path` exists and is exactly the pinned model. */
export async function hasDigest(path: string, expected: string): Promise<boolean> {
  try {
    return sha256(await readFile(path)) === expected;
  } catch {
    return false; // missing (or unreadable - either way, re-provision)
  }
}

/**
 * Every provisioning failure is retryable: nothing is cached on failure, so the next voice start
 * simply tries again. The suffix tells the person (and the log reader) exactly that.
 */
const RETRY_NOTE = 'The voice detector model is missing or damaged; it will be downloaded again the next time voice starts.';

/** Fetch `url` to `dest` atomically (temp file + rename), only if it is the pinned model. */
export async function download(
  fetchFn: typeof fetch,
  url: string,
  dest: string,
  expected: string,
  retryNote: string = RETRY_NOTE,
): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw new Error(`downloading ${url}: ${err instanceof Error ? err.message : String(err)}. ${retryNote}`, {
      cause: err,
    });
  }
  if (!res.ok) {
    throw new Error(`downloading ${url}: HTTP ${res.status} ${res.statusText}. ${retryNote}`);
  }
  const bytes = await readBoundedBody(res, url, retryNote);
  const actual = sha256(bytes);
  if (actual !== expected) {
    throw new Error(
      `downloading ${url}: got ${bytes.length} bytes with SHA-256 ${actual}, expected ${expected}. ${retryNote}`,
    );
  }
  const tempPath = `${dest}.${process.pid}.${randomUUID()}.tmp`;
  let handle: FileHandle | undefined;
  try {
    handle = await open(tempPath, 'wx');
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, dest);
  } catch (err) {
    await handle?.close().catch(() => undefined);
    await unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

async function readBoundedBody(res: Response, url: string, retryNote: string): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_MODEL_BYTES) {
    throw new Error(`downloading ${url}: ${declared} bytes exceeds ${MAX_MODEL_BYTES} limit. ${retryNote}`);
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.byteLength;
    if (total > MAX_MODEL_BYTES) {
      throw new Error(`downloading ${url}: response exceeds ${MAX_MODEL_BYTES} byte limit. ${retryNote}`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
