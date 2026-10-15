import { readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ProjectDoc } from '@exec-studio/sync';
import { canonicalJSON } from './canonical';
import { atomicWrite, MAX_LOG_BYTES, readText, removeFile, safePath, writeOnce } from './files';
import { populateRecords } from './read';
import { jsonRecord } from './schema';
import { sortedRecords } from './serialize';

/**
 * Image generation history lives in the canvas's Exec folder, `.exec/design/<slug>/`, apart from its
 * content:
 * - `generations/<id>.json`: one finished record per file, created once and never edited, so histories
 *   from different people merge in git without conflicts. Meant to be committed.
 * - `local/pending.jsonl`: records still generating on this machine. Never committed, like the rest of
 *   `local/`.
 * The folder is named by slug and can outlive its canvas, so every file names its canvas and files for
 * another canvas are ignored. History never stops a canvas opening: an unreadable file is skipped alone.
 */
export const GENERATIONS_DIR = 'generations';
export const PENDING_FILE = 'local/pending.jsonl';
const RECORD_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;
/** Bounds one load; a canvas never keeps more image requests than this. */
const MAX_RECORDS = 10_000;

type GenerationRecord = Record<string, unknown>;

/** Matches the host: a pending or running request can still change, any other state is final. */
const isFinished = (state: unknown) => state !== 'pending' && state !== 'running';

/**
 * Saves each finished record not yet on disk, then replaces this machine's pending records. With none
 * pending, the pending file is removed, so a canvas without open requests has no `local/` history.
 */
export async function writeGenerations(wiringDir: string, project: ProjectDoc): Promise<void> {
  const canvas = project.meta.get('id');
  const saved = new Set(await recordFiles(wiringDir));
  const pending: GenerationRecord[] = [];
  for (const record of sortedRecords(project.generations)) {
    if (!isFinished(record.state)) {
      pending.push(record);
      continue;
    }
    const file = recordFile(record.id);
    if (saved.has(file)) continue;
    const text = canonicalJSON({ canvas, generation: record }) + '\n';
    if (Buffer.byteLength(text) > MAX_RECORD_BYTES) throw new Error('Project file exceeds its size limit');
    await writeOnce(wiringDir, `${GENERATIONS_DIR}/${file}`, text);
  }
  if (!pending.length) return removeFile(wiringDir, PENDING_FILE);
  const text = [{ t: 'canvas', id: canvas }, ...pending].map((record) => canonicalJSON(record)).join('\n') + '\n';
  if (Buffer.byteLength(text) > MAX_LOG_BYTES) throw new Error('Project file exceeds its size limit');
  await atomicWrite(wiringDir, PENDING_FILE, text);
}

/**
 * Adds the records saved for `project`, which was just read from its content and so holds none. A finished
 * record wins over a pending copy of the same request. Never throws.
 */
export async function readGenerations(wiringDir: string, project: ProjectDoc): Promise<void> {
  const canvas = project.meta.get('id');
  const records = new Map<string, GenerationRecord>();
  const files = await recordFiles(wiringDir).catch(() => []);
  for (const file of files.sort().slice(0, MAX_RECORDS)) {
    const record = await finishedRecord(wiringDir, file, canvas);
    if (record) records.set(String(record.id), record);
  }
  for (const record of await pendingRecords(wiringDir, canvas)) {
    if (!records.has(String(record.id))) records.set(String(record.id), record);
  }
  for (const record of records.values()) {
    try {
      populateRecords(project.generations, [record]);
    } catch {
      // An undecodable record is skipped alone.
    }
  }
}

/** Adds the `source` records `target` lacks, and lets a finished `source` record replace an open one. */
export function mergeGenerations(target: ProjectDoc, source: ProjectDoc): void {
  for (const [id, record] of source.generations) {
    const current = target.generations.get(id);
    if (!current || (!isFinished(current.get('state')) && isFinished(record.get('state')))) {
      target.generations.set(id, record.clone());
    }
  }
}

function recordFile(id: unknown): string {
  if (typeof id !== 'string' || !RECORD_ID.test(id)) throw new Error('Invalid generation record id');
  return `${id}.json`;
}

/** The ordinary record files in `generations/`; none when the folder is missing. */
async function recordFiles(wiringDir: string): Promise<string[]> {
  const probe = await safePath(wiringDir, `${GENERATIONS_DIR}/.entries`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!probe) return [];
  return (await readdir(dirname(probe), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && RECORD_ID.test(entry.name.slice(0, -5)))
    .map((entry) => entry.name);
}

async function finishedRecord(wiringDir: string, file: string, canvas: unknown): Promise<GenerationRecord | undefined> {
  try {
    const envelope = jsonRecord((await readText(wiringDir, `${GENERATIONS_DIR}/${file}`, MAX_RECORD_BYTES))!);
    const record = envelope.generation as GenerationRecord;
    const valid = envelope.canvas === canvas && typeof record === 'object' && record !== null &&
      !Array.isArray(record) && `${String(record.id)}.json` === file && isFinished(record.state);
    return valid ? record : undefined;
  } catch {
    return undefined;
  }
}

async function pendingRecords(wiringDir: string, canvas: unknown): Promise<GenerationRecord[]> {
  try {
    const text = await readText(wiringDir, PENDING_FILE, MAX_LOG_BYTES, true);
    const [owner, ...records] = text?.split('\n').filter((line) => line.trim()) ?? [];
    if (owner === undefined) return [];
    const header = jsonRecord(owner);
    if (header.t !== 'canvas' || header.id !== canvas) return [];
    return records.map(jsonRecord);
  } catch {
    return [];
  }
}
