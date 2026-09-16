import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.useRealTimers();
  vi.resetModules();
});

test('platform fixtures retain stable samples and their timestamp offsets', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(1_000_000));
  vi.resetModules();
  const fixtures = await import('../preview-fixtures.js');
  expect(fixtures.SAMPLE_WORKSPACE.repositories[0]).toMatchObject({
    createdAt: 1_000_000 - 300 * 60_000,
    updatedAt: 1_000_000 - 3 * 60_000,
  });
  expect(fixtures.SAMPLE_WORKSPACE.threads[1]).toMatchObject({
    createdAt: 1_000_000 - 80 * 60_000,
    updatedAt: 1_000_000 - 40 * 60_000,
  });
});

test('browser preview keeps shared workspace state, detached file clones, and ?empty selectors', async () => {
  const fixtures = await import('../preview-fixtures.js');
  const preview = await import('../preview.js');
  const workspace = await import('../../../../app/console/model/workspace.js');
  const originalUrl = window.location.href;

  expect(workspace.getInitialWorkspace()).toBe(fixtures.SAMPLE_WORKSPACE);
  expect(workspace.getSampleFiles()).toBe(fixtures.SAMPLE_FILES);
  expect(workspace.getInitialArtifacts()).toBe(fixtures.SAMPLE_ARTIFACTS);
  expect(await preview.getMockWorkspace()).not.toBe(fixtures.SAMPLE_WORKSPACE);
  const firstFiles = await preview.getMockFiles();
  const secondFiles = await preview.getMockFiles();
  expect(firstFiles).toEqual(fixtures.SAMPLE_FILES);
  expect(firstFiles).not.toBe(fixtures.SAMPLE_FILES);
  firstFiles[0]!.name = 'changed';
  expect(secondFiles[0]!.name).toBe('app');

  window.history.replaceState(null, '', '?empty');
  try {
    expect(workspace.getInitialWorkspace()).toEqual({ version: 1, repositories: [], threads: [] });
    expect(workspace.getSampleFiles()).toEqual([]);
    expect(workspace.getInitialArtifacts()).toEqual({ tasks: [], code: [] });
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});
