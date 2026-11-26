import { chmodSync, createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { LogSink } from './logger.js';

/** Daily files kept per service, matching the Rust adapter. */
const RETAINED_FILES = 7;
/** A stalled disk drops lines instead of growing memory without bound. */
const MAX_BUFFERED_BYTES = 1 << 20;

export interface ClosableSink extends LogSink {
  close(): Promise<void>;
}

export const stderrSink: LogSink = { write: (line) => void process.stderr.write(line) };

export function multiSink(...sinks: readonly LogSink[]): LogSink {
  return { write: (line) => sinks.forEach((sink) => sink.write(line)) };
}

/**
 * Appends to `exec-<service>.<YYYY-MM-DD>.log`, rolling at UTC midnight. Every
 * failure is swallowed: an unwritable directory degrades to no file logging.
 */
export function fileSink(directory: string, service: string, now: () => Date = () => new Date()): ClosableSink {
  let stream: WriteStream | undefined;
  let day = '';
  let failedDay = '';
  const prefix = `exec-${service}.`;

  const open = (today: string): void => {
    stream?.end();
    stream = undefined;
    day = today;
    let created: string | undefined;
    try {
      // Synchronous and once per day: the stream below needs the directory now.
      created = mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch {
      failedDay = today;
      return;
    }
    if (created !== undefined) {
      try {
        // Only a directory this logger created is tightened; an existing one
        // (shared or tool-managed) keeps its owner's permissions.
        chmodSync(directory, 0o700);
      } catch {
        // Best-effort.
      }
    }
    const path = join(directory, `${prefix}${today}.log`);
    const currentStream = createWriteStream(path, { flags: 'a', mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // Tightened again on open below if the file did not exist yet.
    }
    currentStream.on('open', () => {
      try {
        chmodSync(path, 0o600);
      } catch {
        // Best-effort permission tightening.
      }
    });
    currentStream.on('error', () => {
      if (stream === currentStream) {
        stream = undefined;
        failedDay = today;
      }
    });
    stream = currentStream;
    void expire(directory, prefix, today).catch(() => undefined);
  };

  return {
    write(line) {
      const today = now().toISOString().slice(0, 10);
      if (today === failedDay) return;
      if (today !== day) open(today);
      if (stream && stream.writableLength < MAX_BUFFERED_BYTES) stream.write(line);
    },
    close: () =>
      new Promise<void>((resolve) => {
        if (!stream) return resolve();
        stream.end(resolve);
        stream = undefined;
      }),
  };
}

async function expire(directory: string, prefix: string, today: string): Promise<void> {
  const others = (await readdir(directory))
    .filter((name) => name.startsWith(prefix) && name.endsWith('.log') && name !== `${prefix}${today}.log`)
    .sort();
  // Names sort by date. Today's file counts toward the cap, so keep N-1 others.
  const expired = others.slice(0, Math.max(0, others.length - (RETAINED_FILES - 1)));
  await Promise.all(expired.map((name) => rm(join(directory, name), { force: true })));
}
