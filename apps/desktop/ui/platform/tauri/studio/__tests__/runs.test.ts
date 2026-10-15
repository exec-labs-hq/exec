import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

test('run end and undo call the registered commands with exact arguments', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  native.invoke.mockResolvedValueOnce({ summary: { created: 1, updated: 0, deleted: 0, images: [] } })
    .mockResolvedValueOnce({ undone: 2 });
  const { studioRunEnd, studioRunUndo } = await import('../runs.js');
  await studioRunEnd({ project_id: 'cp_1', run_id: 'r1', outcome: 'completed' });
  await studioRunUndo({ project_id: 'cp_1', run_id: 'r1' });
  expect(native.invoke.mock.calls).toEqual([
    ['studio_run_end', { project_id: 'cp_1', run_id: 'r1', outcome: 'completed' }],
    ['studio_run_undo', { project_id: 'cp_1', run_id: 'r1' }],
  ]);
});

test('browser preview refuses both run commands without invoking', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { studioRunEnd, studioRunUndo } = await import('../runs.js');
  await expect(studioRunEnd({ project_id: 'p', run_id: 'r', outcome: 'failed' })).rejects.toThrow('browser preview');
  await expect(studioRunUndo({ project_id: 'p', run_id: 'r' })).rejects.toThrow('browser preview');
  expect(native.invoke).not.toHaveBeenCalled();
});
