/** LF-only JSONL stream framing, split out of the child process channel. */

import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

/** A JSONL peer that withholds LF must not make the host retain unlimited data. */
const MAX_UNTERMINATED_LF_RECORD_BYTES = 1_048_576;

/**
 * Split UTF-8 stream data on LF only, accepting CRLF by removing one trailing
 * CR. `StringDecoder` keeps multi-byte characters intact across chunk edges.
 */
export function readLfDelimited(
  stream: Readable,
  onLine: (line: string) => void | Promise<void>,
  onError: (error: unknown) => void = () => undefined,
): void {
  const decoder = new StringDecoder('utf8');
  let buffered = '';
  let chain = Promise.resolve();
  let failed = false;

  const fail = (error: unknown): void => {
    if (failed) return;
    failed = true;
    onError(error);
  };

  const drain = async (chunk: string): Promise<void> => {
    buffered += chunk;
    let delimiter = buffered.indexOf('\n');
    while (delimiter !== -1) {
      const record = buffered.slice(0, delimiter);
      buffered = buffered.slice(delimiter + 1);
      if (Buffer.byteLength(record, 'utf8') > MAX_UNTERMINATED_LF_RECORD_BYTES) {
        throw new Error('native protocol record exceeded its maximum size');
      }
      await onLine(record.endsWith('\r') ? record.slice(0, -1) : record);
      delimiter = buffered.indexOf('\n');
    }
    if (Buffer.byteLength(buffered, 'utf8') > MAX_UNTERMINATED_LF_RECORD_BYTES) {
      throw new Error('native protocol record exceeded its maximum size');
    }
  };

  stream.on('data', (chunk: Buffer | string) => {
    if (failed) return;
    stream.pause();
    chain = chain
      .then(() => drain(decoder.write(chunk)))
      .then(() => {
        if (!failed) stream.resume();
      })
      .catch(fail);
  });
  stream.on('end', () => {
    if (failed) return;
    chain = chain
      .then(async () => {
        const tail = `${decoder.end()}${buffered}`;
        // A well-formed JSONL peer always sends LF. Reporting a final diagnostic
        // fragment is still better than silently throwing it away when a process
        // exits immediately after writing it.
        if (tail !== '') await onLine(tail.endsWith('\r') ? tail.slice(0, -1) : tail);
      })
      .catch(fail);
  });
}
