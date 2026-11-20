import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';
import { useLibraryCatalogue, type LibraryCatalogueOptions } from '../useLibraryCatalogue.js';
import type { CatalogueResult } from '../../api/catalogue.js';

const mocks = vi.hoisted(() => ({ load: vi.fn(), on: vi.fn() }));
vi.mock('../../api/catalogue.js', () => ({ loadLibraryCatalogue: mocks.load }));
vi.mock('../../../artifacts/public.js', () => ({ subscribeArtifactChanges: () => () => {} }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

const workspace: Workspace = {
  version: 1,
  repositories: [{ id: 'repo', name: 'Exec', path: '/repo', baseBranch: 'main', origin: 'local', createdAt: 1, updatedAt: 1 }],
  threads: [{ id: 'thread', repositoryId: 'repo', title: 'Feature', branch: 'feat', worktreePath: '/tree',
    state: 'active', lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1 }],
};
const empty = (): CatalogueResult => ({ items: [], errors: [], truncated: false });
const populated = (): CatalogueResult => ({
  ...empty(),
  items: [{ id: 'file', kind: 'file', state: 'saved', locationKey: 'repo:/tree', title: 'Notes.md', relativePath: 'Notes.md', updatedAt: 1 }],
});
let root: Root;
let host: HTMLDivElement;
let options: LibraryCatalogueOptions;
let result: ReturnType<typeof useLibraryCatalogue>;

function Harness() {
  result = useLibraryCatalogue(options);
  return null;
}

async function render() {
  await act(async () => {
    root.render(<Harness />);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.on.mockResolvedValue(() => {});
  mocks.load.mockResolvedValue(empty());
  options = {
    workspace,
    enabled: true,
    userId: 'user-a',
    activeThreadId: 'thread',
    workspaceTabs: { tabs: [], activeId: '' },
    workspaceTabsByThreadRef: { current: {} },
    filters: { repositoryId: 'repo', tab: 'overview', query: '' },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('scopes native reads to the chosen project and tab/search switches reuse the catalogue', async () => {
  await render();
  expect(mocks.load.mock.calls[0]?.[0].map((location: { path: string }) => location.path)).toEqual(['/tree']);
  options = { ...options, filters: { ...options.filters, tab: 'canvas', query: 'home' } };
  await render();
  expect(mocks.load).toHaveBeenCalledTimes(1);
});

test('account changes cancel scheduling and prevent a late old result from replacing the new account', async () => {
  let resolveOld!: (value: ReturnType<typeof empty>) => void;
  mocks.load.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  await render();
  const isOldCurrent = mocks.load.mock.calls[0]![1] as () => boolean;
  options = { ...options, userId: 'user-b' };
  await render();
  expect(isOldCurrent()).toBe(false);
  await act(async () => {
    resolveOld({ ...empty(), errors: ['private old error'] });
  });
  expect(result.errors).toEqual([]);
  expect(result.loading).toBe(false);
  options = { ...options, enabled: false };
  await render();
  expect(result.items).toEqual([]);
  expect(result.locations).toHaveLength(1);
  options = { ...options, userId: null };
  await render();
  expect(result.items).toEqual([]);
  expect(result.locations).toEqual([]);
});

test('same-scope refresh keeps rows visible while revalidating', async () => {
  mocks.load.mockResolvedValueOnce(populated());
  await render();
  let complete!: (value: CatalogueResult) => void;
  mocks.load.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await act(async () => result.refresh());
  expect(result.loading).toBe(true);
  expect(result.items[0]?.title).toBe('Notes.md');
  await act(async () => complete(empty()));
  expect(result.loading).toBe(false);
  expect(result.items).toEqual([]);
});

test('a saved Canvas refreshes only a Library location owned by that thread', async () => {
  await render();
  const subscription = mocks.on.mock.calls.find(([event]) => event === 'studio://catalog-changed');
  expect(subscription).toBeDefined();
  const saved = subscription![1] as (change: { threadId: string }) => void;
  await act(async () => saved({ threadId: 'other-thread' }));
  expect(mocks.load).toHaveBeenCalledTimes(1);
  await act(async () => saved({ threadId: 'thread' }));
  expect(mocks.load).toHaveBeenCalledTimes(2);
});

test('switching active thread between shared-checkout aliases retains the catalogue while inactive', async () => {
  mocks.load.mockResolvedValueOnce(populated());
  options = {
    ...options,
    workspace: {
      ...workspace,
      threads: [
        workspace.threads[0]!,
        { ...workspace.threads[0]!, id: 'thread-alias', title: 'Alias' },
      ],
    },
    activeThreadId: 'thread',
  };
  await render();
  expect(result.items).toHaveLength(1);

  options = { ...options, enabled: false, activeThreadId: 'thread-alias' };
  await render();
  expect(result.items).toHaveLength(1);
  expect(result.locations).toHaveLength(1);
});
