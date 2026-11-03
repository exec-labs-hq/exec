import { afterEach, expect, test, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), workspace: vi.fn() }));
vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../files/preview.js', () => ({ getMockWorkspace: mocks.workspace }));
afterEach(() => { Reflect.deleteProperty(window, '__TAURI_INTERNALS__'); vi.resetModules(); vi.clearAllMocks(); });

test('native navigation uses finite commands and account ownership comes from native', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(null);
  const api = await import('../navigation.js');
  await api.resolveRepositoryUserNavigation('repo');
  await api.recordRepositoryUserNavigation('repo', 'selected');
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['repository_resolve_user_navigation', { repository_id: 'repo' }],
    ['repository_record_user_navigation', { repository_id: 'repo', thread_id: 'selected' }],
  ]);
});

test('preview never infers selection from activity and invalid targets do not fall back', async () => {
  mocks.workspace.mockResolvedValue({ repositories: [{ id: 'repo' }], threads: [
    { id: 'a', repositoryId: 'repo', state: 'active', lastActive: 1 },
    { id: 'b', repositoryId: 'repo', state: 'active', lastActive: 999 },
  ] });
  const api = await import('../navigation.js');
  await expect(api.resolveRepositoryUserNavigation('repo')).resolves.toBeNull();
  await api.recordRepositoryUserNavigation('repo', 'a');
  await expect(api.resolveRepositoryUserNavigation('repo')).resolves.toMatchObject({ id: 'a' });
  mocks.workspace.mockResolvedValue({ repositories: [{ id: 'repo' }], threads: [{ id: 'b', repositoryId: 'repo', state: 'active' }] });
  await expect(api.resolveRepositoryUserNavigation('repo')).resolves.toBeNull();
  await expect(api.recordRepositoryUserNavigation('repo', 'a')).rejects.toThrow();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('all explicit writers preserve invocation order while native verification is pending', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  let release!: () => void;
  mocks.invokeFinite.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; })).mockResolvedValue({});
  const api = await import('../navigation.js');
  const first = api.recordRepositoryUserNavigation('repo', 'a');
  const second = api.recordRepositoryUserNavigation('repo', 'b');
  await Promise.resolve();
  expect(mocks.invokeFinite).toHaveBeenCalledTimes(1);
  release(); await Promise.all([first, second]);
  expect(mocks.invokeFinite.mock.calls.map(call => call[1].thread_id)).toEqual(['a', 'b']);
});
