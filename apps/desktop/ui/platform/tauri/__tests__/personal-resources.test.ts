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

const claim = { workerId: 'w1', generation: 2, reportRevision: 3 };

test('list, open and save send only opaque ids and the exact claim', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  native.invoke.mockResolvedValue({});
  const api = await import('../personal-resources.js');
  await api.listPersonalResources('thread-1');
  await api.listPersonalResources('thread-1', { cursor: 'p64', limit: 10 });
  await api.openPersonalResource({ threadId: 'thread-1', resourceId: 'art_1' });
  await api.openPersonalResource({ threadId: 'thread-1', resourceId: 'file_1', claim });
  await api.savePersonalResource({
    threadId: 'thread-1', resourceId: 'file_1', claim, content: 'text', expectedModifiedAt: 9, expectedSha256: 'abc',
  });
  const calls = native.invoke.mock.calls.map(([command, payload]) => [command, payload]);
  expect(calls).toEqual([
    ['personal_resource_list', { thread_id: 'thread-1' }],
    ['personal_resource_list', { thread_id: 'thread-1', cursor: 'p64', limit: 10 }],
    ['personal_resource_open', { thread_id: 'thread-1', resource_id: 'art_1' }],
    ['personal_resource_open', {
      thread_id: 'thread-1', resource_id: 'file_1',
      claim: { worker_id: 'w1', generation: 2, report_revision: 3 },
    }],
    ['personal_resource_save', {
      thread_id: 'thread-1', resource_id: 'file_1',
      claim: { worker_id: 'w1', generation: 2, report_revision: 3 },
      content: 'text', expected_modified_at: 9, expected_sha256: 'abc',
    }],
  ]);
});

test('browser preview has no native resources and refuses open and save as unavailable', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const api = await import('../personal-resources.js');
  await expect(api.listPersonalResources('thread-1')).resolves.toMatchObject({ resources: [] });
  await expect(api.openPersonalResource({ threadId: 't', resourceId: 'r' }))
    .rejects.toMatchObject({ code: 'not_found' });
  await expect(api.savePersonalResource({ threadId: 't', resourceId: 'r', content: '', expectedModifiedAt: 0, expectedSha256: '' }))
    .rejects.toMatchObject({ code: 'not_found' });
  expect(native.invoke).not.toHaveBeenCalled();
});
