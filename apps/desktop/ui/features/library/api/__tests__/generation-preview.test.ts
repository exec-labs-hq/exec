import { afterEach, expect, test, vi } from 'vitest';
import { generationPreview } from '../generation-preview.js';

const native = vi.hoisted(() => ({ openDocument: vi.fn(), closeDocument: vi.fn() }));
vi.mock('../../../../platform/tauri/documents.js', () => ({
  ...native, documentUrl: (id: string) => `exec-doc://${id}`,
}));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });
const identity = { repository_id: 'repo', thread_id: 'thread', generation_id: 'generated' };

test('reads authorized media bytes and releases its exact-file capability', async () => {
  native.openDocument.mockResolvedValue({ capabilityId: 'cap', size: 4 });
  native.closeDocument.mockResolvedValue(undefined);
  const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4]), {
    status: 206, headers: { 'Content-Range': 'bytes 0-3/4' },
  }));
  vi.stubGlobal('fetch', fetcher);
  const blob = await generationPreview('/private/media.wav', identity, 'audio/wav', new AbortController().signal);
  expect(blob.type).toBe('audio/wav');
  expect(blob.size).toBe(4);
  expect(native.openDocument).toHaveBeenCalledWith('/private/media.wav', identity);
  expect(fetcher.mock.calls[0]?.[0]).toBe('exec-doc://cap');
  expect(native.closeDocument).toHaveBeenCalledWith('cap');
});

test('refuses oversized or mismatched responses and still releases the capability', async () => {
  native.closeDocument.mockResolvedValue(undefined);
  native.openDocument.mockResolvedValueOnce({ capabilityId: 'large', size: 33 * 1024 * 1024 });
  await expect(generationPreview('/file', identity, 'video/mp4', new AbortController().signal)).rejects.toThrow('too large');
  expect(native.closeDocument).toHaveBeenCalledWith('large');
  native.openDocument.mockResolvedValueOnce({ capabilityId: 'bad', size: 4 });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad', { status: 200 })));
  await expect(generationPreview('/file', identity, 'image/png', new AbortController().signal)).rejects.toThrow('could not be loaded');
  expect(native.closeDocument).toHaveBeenCalledWith('bad');
});

test('an already-cancelled request never opens a capability', async () => {
  const abort = new AbortController(); abort.abort();
  await expect(generationPreview('/file', identity, 'image/png', abort.signal)).rejects.toBeDefined();
  expect(native.openDocument).not.toHaveBeenCalled();
});

test('bounds concurrent opens and retires queued cancelled requests', async () => {
  const resolvers: Array<(value: { capabilityId: string; size: number }) => void> = [];
  native.openDocument.mockImplementation(() => new Promise(resolve => resolvers.push(resolve)));
  native.closeDocument.mockResolvedValue(undefined);
  const queued = new AbortController();
  const running = Array.from({ length: 3 }, () => generationPreview('/file', identity, 'image/png', new AbortController().signal));
  const fourth = generationPreview('/queued', identity, 'image/png', queued.signal);
  await Promise.resolve();
  expect(native.openDocument).toHaveBeenCalledTimes(3);
  queued.abort();
  await expect(fourth).rejects.toBeDefined();
  resolvers.forEach((resolve, index) => resolve({ capabilityId: `cap-${index}`, size: 0 }));
  await Promise.all(running);
  expect(native.openDocument).toHaveBeenCalledTimes(3);
  expect(native.closeDocument).toHaveBeenCalledTimes(3);
});
