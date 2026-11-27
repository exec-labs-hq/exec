import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { WireSample } from './aggregator.js';
import { MAX_BATCH_SAMPLES } from './catalog.generated.js';

/** The desktop refuses spool files above 64 KiB, so batches stay within 48 KiB UTF-8 and 256 samples. */
const MAX_FILE_BYTES = 48 * 1024;

/**
 * Where Exec keeps metrics state. Mirrors the Rust adapter
 * (`exec-runtime-metrics`) so each process resolves the same directory on its
 * own and no spawn site has to pass it down.
 */
export function defaultMetricsDirectory(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string | undefined {
  if (env.EXEC_METRICS_DIR) return env.EXEC_METRICS_DIR;
  if (!home) return undefined;
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Exec', 'Metrics');
  return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'exec', 'metrics');
}

/** Whether the person or the environment has turned usage data off. */
export function collectionAllowed(directory: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DO_NOT_TRACK === '1' || env.EXEC_METRICS === '0') return false;
  return !existsSync(join(directory, 'disabled'));
}

/** Splits samples into batches whose JSON stays under the spool file limit. */
export function chunk(samples: readonly WireSample[]): WireSample[][] {
  const chunks: WireSample[][] = [];
  let current: WireSample[] = [];
  let size = 32;
  for (const sample of samples) {
    const bytes = Buffer.byteLength(JSON.stringify(sample), 'utf8') + 1;
    if (current.length > 0 && (current.length >= MAX_BATCH_SAMPLES || size + bytes > MAX_FILE_BYTES)) {
      chunks.push(current);
      current = [];
      size = 32;
    }
    current.push(sample);
    size += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Writes one complete spool file. It appears under its final name only when
 * fully written, so the desktop never reads a partial one. Throws on I/O
 * failure; the caller treats that as a dropped interval.
 */
export function writeSpoolFile(directory: string, name: string, samples: readonly WireSample[]): void {
  const spool = join(directory, 'spool');
  mkdirSync(spool, { recursive: true, mode: 0o700 });
  const temporary = join(spool, `${name}.tmp`);
  const payload = Buffer.from(JSON.stringify({ v: 1, samples }), 'utf8');
  let fd: number | undefined;
  try {
    fd = openSync(temporary, 'w', 0o600);
    let offset = 0;
    while (offset < payload.length) {
      offset += writeSync(fd, payload, offset, payload.length - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, join(spool, `${name}.json`));
    const dirFd = openSync(spool, 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
    rmSync(temporary, { force: true });
    throw error;
  }
}
