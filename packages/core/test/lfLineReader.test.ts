import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  MAX_LF_RECORD_BYTES,
  readLfDelimited,
} from '../src/harness-host/transport/lfLineReader.js';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture() {
  const stream = new PassThrough();
  const lines: string[] = [];
  const errors: unknown[] = [];
  readLfDelimited(
    stream,
    (line) => {
      lines.push(line);
    },
    (error) => {
      errors.push(error);
    },
  );
  return { stream, lines, errors };
}

test('fragmented UTF-8, CRLF, empty records, and EOF preserve byte order', async () => {
  const f = fixture();
  for (const byte of Buffer.from('€🙂\r\n\nlast')) f.stream.write(Buffer.from([byte]));
  f.stream.end();
  await turn();
  assert.deepEqual(f.lines, ['€🙂', '', 'last']);
  assert.deepEqual(f.errors, []);
});

test('an incomplete UTF-8 character at EOF follows the buffered text', async () => {
  const f = fixture();
  f.stream.end(Buffer.from([0x61, 0x62, 0xe2]));
  await turn();
  assert.deepEqual(f.lines, ['ab�']);
});

test('oversized multibyte records fail before LF or EOF', async () => {
  const f = fixture();
  f.stream.write('€'.repeat(Math.floor(MAX_LF_RECORD_BYTES / 3) + 1));
  await turn();
  assert.equal(f.errors.length, 1);
  assert.deepEqual(f.lines, []);
  f.stream.destroy();
});

test('EOF cannot deliver a multibyte record above the byte limit', async () => {
  const f = fixture();
  f.stream.end('€'.repeat(Math.floor(MAX_LF_RECORD_BYTES / 3) + 1));
  await turn();
  assert.equal(f.errors.length, 1);
  assert.deepEqual(f.lines, []);
  f.stream.destroy();
});

test('a record exactly at the limit is accepted across many chunks', async () => {
  const f = fixture();
  const chunk = Buffer.alloc(16 * 1024, 0x78);
  for (let offset = 0; offset < MAX_LF_RECORD_BYTES; offset += chunk.length) f.stream.write(chunk);
  f.stream.end('\nnext\n');
  await turn();
  assert.deepEqual(
    f.lines.map((line) => line.length),
    [MAX_LF_RECORD_BYTES, 4],
  );
  assert.deepEqual(f.errors, []);
});

test('a backpressured handler holds later chunks until it completes', async () => {
  const stream = new PassThrough();
  const lines: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  readLfDelimited(stream, async (line) => {
    lines.push(line);
    if (line === 'first') await gate;
  });
  stream.write('first\n');
  stream.end('second\n');
  await turn();
  assert.deepEqual(lines, ['first']);
  release();
  await turn();
  assert.deepEqual(lines, ['first', 'second']);
});
