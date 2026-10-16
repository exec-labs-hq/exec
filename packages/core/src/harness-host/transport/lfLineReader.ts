/** LF-only JSONL stream framing, split out of the child process channel. */

import type { Readable } from 'node:stream';

/**
 * A JSONL peer that withholds LF must not make the host retain unlimited data.
 *
 * The bound is a memory guard, not a protocol limit. Codex echoes tool
 * arguments and results in single records, so an agent writing a large artifact
 * or typing a large field legitimately exceeds 1 MiB. The old 1 MiB bound
 * killed that live session. 64 MiB keeps one record well within host memory.
 */
export const MAX_LF_RECORD_BYTES = 64 * 1_048_576;

/**
 * Split UTF-8 stream data on LF only, accepting CRLF by removing one trailing
 * CR. Bytes are decoded once per record, preserving characters across chunks.
 */
export function readLfDelimited(
  stream: Readable,
  onLine: (line: string) => void | Promise<void>,
  onError: (error: unknown) => void = () => undefined,
): void {
  let buffered = Buffer.alloc(0);
  let bufferedBytes = 0;
  let chain = Promise.resolve();
  let failed = false;

  const fail = (error: unknown): void => {
    if (failed) return;
    failed = true;
    buffered = Buffer.alloc(0);
    bufferedBytes = 0;
    onError(error);
  };

  const append = (part: Buffer): void => {
    const required = bufferedBytes + part.length;
    if (required > MAX_LF_RECORD_BYTES) {
      throw new Error('native protocol record exceeded its maximum size');
    }
    if (required > buffered.length) {
      // Geometric growth bounds both copying work and retained chunk metadata.
      const capacity = Math.min(MAX_LF_RECORD_BYTES, Math.max(4096, buffered.length * 2, required));
      const grown = Buffer.allocUnsafe(capacity);
      buffered.copy(grown, 0, 0, bufferedBytes);
      buffered = grown;
    }
    part.copy(buffered, bufferedBytes);
    bufferedBytes = required;
  };

  const take = (): string => {
    const record = buffered.toString('utf8', 0, bufferedBytes);
    buffered = Buffer.alloc(0);
    bufferedBytes = 0;
    return record.endsWith('\r') ? record.slice(0, -1) : record;
  };

  const drain = async (chunk: Buffer): Promise<void> => {
    if (failed) return;
    let start = 0;
    let delimiter = chunk.indexOf(0x0a);
    while (delimiter !== -1) {
      append(chunk.subarray(start, delimiter));
      await onLine(take());
      start = delimiter + 1;
      delimiter = chunk.indexOf(0x0a, start);
    }
    append(chunk.subarray(start));
  };

  stream.on('data', (chunk: Buffer | string) => {
    if (failed) return;
    stream.pause();
    chain = chain
      .then(() => drain(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk))
      .then(() => {
        if (!failed) stream.resume();
      })
      .catch(fail);
  });
  stream.on('end', () => {
    if (failed) return;
    chain = chain
      .then(async () => {
        // A well-formed JSONL peer always sends LF. Reporting a final diagnostic
        // fragment is still better than silently throwing it away when a process
        // exits immediately after writing it.
        if (!failed && bufferedBytes > 0) await onLine(take());
      })
      .catch(fail);
  });
}
