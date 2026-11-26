import { afterEach, expect, test, vi } from 'vitest';
import type { DocumentSource } from '../../../entities/workspace/model/documents.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview preserves opaque document capability behavior without native calls', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const { closeDocument, documentUrl, openDocument } = await import('../documents.js');

  await expect(openDocument('/workspace/design.unknown')).resolves.toEqual({
    capabilityId: 'mock',
    name: 'design.unknown',
    size: 0,
    format: { kind: 'unknown', extension: 'unknown' },
    viewerKind: 'unsupported',
    sizeLimit: 0,
  });
  expect(documentUrl('opaque-capability')).toBe('exec-doc://opaque-capability');
  await closeDocument('opaque-capability');

  expect(debug).toHaveBeenCalledWith('[ui-dev] command skipped in browser preview', { command: 'close_document' });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native document calls preserve capability-only wire payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const source: DocumentSource = {
    capabilityId: 'opaque-capability',
    name: 'design.pdf',
    size: 100,
    format: { kind: 'pdf' },
    viewerKind: 'pdf',
    sizeLimit: 1_000,
  };
  mocks.invokeFinite.mockResolvedValueOnce(source).mockResolvedValueOnce(undefined);
  const { closeDocument, openDocument } = await import('../documents.js');

  await expect(openDocument('/workspace/design.pdf')).resolves.toBe(source);
  await expect(closeDocument('opaque-capability')).resolves.toBeUndefined();
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['open_document', { path: '/workspace/design.pdf' }],
    ['close_document', { capability_id: 'opaque-capability' }],
  ]);
});

test('a personal chat file is opened by identity with an empty path', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({ capabilityId: 'opaque-capability' });
  const { openDocument } = await import('../documents.js');

  await openDocument('', undefined, { thread_id: 'thread', resource_id: 'file_1' });
  expect(mocks.invokeFinite).toHaveBeenCalledExactlyOnceWith('open_document', {
    path: '',
    personal: { thread_id: 'thread', resource_id: 'file_1', claim: null },
  });
});
