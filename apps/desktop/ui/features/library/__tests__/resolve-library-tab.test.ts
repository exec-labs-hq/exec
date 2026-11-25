import { beforeEach, expect, test, vi } from 'vitest';
import { resolveLibraryTab } from '../runtime/resolve-library-tab.js';
import type { LibraryItem } from '../model/types.js';

const mocks = vi.hoisted(() => ({ artifacts: vi.fn(), canvases: vi.fn(), file: vi.fn(), metadata: vi.fn(), read: vi.fn() }));
vi.mock('../../../platform/tauri/artifacts.js', () => ({ artifactProjectList: mocks.artifacts }));
vi.mock('../../../platform/tauri/studio/projects.js', () => ({ studioProjectList: mocks.canvases }));
vi.mock('../../../platform/tauri/files/entries.js', () => ({ resolveWorkspaceFileLink: mocks.file }));
vi.mock('../../../platform/tauri/files/content.js', () => ({ getFileMetadata: mocks.metadata, readWorkspaceFile: mocks.read }));
const canvas: LibraryItem = { id: 'canvas', kind: 'canvas', state: 'draft', locationKey: 'location', title: 'Flow',
  relativePath: '', updatedAt: 0, objectId: 'stable-id', slug: 'old-slug' };
beforeEach(() => vi.resetAllMocks());

test('generated media opens through file metadata without reading binary content', async () => {
  const path = '/owning-tree/generations/hero.png';
  mocks.metadata.mockResolvedValue({ path, name: 'hero.png', mode: 'preview', contentKind: 'image', size: 100, modifiedAt: 1 });
  const tab = await resolveLibraryTab({ ...canvas, kind: 'generation', state: 'saved', title: 'hero.png', relativePath: 'generations/hero.png', path }, 'owning-tree');
  expect(tab).toMatchObject({ kind: 'edit', path, readOnly: true, metadata: { contentKind: 'image' } });
  expect(mocks.metadata).toHaveBeenCalledExactlyOnceWith(path);
  expect(mocks.file).not.toHaveBeenCalled();
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.canvases).not.toHaveBeenCalled();
});

test('draft generation opens its source canvas without attempting private file access', async () => {
  mocks.canvases.mockResolvedValueOnce({ projects: [] }).mockResolvedValueOnce({ projects: [
    { projectId: 'source-id', slug: 'source', title: 'Source Canvas', missing: false },
  ] });
  const tab = await resolveLibraryTab({ ...canvas, kind: 'generation', sourceCanvasId: 'source-id', path: '/private/drafts/output.png' }, 'owning-tree');
  expect(tab).toMatchObject({ kind: 'canvas', projectId: 'source-id', draft: true });
  expect(mocks.metadata).not.toHaveBeenCalled();
  expect(mocks.read).not.toHaveBeenCalled();
});

test('a stale draft row follows stable canvas identity after publishing and rename', async () => {
  mocks.canvases.mockResolvedValue({ projects: [{ projectId: 'stable-id', slug: 'saved-flow', title: 'Flow', missing: false }] });
  const tab = await resolveLibraryTab(canvas, 'owning-tree');
  expect(tab).toMatchObject({ kind: 'canvas', projectId: 'stable-id', slug: 'saved-flow', threadId: 'owning-tree' });
  expect('draft' in tab && tab.draft).toBeFalsy();
  expect(mocks.canvases).toHaveBeenCalledExactlyOnceWith({ thread_id: 'owning-tree', draft: false });
});

test('a project that holds a video timeline reopens in the video editor, any other as a canvas', async () => {
  const entry = { projectId: 'stable-id', slug: 'saved-flow', title: 'Flow', missing: false };
  mocks.canvases.mockResolvedValueOnce({ projects: [{ ...entry, surface: 'editor' }] });
  expect(await resolveLibraryTab(canvas, 'owning-tree')).toMatchObject({ kind: 'canvas', surface: 'editor' });
  mocks.canvases.mockResolvedValueOnce({ projects: [entry] });
  expect(await resolveLibraryTab(canvas, 'owning-tree')).not.toHaveProperty('surface');
});

test('draft lookup uses the same checkout and never falls back to a matching slug', async () => {
  mocks.canvases.mockResolvedValueOnce({ projects: [] }).mockResolvedValueOnce({ projects: [
    { projectId: 'different-id', slug: 'old-slug', title: 'Different', missing: false },
    { projectId: 'stable-id', slug: 'new-slug', title: 'Flow', missing: false },
  ] });
  expect(await resolveLibraryTab(canvas, 'owning-tree')).toMatchObject({ projectId: 'stable-id', draft: true, slug: 'new-slug' });
  expect(mocks.canvases.mock.calls.map(call => call[0].thread_id)).toEqual(['owning-tree', 'owning-tree']);
});

test('missing exact file fails before navigation can replace current work', async () => {
  mocks.file.mockResolvedValue(null);
  await expect(resolveLibraryTab({ ...canvas, kind: 'file', relativePath: '.exec/plans/login/plan.md' }, 'owning-tree')).rejects.toThrow();
  expect(mocks.metadata).not.toHaveBeenCalled();
});

test('editable files are hydrated before opening beside chat, independently of primary-tab hydration', async () => {
  mocks.file.mockResolvedValue({ name: 'settings.json', path: '/owning-tree/.exec/settings.json', kind: 'file' });
  mocks.metadata.mockResolvedValue({ path: '/owning-tree/.exec/settings.json', name: 'settings.json',
    mode: 'editable', contentKind: 'text', size: 3, modifiedAt: 1, language: 'json' });
  mocks.read.mockResolvedValue({ content: '{}\n', language: 'json', readOnly: false });
  const tab = await resolveLibraryTab({ ...canvas, kind: 'file', relativePath: '.exec/settings.json' }, 'owning-tree');
  expect(tab).toMatchObject({ kind: 'edit', content: '{}\n', savedContent: '{}\n', dirty: false });
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith('/owning-tree/.exec/settings.json');
});

test('saved and draft Editor-generated audio items open their owning video editor project', async () => {
  mocks.canvases.mockResolvedValueOnce({
    projects: [{ projectId: 'cp_reel', slug: 'reel', title: 'Launch Reel', surface: 'editor', missing: false }],
  });
  const savedAudio = await resolveLibraryTab({
    ...canvas,
    kind: 'generation',
    state: 'saved',
    title: 'ab12.mp3',
    relativePath: 'editor/reel/media/ab/ab12.mp3',
    path: '/owning-tree/editor/reel/media/ab/ab12.mp3',
    sourceCanvasId: 'cp_reel',
  }, 'owning-tree');
  expect(savedAudio).toMatchObject({ kind: 'canvas', projectId: 'cp_reel', slug: 'reel', surface: 'editor' });
  expect(mocks.metadata).not.toHaveBeenCalled();
});
