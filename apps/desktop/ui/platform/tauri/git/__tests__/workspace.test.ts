import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview keeps Git values stable without native calls', async () => {
  const api = await import('../workspace.js');

  await expect(api.getGitStatus('/workspace')).resolves.toEqual([
    { path: 'constants.ts', status: 'M', additions: 1, deletions: 1 },
  ]);
  await expect(api.getGitReviewStatus('/workspace', 'main')).resolves.toEqual([
    { path: 'constants.ts', status: 'M', additions: 1, deletions: 1 },
  ]);
  await expect(api.getGitFileAtHead('/workspace', 'constants.ts')).resolves.toBe(
    "export const APP_NAME = 'Old Exec';\n",
  );
  await expect(api.getGitFileAtBase('/workspace', 'main', 'constants.ts')).resolves.toBe(
    "export const APP_NAME = 'Old Exec';\n",
  );
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native Git calls preserve command literals and snake_case payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(null);
  const api = await import('../workspace.js');

  await api.getGitStatus('/workspace');
  await api.getGitFileAtHead('/workspace', 'constants.ts');
  await api.getGitReviewStatus('/workspace', 'main');
  await api.getGitFileAtBase('/workspace', 'main', 'constants.ts');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['git_status', { worktree_path: '/workspace' }],
    ['git_file_head', { worktree_path: '/workspace', rel_path: 'constants.ts' }],
    ['git_review_status', { worktree_path: '/workspace', base_branch: 'main' }],
    ['git_file_base', {
      worktree_path: '/workspace',
      base_branch: 'main',
      rel_path: 'constants.ts',
    }],
  ]);
});
