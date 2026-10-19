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

test('a stale draft row follows stable canvas identity after publishing and rename', async () => {
  mocks.canvases.mockResolvedValue({ projects: [{ projectId: 'stable-id', slug: 'saved-flow', title: 'Flow', missing: false }] });
  const tab = await resolveLibraryTab(canvas, 'owning-tree');
  expect(tab).toMatchObject({ kind: 'canvas', projectId: 'stable-id', slug: 'saved-flow', threadId: 'owning-tree' });
  expect('draft' in tab && tab.draft).toBeFalsy();
  expect(mocks.canvases).toHaveBeenCalledExactlyOnceWith({ thread_id: 'owning-tree', draft: false });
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
