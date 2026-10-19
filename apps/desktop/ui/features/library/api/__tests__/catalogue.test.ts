import { beforeEach, expect, test, vi } from 'vitest';
import type { LibraryLocation } from '../../model/types.js';
import { loadLibraryCatalogue, runCatalogueJobs } from '../catalogue.js';

const mocks = vi.hoisted(() => ({ files: vi.fn(), artifacts: vi.fn(), canvases: vi.fn() }));
vi.mock('../../../../platform/tauri/library.js', () => ({ listLibraryFiles: mocks.files }));
vi.mock('../../../../platform/tauri/artifacts.js', () => ({ artifactProjectList: mocks.artifacts }));
vi.mock('../../../../platform/tauri/studio/projects.js', () => ({ studioProjectList: mocks.canvases }));

const location: LibraryLocation = {
  key: 'repo:/tree',
  repositoryId: 'repo',
  repositoryName: 'Exec',
  threadId: 'thread',
  name: 'Feature',
  path: '/tree',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.files.mockResolvedValue({ files: [], truncated: false, unavailable: false });
  mocks.artifacts.mockResolvedValue({ artifacts: [] });
  mocks.canvases.mockResolvedValue({ projects: [] });
});

test('all provider jobs share three slots and stop scheduling when the scope retires', async () => {
  let running = 0;
  let peak = 0;
  let started = 0;
  let current = true;
  const releases: Array<() => void> = [];
  const jobs = Array.from({ length: 12 }, () => async () => {
    started += 1;
    running += 1;
    peak = Math.max(peak, running);
    await new Promise<void>(resolve => releases.push(resolve));
    running -= 1;
  });
  const task = runCatalogueJobs(jobs, () => current);
  expect(started).toBe(3);
  current = false;
  releases.forEach(release => release());
  await task;
  expect(peak).toBe(3);
  expect(started).toBe(3);
});

test('loads saved and draft providers explicitly and reports draft failures without losing saved rows', async () => {
  mocks.artifacts.mockImplementation(async ({ draft }: { draft: boolean }) => {
    if (draft) throw new Error('cannot read');
    return {
      artifacts: [
        {
          artifactId: 'art_1',
          slug: 'a',
          title: 'A',
          folder: 'artifacts/a',
          updatedAt: null,
          missing: false,
          currentVersion: 1,
        },
      ],
    };
  });
  const result = await loadLibraryCatalogue([location], () => true);
  expect(result.items[0]).toMatchObject({ kind: 'artifact', state: 'saved', objectId: 'art_1' });
  expect(result.errors).toEqual(['Exec / Feature: Draft artifacts could not be loaded.']);
  expect(mocks.canvases.mock.calls.map(call => call[0].draft).sort()).toEqual([false, true]);
});

test('partial file results retain explicit incompleteness and skip raw creation manifests', async () => {
  mocks.files.mockResolvedValue({
    files: [
      { name: 'A.md', path: '/tree/A.md', relativePath: 'A.md', updatedAt: 3 },
      { name: 'artifact.json', path: '/tree/artifacts/a/artifact.json', relativePath: 'artifacts/a/artifact.json', updatedAt: 4 },
    ],
    truncated: true,
    unavailable: true,
  });
  const result = await loadLibraryCatalogue([location], () => true);
  expect(mocks.files).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ truncated: true, errors: ['Exec / Feature: Files could not be loaded.'] });
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.relativePath).toBe('A.md');
});
