import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useArtifactTabCommands } from '../runtime/useArtifactTabCommands.js';
import { subscribeArtifactChanges } from '../runtime/artifact-changes.js';

const publish = vi.fn();
const duplicate = vi.fn();
const list = vi.fn();
vi.mock('../../../platform/tauri/artifacts.js', () => ({
  artifactProjectCreate: vi.fn(), artifactProjectRename: vi.fn(),
  artifactProjectRestore: vi.fn(), artifactProjectDiscardDraft: vi.fn(),
  artifactProjectList: (...args: unknown[]) => list(...args),
  artifactProjectPublishDraft: (...args: unknown[]) => publish(...args),
  artifactProjectDuplicate: (...args: unknown[]) => duplicate(...args),
}));
vi.mock('../../../platform/tauri/events.js', () => ({ on: vi.fn().mockResolvedValue(() => {}) }));

let host: HTMLDivElement;
let root: Root;
let commands: ReturnType<typeof useArtifactTabCommands>;
let active: { current: string | null };
let tabsRef: { current: WorkspaceTabsState };
let cached: Record<string, WorkspaceTabsState>;
const split = vi.fn();
const tab = () => newArtifactTab({ artifactId: 'art_1', slug: 'flow', threadId: 'a', title: 'Flow', draft: true });

function Harness() {
  const options = {
    activeThreadId: active.current, activeThreadIdRef: active,
    workspaceTabsRef: tabsRef,
    updateWorkspaceTabsForThread: (threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState) => {
      const current = active.current === threadId ? tabsRef.current : cached[threadId];
      if (!current) return;
      cached[threadId] = update(current);
      if (active.current === threadId) tabsRef.current = cached[threadId]!;
    },
    setWorkspaceTabs: (update: WorkspaceTabsState | ((state: WorkspaceTabsState) => WorkspaceTabsState)) => {
      tabsRef.current = typeof update === 'function' ? update(tabsRef.current) : update;
    },
    setRouteDirect: vi.fn(), setWorkspaceRailVisibility: vi.fn(), setWorkspaceSplit: split, onError: vi.fn(),
  };
  commands = useArtifactTabCommands(options);
  return null;
}

const switchToB = () => { cached.a = tabsRef.current; active.current = 'b'; tabsRef.current = cached.b!; };

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  active = { current: 'a' };
  const first = tab();
  cached = { a: { tabs: [first], activeId: first.id }, b: { tabs: [], activeId: '' } };
  tabsRef = { current: cached.a! };
  publish.mockReset(); duplicate.mockReset(); list.mockReset(); split.mockClear();
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('publishing reconciles the captured inactive thread even before the switch renders', async () => {
  let finish!: (value: unknown) => void;
  publish.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const id = tabsRef.current.tabs[0]!.id;
  const changed = vi.fn();
  const stop = subscribeArtifactChanges('a', changed);
  const pending = commands.saveArtifactDraft(id);
  switchToB();
  await act(async () => { finish({ artifactId: 'art_1', slug: 'flow-saved', title: 'Flow' }); await pending; });
  expect(cached.a!.tabs[0]).toMatchObject({ slug: 'flow-saved' });
  expect((cached.a!.tabs[0] as ArtifactWorkspaceTab).draft).toBeFalsy();
  expect(tabsRef.current).toBe(cached.b);
  expect(changed).toHaveBeenCalledOnce();
  stop();
});

test('a duplicate completing after a thread switch is retained with its owner without focusing B', async () => {
  let finish!: (value: unknown) => void;
  duplicate.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const pending = commands.duplicateArtifactTab(tabsRef.current.tabs[0]!.id);
  switchToB();
  await act(async () => { finish({ artifactId: 'art_2', slug: 'flow-copy', title: 'Flow copy' }); await pending; });
  expect(cached.a!.tabs).toHaveLength(2);
  expect(cached.a!.tabs[1]).toMatchObject({ artifactId: 'art_2', threadId: 'a', draft: true });
  expect(tabsRef.current.tabs).toEqual([]);
  expect(split).not.toHaveBeenCalled();
});

test('an open completing before a thread switch renders retargets its existing inactive tab', async () => {
  let finish!: (value: unknown) => void;
  list.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const tabId = tabsRef.current.tabs[0]!.id;
  const pending = commands.openArtifactTab('flow', 'art_1');
  switchToB();
  let opened: string | null = null;
  await act(async () => {
    finish({ artifacts: [{ artifactId: 'art_1', slug: 'saved-flow', title: 'Saved flow', draft: false, missing: false }] });
    opened = await pending;
  });
  expect(cached.a!.tabs).toHaveLength(1);
  expect(cached.a!.tabs[0]).toMatchObject({ id: tabId, slug: 'saved-flow', title: 'Saved flow' });
  expect((cached.a!.tabs[0] as ArtifactWorkspaceTab).draft).toBeFalsy();
  expect(opened).toBe(tabId);
  expect(tabsRef.current.tabs).toEqual([]);
  expect(split).not.toHaveBeenCalled();
});
