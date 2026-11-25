import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceSplit, WorkspaceRailVisibility } from '../../workspace/public.js';
import { subscribeArtifactChanges } from '../runtime/artifact-changes.js';
import { useArtifactTabCommands } from '../runtime/useArtifactTabCommands.js';

const mockCreate = vi.fn();
const mockList = vi.fn();
const mockPublish = vi.fn();
const mockRename = vi.fn();
const mockRestore = vi.fn();
const listeners = new Map<string, (payload: unknown) => void>();

vi.mock('../../../platform/tauri/artifacts.js', () => ({
  artifactProjectCreate: (...args: unknown[]) => mockCreate(...(args as [])),
  artifactProjectList: (...args: unknown[]) => mockList(...(args as [])),
  artifactProjectPublishDraft: (...args: unknown[]) => mockPublish(...(args as [])),
  artifactProjectRename: (...args: unknown[]) => mockRename(...(args as [])),
  artifactProjectRestore: (...args: unknown[]) => mockRestore(...(args as [])),
}));

vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn((event: string, cb: (payload: unknown) => void) => {
    listeners.set(event, cb);
    return Promise.resolve(() => {
      listeners.delete(event);
    });
  }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mockCreate.mockReset();
  mockList.mockReset();
  mockPublish.mockReset();
  mockRename.mockReset();
  mockRestore.mockReset();
  listeners.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('creates draft artifact tab in right split and auto-opens agent-opened artifacts', async () => {
  let state: WorkspaceTabsState = emptyWorkspaceTabs();
  const workspaceTabsRef = { current: state };
  let split: WorkspaceSplit | null = null;
  let rail: WorkspaceRailVisibility = { sidebarOpen: true, filesPanelOpen: true };
  let commands!: ReturnType<typeof useArtifactTabCommands>;

  function Harness() {
    commands = useArtifactTabCommands({
      activeThreadId: 'thread-1',
      setRouteDirect: vi.fn(),
      setWorkspaceRailVisibility: (updater) => {
        rail = typeof updater === 'function' ? updater(rail) : updater;
      },
      setWorkspaceSplit: (updater) => {
        split = typeof updater === 'function' ? updater(split) : updater;
      },
      setWorkspaceTabs: (updater) => {
        state = typeof updater === 'function' ? updater(state) : updater;
        workspaceTabsRef.current = state;
      },
      workspaceTabsRef,
      onError: vi.fn(),
    });
    return null;
  }

  await act(async () => {
    root.render(<Harness />);
  });

  mockCreate.mockResolvedValue({
    artifactId: 'art_11111111-2222-3333-4444-555555555555',
    slug: 'untitled-artifact',
    title: 'Untitled artifact',
    draft: true,
    folder: 'drafts/untitled-artifact',
    updatedAt: '2026-04-19T00:00:00Z',
  });

  let createdTabId: string | null = null;
  await act(async () => {
    createdTabId = await commands.createArtifactTab();
  });

  expect(createdTabId).not.toBeNull();
  const artifacts = state.tabs.filter((t): t is ArtifactWorkspaceTab => t.kind === 'artifact');
  expect(artifacts).toHaveLength(1);
  expect(artifacts[0]?.draft).toBe(true);
  expect(split).toEqual({ tabId: createdTabId, side: 'right', group: 'artifact' });
  expect(rail).toEqual({ sidebarOpen: false, filesPanelOpen: false });

  // Simulate agent opening a saved artifact via MCP `artifact_open`.
  mockList.mockResolvedValue({
    artifacts: [
      {
        artifactId: 'art_22222222-3333-4444-5555-666666666666',
        slug: 'sprint-metrics',
        title: 'Sprint Metrics',
        entry: 'index.html',
        currentVersion: 1,
        files: ['index.html'],
        folder: 'artifacts/sprint-metrics',
        updatedAt: '2026-04-19T01:00:00Z',
        draft: false,
        missing: false,
      },
    ],
  });

  const agentOpenedHandler = listeners.get('artifact://agent-opened')!;
  await act(async () => {
    agentOpenedHandler({
      artifactId: 'art_22222222-3333-4444-5555-666666666666',
      slug: 'sprint-metrics',
      threadId: 'thread-1',
      draft: false,
      title: 'Sprint Metrics',
    });
  });

  const allArtifacts = state.tabs.filter((t): t is ArtifactWorkspaceTab => t.kind === 'artifact');
  expect(allArtifacts).toHaveLength(2);
  expect(allArtifacts[1]?.slug).toBe('sprint-metrics');
});

/** Mounts the hook with in-memory tab state; `current()` reads the latest state. */
async function mountCommands(threadId = 'thread-1') {
  let state: WorkspaceTabsState = emptyWorkspaceTabs();
  const workspaceTabsRef = { current: state };
  let commands!: ReturnType<typeof useArtifactTabCommands>;
  function Harness() {
    commands = useArtifactTabCommands({
      activeThreadId: threadId,
      setRouteDirect: vi.fn(),
      setWorkspaceRailVisibility: vi.fn(),
      setWorkspaceSplit: vi.fn(),
      setWorkspaceTabs: (updater) => {
        state = typeof updater === 'function' ? updater(state) : updater;
        workspaceTabsRef.current = state;
      },
      workspaceTabsRef,
      onError: vi.fn(),
    });
    return null;
  }
  await act(async () => root.render(<Harness />));
  const artifacts = () => state.tabs.filter((t): t is ArtifactWorkspaceTab => t.kind === 'artifact');
  return { commands: () => commands, artifacts };
}

const row = (overrides: Record<string, unknown>) => ({
  artifactId: 'art_aaaaaaaa-0000-0000-0000-000000000001',
  slug: 'metrics',
  title: 'Metrics',
  entry: 'index.html',
  currentVersion: 1,
  files: ['index.html'],
  folder: 'artifacts/metrics',
  updatedAt: '2026-04-19T01:00:00Z',
  draft: false,
  missing: false,
  ...overrides,
});

test('an agent-opened draft is looked up among drafts and opened as a draft tab', async () => {
  const { commands, artifacts } = await mountCommands();
  mockList.mockResolvedValue({ artifacts: [row({ draft: true, folder: 'drafts/metrics' })] });
  await act(async () => {
    listeners.get('artifact://agent-opened')!({
      artifactId: 'art_aaaaaaaa-0000-0000-0000-000000000001', slug: 'metrics', threadId: 'thread-1', draft: true, title: 'Metrics',
    });
  });
  expect(mockList).toHaveBeenCalledWith({ thread_id: 'thread-1', draft: true });
  expect(artifacts()).toHaveLength(1);
  expect(artifacts()[0]?.draft).toBe(true);
  void commands;
});

test('opening by id never matches a different artifact that shares the folder name', async () => {
  const { commands, artifacts } = await mountCommands();
  mockList.mockResolvedValue({
    artifacts: [row({ artifactId: 'art_aaaaaaaa-0000-0000-0000-00000000000f' }), row({ artifactId: 'art_aaaaaaaa-0000-0000-0000-000000000001' })],
  });
  await act(async () => {
    await commands().openArtifactTab('metrics', 'art_aaaaaaaa-0000-0000-0000-000000000001');
  });
  expect(artifacts()[0]?.artifactId).toBe('art_aaaaaaaa-0000-0000-0000-000000000001');
});

test('restoring a version asks native to restore it and returns the tab to following the latest version', async () => {
  const { commands, artifacts } = await mountCommands();
  mockList.mockResolvedValue({ artifacts: [row({})] });
  let tabId: string | null = null;
  await act(async () => { tabId = await commands().openArtifactTab('metrics', 'art_aaaaaaaa-0000-0000-0000-000000000001'); });
  await act(async () => commands().selectArtifactVersion(tabId!, 'v1'));
  expect(artifacts()[0]?.versionId).toBe('v1');

  mockRestore.mockResolvedValue({ id: 'v3' });
  await act(async () => commands().restoreArtifactVersion(tabId!, 'v1'));
  expect(mockRestore).toHaveBeenCalledWith({ thread_id: 'thread-1', slug: 'metrics', version_id: 'v1', draft: undefined });
  expect(artifacts()[0]?.versionId).toBeNull();

  mockRestore.mockRejectedValue(new Error('no'));
  await act(async () => commands().selectArtifactVersion(tabId!, 'v1'));
  await expect(commands().restoreArtifactVersion(tabId!, 'v1')).rejects.toThrow('no');
  expect(artifacts()[0]?.versionId).toBe('v1');
});

test('a stale draft reference opens the published artifact by stable id in the saved root', async () => {
  const { commands, artifacts } = await mountCommands();
  mockList.mockImplementation((args: { draft?: boolean }) => Promise.resolve({
    artifacts: args.draft ? [] : [row({ slug: 'metrics-saved', draft: false })],
  }));
  await act(async () => {
    await commands().openArtifactTab('metrics', 'art_aaaaaaaa-0000-0000-0000-000000000001', true);
  });
  expect(artifacts()).toHaveLength(1);
  expect(artifacts()[0]).toMatchObject({ slug: 'metrics-saved' });
  expect(artifacts()[0]?.draft).toBeFalsy();
});

test('opening a published stable id retargets an existing stale draft tab', async () => {
  const { commands, artifacts } = await mountCommands();
  const id = 'art_aaaaaaaa-0000-0000-0000-000000000001';
  mockList.mockResolvedValue({ artifacts: [row({ draft: true })] });
  await act(async () => commands().openArtifactTab('metrics', id, true));
  const tabId = artifacts()[0]!.id;
  mockList.mockImplementation((args: { draft?: boolean }) => Promise.resolve({
    artifacts: args.draft ? [] : [row({ slug: 'metrics-saved', draft: false })],
  }));
  await act(async () => commands().openArtifactTab('metrics', id, true));
  expect(artifacts()).toHaveLength(1);
  expect(artifacts()[0]).toMatchObject({ id: tabId, slug: 'metrics-saved' });
  expect(artifacts()[0]?.draft).toBeFalsy();
});

test('artifact://updated and rename notify thread subscribers so live surfaces refresh', async () => {
  const { commands, artifacts } = await mountCommands('thread-1');
  const id = 'art_aaaaaaaa-0000-0000-0000-000000000001';
  mockList.mockResolvedValue({ artifacts: [row({ draft: true })] });
  let tabId: string | null = null;
  await act(async () => { tabId = await commands().openArtifactTab('metrics', id, true); });

  const onThreadChange = vi.fn();
  const stop = subscribeArtifactChanges('thread-1', onThreadChange);
  try {
    await act(async () => {
      listeners.get('artifact://updated')!({
        artifactId: id,
        slug: 'metrics',
        threadId: 'thread-1',
        draft: true,
        versionId: 'v2',
      });
    });
    expect(onThreadChange).toHaveBeenCalledTimes(1);

    mockRename.mockResolvedValue({ title: 'Renamed Metrics' });
    await act(async () => commands().renameArtifactTab(tabId!, 'Renamed Metrics'));
    expect(artifacts()[0]?.title).toBe('Renamed Metrics');
    const rename = listeners.get('artifact://renamed')!;
    await act(async () => rename({ artifactId: id, slug: 'metrics', threadId: 'thread-1', draft: false, title: 'Saved artifact' }));
    expect(artifacts()[0]?.title).toBe('Renamed Metrics');
    await act(async () => rename({ artifactId: id, slug: 'metrics', threadId: 'thread-1', draft: true, title: 'Renamed in another window' }));
    expect(artifacts()[0]?.title).toBe('Renamed in another window');
    expect(onThreadChange).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
});
