import { Buffer } from 'node:buffer';
import { beforeEach, expect, test, vi } from 'vitest';
import { readHarnessArtifactRange } from '../../../../../platform/tauri/harness/artifacts.js';
import type { HarnessArtifactRange } from '../../../../../entities/harness/model/artifacts.js';
import { MAX_OUTPUT_COPY_BYTES, readOutputContent } from '../read-output-content.js';

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({ readHarnessArtifactRange: vi.fn() }));
const read = vi.mocked(readHarnessArtifactRange);
const source = [{ body: null, artifactId: 'saved' }];
const signal = () => new AbortController().signal;
const range = (overrides: Partial<HarnessArtifactRange> = {}): HarnessArtifactRange => ({
  artifactId: 'saved', offset: 0, byteCount: 4, totalBytes: 4, dataBase64: Buffer.from('full').toString('base64'), ...overrides,
});
beforeEach(() => { read.mockReset(); });

test('copies original inline bodies, separators and empty results without artifact reads', async () => {
  const text = '{"id":9007199254740993,"image":"base64 data"}\n';
  await expect(readOutputContent([{ body: text, artifactId: null }, { body: '', artifactId: null }], signal()))
    .resolves.toBe(text + '\n\n');
  expect(read).not.toHaveBeenCalled();
});

test.each([
  ['wrong artifact', { artifactId: 'other' }], ['wrong offset', { offset: 1 }],
  ['wrong byte count', { byteCount: 3 }], ['invalid size', { totalBytes: Number.NaN }],
  ['unexpected EOF', { totalBytes: 10, byteCount: 0, dataBase64: '' }],
  ['size smaller than chunk', { totalBytes: 2 }],
] as const)('never copies incomplete data with %s', async (_name, overrides) => {
  read.mockResolvedValue(range(overrides));
  await expect(readOutputContent(source, signal())).rejects.toThrow(/complete output/);
});

test('detects a changed total size instead of joining two versions of a result', async () => {
  read.mockResolvedValueOnce(range({ totalBytes: 8 })).mockResolvedValueOnce(range({ offset: 4, totalBytes: 9 }));
  await expect(readOutputContent(source, signal())).rejects.toThrow(/complete output/);
  expect(read.mock.calls.map((call) => call[1])).toEqual([0, 4]);
});

test('large clipboard allocations are bounded before reading the remaining result', async () => {
  read.mockResolvedValue(range({ totalBytes: MAX_OUTPUT_COPY_BYTES + 1 }));
  await expect(readOutputContent(source, signal())).rejects.toThrow(/too large to copy/);
  expect(read).toHaveBeenCalledTimes(1);
});

test('a pending range can be cancelled without waiting for its IPC timeout', async () => {
  const controller = new AbortController();
  read.mockImplementation(() => new Promise(() => {}));
  const pending = readOutputContent(source, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

test('zero-byte artifacts are valid complete results', async () => {
  read.mockResolvedValue(range({ byteCount: 0, totalBytes: 0, dataBase64: '' }));
  await expect(readOutputContent(source, signal())).resolves.toBe('');
});
