import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  native.invoke.mockReset();
  native.emit.mockClear();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

function desktop() {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
}

test('an unresponsive Canvas open reports the existing finite-command deadline', async () => {
  desktop();
  const { studioProjectOpen } = await import('../projects.js');
  const { FINITE_COMMAND_TIMEOUT_MS, HOST_UNRESPONSIVE_CODE } = await import('../../client.js');
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  let finish!: (value: unknown) => void;
  native.invoke.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const pending = studioProjectOpen({ thread_id: 'thread', slug: 'canvas', client_id: 'client' });
  const failure = pending.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(FINITE_COMMAND_TIMEOUT_MS);
  expect(await failure).toMatchObject({ code: HOST_UNRESPONSIVE_CODE, retryable: true });
  expect(native.emit).toHaveBeenCalledOnce();
  expect(native.emit.mock.calls[0]?.[1]).toMatchObject({ service: 'core', state: 'unavailable' });
  finish({ update: 'late' });
  await Promise.resolve();
  expect(native.emit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('native Canvas failures use existing safe copy without losing recovery metadata', async () => {
  desktop();
  const { studioUndo } = await import('../sync.js');
  const { GENERIC_FAILURE_MESSAGE } = await import('../../operations.js');
  native.invoke.mockRejectedValue({ code: 'unavailable', message: 'private-provider-detail', retryable: true });
  await expect(studioUndo({ project_id: 'project', client_id: 'client' })).rejects.toEqual({
    code: 'unavailable', message: GENERIC_FAILURE_MESSAGE, retryable: true,
  });
  expect(native.emit).not.toHaveBeenCalled();
});

test('browser previews cannot invoke native Canvas reads or mutations', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const projects = await import('../projects.js');
  const sync = await import('../sync.js');
  await expect(projects.studioProjectCreate({ thread_id: 'thread', title: 'Canvas' })).rejects.toThrow('browser preview');
  await expect(projects.studioProjectOpen({ thread_id: 'thread', slug: 'canvas', client_id: 'client' })).rejects.toThrow('browser preview');
  await expect(sync.studioSyncPush({ project_id: 'project', client_id: 'client', update: '', origin: { actor: 'person:test', label: 'Edit' } })).rejects.toThrow('browser preview');
  expect(native.invoke).not.toHaveBeenCalled();
  expect(native.emit).not.toHaveBeenCalled();
});
