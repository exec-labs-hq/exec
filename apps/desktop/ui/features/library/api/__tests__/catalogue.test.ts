import { beforeEach, expect, test, vi } from 'vitest';
import type { LibraryLocation } from '../../model/types.js';
import { loadLibraryCatalogue, runCatalogueJobs } from '../catalogue.js';

const mocks = vi.hoisted(() => ({ files: vi.fn(), artifacts: vi.fn(), canvases: vi.fn(), generations: vi.fn() }));
vi.mock('../../../../platform/tauri/library.js', () => ({ listLibraryFiles: mocks.files, listLibraryGenerations: mocks.generations }));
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
  mocks.generations.mockResolvedValue({ generations: [], truncated: false, unavailable: false });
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


test('loads generated outputs independently of ordinary files and retains draft ownership', async () => {
  mocks.generations.mockResolvedValue({ generations: [
    { id: 'gen_1:hash', name: 'Hero.png', path: '/tree/canvases/home/media/hash.png', relativePath: 'canvases/home/media/hash.png', updatedAt: 9, draft: false },
    { id: 'gen_2:hash', name: 'Draft.png', path: '/drafts/other/media/hash.png', relativePath: 'canvases/draft/media/hash.png', updatedAt: 10, draft: true, threadId: 'other', canvasId: 'canvas-draft', slug: 'draft' },
  ], truncated: false, unavailable: false });
  const result = await loadLibraryCatalogue([location], () => true);
  expect(mocks.generations).toHaveBeenCalledExactlyOnceWith({ repositoryId: 'repo', threadId: 'thread' });
  expect(result.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'generation', objectId: 'gen_1:hash', state: 'saved', title: 'Hero.png', path: '/tree/canvases/home/media/hash.png' }),
    expect.objectContaining({ kind: 'generation', objectId: 'gen_2:hash', state: 'draft', ownerThreadId: 'other', sourceCanvasId: 'canvas-draft' }),
  ]));
});

test('a generation is named by its canvas and carries its length, because its file name is a hash', async () => {
  mocks.generations.mockResolvedValue({ generations: [
    { id: 'gen_1:a', name: 'a1.mp3', path: '/m/a1.mp3', relativePath: 'canvases/home/media/a1.mp3', updatedAt: 1, draft: false, canvasId: 'cp_1', canvasTitle: 'Launch teaser', durationMs: 42_000, threadId: null },
    { id: 'gen_2:b', name: 'b2.png', path: '/m/b2.png', relativePath: 'canvases/home/media/b2.png', updatedAt: 2, draft: false, canvasId: 'cp_1', canvasTitle: null, durationMs: null, threadId: null },
  ], truncated: false, unavailable: false });
  const { items } = await loadLibraryCatalogue([location], () => true);
  const generated = items.filter(value => value.kind === 'generation');
  expect(generated.find(value => value.title === 'a1.mp3')).toMatchObject({ label: 'Launch teaser', durationMs: 42_000 });
  const untitled = generated.find(value => value.title === 'b2.png')!;
  expect('label' in untitled || 'durationMs' in untitled).toBe(false);
});

test('generation provider failures and partial scans retain the other providers', async () => {
  mocks.files.mockResolvedValue({ files: [{ name: 'README.md', path: '/tree/README.md', relativePath: 'README.md', updatedAt: 1 }], truncated: false, unavailable: false });
  mocks.generations.mockRejectedValueOnce(new Error('unavailable'));
  const failed = await loadLibraryCatalogue([location], () => true);
  expect(failed.items).toHaveLength(1);
  expect(failed.errors).toEqual(['Exec / Feature: Generations could not be loaded.']);
  mocks.generations.mockResolvedValueOnce({ generations: [], truncated: true, unavailable: true });
  const partial = await loadLibraryCatalogue([location], () => true);
  expect(partial.truncated).toBe(true);
  expect(partial.errors).toEqual(['Exec / Feature: Generations could not be loaded.']);
});


test('repositories without an active workspace still list saved generations', async () => {
  await loadLibraryCatalogue([{ ...location, threadId: null }], () => true);
  expect(mocks.generations).toHaveBeenCalledExactlyOnceWith({ repositoryId: 'repo', threadId: null });
  expect(mocks.canvases).not.toHaveBeenCalled();
});

test('supports editor/<slug> projects, skips raw editor manifests, deduplicates editor folder files, and loads editor audio generations', async () => {
  mocks.files.mockResolvedValue({
    files: [
      { name: 'canvas.json', path: '/tree/editor/reel/canvas.json', relativePath: 'editor/reel/canvas.json', updatedAt: 4 },
      { name: 'motion.html', path: '/tree/editor/reel/motion.html', relativePath: 'editor/reel/motion.html', updatedAt: 5 },
      { name: 'notes.md', path: '/tree/notes.md', relativePath: 'notes.md', updatedAt: 6 },
    ],
    truncated: false,
    unavailable: false,
  });
  mocks.canvases.mockImplementation(async ({ draft }: { draft: boolean }) => ({
    projects: draft
      ? [{ projectId: 'cp_draft_vid', slug: 'rough', title: 'Rough Cut', surface: 'editor', updatedAt: null, missing: false }]
      : [{ projectId: 'cp_reel', slug: 'reel', title: 'Launch Reel', surface: 'editor', updatedAt: null, missing: false }],
  }));
  mocks.generations.mockResolvedValue({
    generations: [{
      id: 'saved:cp_reel:ab12',
      name: 'ab12.mp3',
      path: '/tree/editor/reel/media/ab/ab12.mp3',
      relativePath: 'editor/reel/media/ab/ab12.mp3',
      updatedAt: 11,
      draft: false,
      canvasId: 'cp_reel',
      canvasTitle: 'Launch Reel',
      durationMs: 15_000,
      threadId: null,
    }],
    truncated: false,
    unavailable: false,
  });
  const result = await loadLibraryCatalogue([location], () => true);
  expect(result.items.filter(item => item.kind === 'file').map(item => item.relativePath)).toEqual(['notes.md']);
  expect(result.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'canvas', state: 'saved', objectId: 'cp_reel', relativePath: 'editor/reel', surface: 'editor' }),
    expect.objectContaining({ kind: 'canvas', state: 'draft', objectId: 'cp_draft_vid', relativePath: '.exec/editor/rough', surface: 'editor' }),
    expect.objectContaining({ kind: 'generation', objectId: 'saved:cp_reel:ab12', label: 'Launch Reel', durationMs: 15_000, sourceCanvasId: 'cp_reel' }),
  ]));
});
