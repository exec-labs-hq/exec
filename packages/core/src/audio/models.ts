/**
 * Model provisioning — puts the perception ONNX files where execd can load them.
 *
 * The engine's Phase 5 perception (Silero VAD + Smart Turn v3) needs two
 * model files on disk; this module makes `~/.exec/models` exist and be
 * populated, then hands back absolute paths for the engine `config`
 * message (`silero_model` / `smart_turn_model` keys). Without it, a fresh
 * install would have no VAD and no turn detection — voice input would
 * never end a turn.
 * Data flow: `ensureModels() → download-if-missing → ~/.exec/models →
 * paths → EngineClient.config({silero_model, smart_turn_model})`.
 *
 * Sources (checked in this order, per model):
 * 1. Already cached in the models directory → reuse as-is.
 * 2. Download. Silero v5 comes from the snakers4/silero-vad GitHub repo
 *    (raw file, the same one pipecat bundles). Smart Turn v3.2 comes from
 *    the pipecat-ai/smart-turn-v3 HuggingFace repo — the exact artifact
 *    pipecat ships inside its wheel; the resolve URL below is that file.
 *
 * Node stdlib only (fs/path/os + global fetch) — this must run before any
 * dependency has a reason to exist.
 */

import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the Silero VAD v5 ONNX model is downloaded from (~2.2 MB). */
export const SILERO_VAD_URL =
  'https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx';

/** Where the Smart Turn v3.2 CPU ONNX model is downloaded from (~8.3 MB). */
export const SMART_TURN_URL =
  'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx';

/** File names inside the models directory (execd looks these up by name too). */
export const SILERO_FILENAME = 'silero_vad.onnx';
export const SMART_TURN_FILENAME = 'smart-turn-v3.2-cpu.onnx';

/**
 * Sanity floor for a "real" model file, in bytes. Catches truncated
 * downloads and HTML error pages saved as .onnx (the smallest real file,
 * Silero, is ~2.2 MB).
 */
const MIN_MODEL_BYTES = 1_000_000;

/** Absolute paths to the provisioned model files, for the engine config. */
export interface ModelPaths {
  /** Silero VAD v5 model (config key `silero_model`). */
  sileroModel: string;
  /** Smart Turn v3.2 model (config key `smart_turn_model`). */
  smartTurnModel: string;
}

/** Injection points so tests never touch the network or the real home dir. */
export interface EnsureModelsOptions {
  /** Target directory. Default: `~/.exec/models`. */
  modelsDir?: string;
  /** HTTP fetch. Default: the global fetch (Node ≥ 18 builtin). */
  fetchFn?: typeof fetch;
}

/**
 * Ensure both perception models exist locally and return their absolute
 * paths. Idempotent and cheap when already provisioned (two stat calls);
 * downloads happen at most once per file. Throws with a descriptive
 * message when a model can neither be found nor fetched — callers should
 * surface that and run voice without perception rather than crash.
 */
export async function ensureModels(opts: EnsureModelsOptions = {}): Promise<ModelPaths> {
  const dir = opts.modelsDir ?? join(homedir(), '.exec', 'models');
  const fetchFn = opts.fetchFn ?? fetch;
  await mkdir(dir, { recursive: true });

  const sileroModel = join(dir, SILERO_FILENAME);
  if (!(await isPlausibleModel(sileroModel))) {
    await download(fetchFn, SILERO_VAD_URL, sileroModel);
  }

  const smartTurnModel = join(dir, SMART_TURN_FILENAME);
  if (!(await isPlausibleModel(smartTurnModel))) {
    await download(fetchFn, SMART_TURN_URL, smartTurnModel);
  }

  return { sileroModel, smartTurnModel };
}

/** True when `path` exists and is large enough to be a real model file. */
async function isPlausibleModel(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size >= MIN_MODEL_BYTES;
  } catch {
    return false; // missing (or unreadable — either way, re-provision)
  }
}

/** Fetch `url` to `dest` atomically (temp file + rename), with size check. */
async function download(fetchFn: typeof fetch, url: string, dest: string): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw new Error(`downloading ${url}: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  if (!res.ok) {
    throw new Error(`downloading ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < MIN_MODEL_BYTES) {
    throw new Error(
      `downloading ${url}: got ${bytes.length} bytes, expected a model of ≥ ${MIN_MODEL_BYTES}`,
    );
  }
  await writeFile(`${dest}.tmp`, bytes);
  await rename(`${dest}.tmp`, dest);
}
