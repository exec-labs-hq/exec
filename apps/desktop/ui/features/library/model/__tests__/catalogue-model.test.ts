import { expect, test } from 'vitest';
import type { Repository, Thread, Workspace } from '../../../../entities/workspace/model/workspace.js';
import type { MarkdownWorkspaceTab, ArtifactWorkspaceTab, EditWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { buildLibraryLocations } from '../locations.js';
import { libraryObjectKey, libraryOpenTabs, mergeLibraryTabs } from '../merge-tabs.js';
import type { LibraryItem } from '../types.js';

const repository: Repository = { id: 'repo', name: 'Exec', path: '/repo/', baseBranch: 'main', origin: 'local', createdAt: 1, updatedAt: 1 };
const thread = (id: string, path = '/tree'): Thread => ({
  id,
  repositoryId: 'repo',
  title: id,
  branch: 'same-branch',
  worktreePath: path,
  state: 'active',
  lastActive: 1,
  pinned: false,
  createdAt: 1,
  updatedAt: 1,
});
const workspace: Workspace = { version: 1, repositories: [repository], threads: [thread('one'), thread('two', '/other')] };
const locations = buildLibraryLocations(workspace);
const one = locations.find(location => location.threadId === 'one')!;
const two = locations.find(location => location.threadId === 'two')!;
const artifact = (threadId = 'one', draft = true): ArtifactWorkspaceTab => ({
  id: `tab-${threadId}`,
  kind: 'artifact',
  title: 'Open artifact',
  artifactId: 'art_1',
  slug: 'old-name',
  threadId,
  draft,
  versionId: null,
});
const markdown = (path: string | null, content = ''): MarkdownWorkspaceTab => ({
  id: 'md',
  kind: 'markdown',
  title: 'untitled.md',
  threadId: 'one',
  path,
  content,
  savedContent: '',
  metadata: null,
});

test('physical path aliases deduplicate preferring active or newest thread', () => {
  expect(locations).toHaveLength(2);
  expect(one.name).toBe('same-branch');
  const withPromptTitle = buildLibraryLocations({
    ...workspace,
    threads: [{ ...thread('one'), title: 'Attached 1 file: /tmp', branch: 'main' }],
  });
  expect(withPromptTitle[0]?.name).toBe('main');
  const duplicates = buildLibraryLocations({
    ...workspace,
    threads: [thread('old'), { ...thread('new', '/tree/'), lastActive: 2 }],
  });
  expect(duplicates).toHaveLength(1);
  expect(duplicates.find(location => location.path === '/tree')?.threadId).toBe('new');
  expect(duplicates.find(location => location.path === '/tree')?.threadIds).toEqual(['new', 'old']);
  const aliasMerged = mergeLibraryTabs([], duplicates, [
    { ...markdown(null, 'alias draft'), id: 'alias-md', threadId: 'old' },
  ]);
  expect(aliasMerged).toHaveLength(1);
  expect(aliasMerged[0]).toMatchObject({ ownerThreadId: 'old', content: 'alias draft', open: true });
  const active = buildLibraryLocations(
    { ...workspace, threads: [thread('old'), { ...thread('new'), lastActive: 2 }] },
    'old',
  );
  expect(active.find(location => location.path === '/tree')?.threadId).toBe('old');
});

test('blank open drafts are visible while abandoned empty artifact allocations are hidden', () => {
  const empty = {
    id: 'empty',
    kind: 'artifact' as const,
    state: 'draft' as const,
    locationKey: one.key,
    title: 'Empty',
    relativePath: 'drafts/old-name',
    updatedAt: 0,
    objectId: 'art_1',
    emptyAllocation: true,
  };
  expect(mergeLibraryTabs([empty], locations, [])).toEqual([]);
  const result = mergeLibraryTabs([empty], locations, [artifact(), markdown(null)]);
  expect(result).toHaveLength(2);
  expect(result.every(item => item.state === 'draft' && item.open)).toBe(true);
  expect(result.find(item => item.kind === 'file')?.relativePath).toBe('');
});

test('publication wins over stale native and cached draft references in the same worktree', () => {
  const saved: LibraryItem = {
    id: libraryObjectKey(one.key, 'artifact', 'art_1'),
    kind: 'artifact',
    state: 'saved',
    locationKey: one.key,
    title: 'Published title',
    relativePath: 'artifacts/new-name',
    updatedAt: 10,
    objectId: 'art_1',
    slug: 'new-name',
  };
  const result = mergeLibraryTabs([saved, { ...saved, state: 'draft', slug: 'old-name' }], locations, [artifact()]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ state: 'saved', slug: 'new-name', title: 'Published title', open: true });
});

test('a saved live tab promotes an old draft response using its published title and slug', () => {
  const stale = {
    id: libraryObjectKey(one.key, 'artifact', 'art_1'),
    kind: 'artifact' as const,
    state: 'draft' as const,
    locationKey: one.key,
    title: 'Untitled',
    relativePath: '',
    updatedAt: 1,
    objectId: 'art_1',
    slug: 'old-name',
    emptyAllocation: true,
  };
  const result = mergeLibraryTabs([stale], locations, [{ ...artifact('one', false), title: 'Published', slug: 'published' }]);
  expect(result[0]).toMatchObject({ state: 'saved', title: 'Published', slug: 'published', relativePath: 'artifacts/published' });
});

test('the same stable object ID in two worktrees remains two distinct locations', () => {
  const result = mergeLibraryTabs([], locations, [artifact(), artifact('two')]);
  expect(result.map(item => item.locationKey).sort()).toEqual([one.key, two.key].sort());
});

test('saved dirty Markdown stays saved, merges the native row, and excludes outside paths', () => {
  const file: LibraryItem = {
    id: JSON.stringify([one.key, 'file', 'notes.md']),
    kind: 'file',
    state: 'saved',
    locationKey: one.key,
    title: 'notes.md',
    relativePath: 'notes.md',
    updatedAt: 4,
  };
  const result = mergeLibraryTabs([file], locations, [markdown('/tree/notes.md', 'edited'), { ...markdown('/outside/notes.md'), id: 'outside' }]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ state: 'saved', modified: true, open: true, updatedAt: 4, content: 'edited' });

  const unloadedSaved = mergeLibraryTabs([file], locations, [markdown('/tree/notes.md', '')]);
  expect(unloadedSaved[0]?.content).toBeUndefined();

  const loadedEmptySaved = mergeLibraryTabs([file], locations, [
    {
      ...markdown('/tree/notes.md', ''),
      metadata: {
        path: '/tree/notes.md',
        name: 'notes.md',
        mode: 'editable',
        contentKind: 'text',
        size: 0,
        modifiedAt: 4,
        language: 'markdown',
      },
    },
  ]);
  expect(loadedEmptySaved[0]?.content).toBe('');
});

test('current active tab state replaces its cached version instead of resurrecting a closed draft', () => {
  const cached = { one: { tabs: [artifact()], activeId: 'tab-one' }, two: { tabs: [artifact('two')], activeId: 'tab-two' } };
  expect(libraryOpenTabs({ tabs: [], activeId: '' }, 'one', cached)).toEqual([artifact('two')]);
});

test('open generated media attaches to its exact catalogue path without becoming a file', () => {
  const native: LibraryItem = {
    id: 'generation', kind: 'generation', state: 'saved', locationKey: one.key,
    title: 'hero.png', relativePath: 'generations/hero.png', path: '/tree/generations/hero.png', updatedAt: 42,
  };
  const edit: EditWorkspaceTab = {
    id: 'image-tab', kind: 'edit', title: 'hero.png', path: native.path!, content: null, savedContent: null,
    language: '', dirty: false, readOnly: true, metadata: null, error: null, hasErrors: false,
  };
  expect(mergeLibraryTabs([native], locations, [edit])).toEqual([
    { ...native, tabId: 'image-tab', open: true, modified: false },
  ]);
});

test('generic edit tabs attach only to exact native catalogue paths and preserve saved file identity', () => {
  const native: LibraryItem = {
    id: 'native-config',
    kind: 'file',
    state: 'saved',
    locationKey: one.key,
    title: 'package.json',
    relativePath: 'package.json',
    updatedAt: 42,
  };
  const edit: EditWorkspaceTab = {
    id: 'editor',
    kind: 'edit',
    title: 'Editor title',
    path: '/tree/package.json',
    content: '{}',
    savedContent: '',
    language: 'json',
    dirty: true,
    readOnly: false,
    metadata: null,
    error: null,
    hasErrors: false,
  };
  const result = mergeLibraryTabs([native], locations, [edit, { ...edit, id: 'uncatalogued', path: '/tree/new.ts' }]);
  expect(result).toHaveLength(1);
  expect(result.find(item => item.id === native.id)).toEqual({
    ...native,
    tabId: 'editor',
    open: true,
    modified: true,
    content: '{}',
  });
  const ownedTabs = libraryOpenTabs(
    { tabs: [], activeId: '' },
    'one',
    { 'alias-thread': { tabs: [edit], activeId: 'editor' } },
  );
  const aliasEditMerged = mergeLibraryTabs(
    [native],
    [{ ...one, threadIds: ['one', 'alias-thread'] }],
    ownedTabs,
  );
  expect(aliasEditMerged[0]?.ownerThreadId).toBe('alias-thread');
});

test('published open video editor tab resolves editor/<slug> path and retains editor surface', () => {
  const draftCandidate: LibraryItem = {
    id: JSON.stringify([one.key, 'canvas', 'cp_vid']),
    kind: 'canvas',
    state: 'draft',
    locationKey: one.key,
    title: 'Untitled video',
    relativePath: '.exec/editor/untitled-video',
    surface: 'editor',
    objectId: 'cp_vid',
    slug: 'untitled-video',
    updatedAt: 5,
  };
  const merged = mergeLibraryTabs([draftCandidate], locations, [{
    id: 'tab-vid',
    kind: 'canvas',
    projectId: 'cp_vid',
    slug: 'launch-reel',
    surface: 'editor',
    threadId: 'one',
    title: 'Launch Reel',
    pageId: null,
  }]);
  expect(merged).toEqual([expect.objectContaining({
    kind: 'canvas',
    state: 'saved',
    title: 'Launch Reel',
    slug: 'launch-reel',
    relativePath: 'editor/launch-reel',
    surface: 'editor',
    open: true,
  })]);
});
