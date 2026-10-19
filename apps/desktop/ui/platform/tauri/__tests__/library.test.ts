import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

test('generation inventory uses owned repository and checkout identifiers without renderer paths', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  const response = { generations: [{ id: 'draft:cp_1:hash', name: 'hash.png', path: '/private/draft/media/hash.png',
    relativePath: 'canvases/hero/media/hash.png', updatedAt: 4, draft: true, canvasId: 'cp_1', threadId: 'thread' }],
    truncated: false, unavailable: false };
  native.invoke.mockResolvedValue(response);
  const { listLibraryGenerations } = await import('../library.js');
  await expect(listLibraryGenerations({ repositoryId: 'repo', threadId: 'thread' })).resolves.toEqual(response);
  expect(native.invoke).toHaveBeenCalledExactlyOnceWith('library_list_generations', {
    repository_id: 'repo', thread_id: 'thread',
  });
});

test('browser preview has no filesystem authority', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { listLibraryGenerations } = await import('../library.js');
  await expect(listLibraryGenerations({ repositoryId: 'repo' })).resolves.toEqual({
    generations: [], truncated: false, unavailable: false,
  });
  expect(native.invoke).not.toHaveBeenCalled();
});
