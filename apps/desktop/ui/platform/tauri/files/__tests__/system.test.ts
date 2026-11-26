import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains workspace path mock labels and payloads', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const system = await import('../system.js');

  await system.revealWorkspacePath('/repo/Notes.md');
  await system.openWorkspacePathExternal('/repo/Notes.md');

  expect(debug.mock.calls).toEqual([
    ['[ui-dev] command skipped in browser preview', { command: 'reveal_path' }],
    ['[ui-dev] command skipped in browser preview', { command: 'open_path_external' }],
  ]);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native workspace path calls remain finite and preserve command names', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const system = await import('../system.js');

  await system.revealWorkspacePath('/repo/Notes.md');
  await system.openWorkspacePathExternal('/repo/Notes.md');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['reveal_path', { path: '/repo/Notes.md' }],
    ['open_path_external', { path: '/repo/Notes.md' }],
  ]);
});
