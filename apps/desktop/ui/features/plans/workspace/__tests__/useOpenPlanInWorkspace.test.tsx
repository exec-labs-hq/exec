import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), metadata: vi.fn(), read: vi.fn() }));
const recordNavigation = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../../platform/tauri/projects/navigation.js', () => ({ recordRepositoryUserNavigation: recordNavigation }));
vi.mock('../../../../platform/tauri/files/entries.js', () => ({ resolveWorkspaceFileLink: mocks.resolve }));
vi.mock('../../../../platform/tauri/files/content.js', () => ({ getFileMetadata: mocks.metadata, readWorkspaceFile: mocks.read }));

import { useOpenPlanInWorkspace, type OpenPlanInWorkspacePorts } from '../useOpenPlanInWorkspace.js';
import { useRepositoryUserNavigation } from '../../../projects/public.js';

let host: HTMLDivElement;
let root: Root;
let open: ReturnType<typeof useOpenPlanInWorkspace>['openPlanInWorkspace'];
let tabs: WorkspaceTabsState;
const calls: string[] = [];
const ports: OpenPlanInWorkspacePorts = {
  captureExplicitThreadAction: () => ({ current: () => true,
    recordThreadUse: async threadId => { calls.push(`explicit:${threadId}`); } }),
  activeThreadIdRef: { current: 'thread-active' },
  setWorkspaceTabs: (update) => {
    calls.push('tabs');
    tabs = typeof update === 'function' ? update(tabs) : update;
  },
  openThreadWorkspace: (threadId) => calls.push(`switch:${threadId}`),
  setRouteDirect: (route) => calls.push(`route:${route}`),
};

function Probe(): null {
  open = useOpenPlanInWorkspace(ports).openPlanInWorkspace;
  return null;
}

const PATH = '/work/tree/.exec/plans/EXE-42-port/plan.md';

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  tabs = emptyWorkspaceTabs();
  calls.length = 0;
  mocks.resolve.mockResolvedValue({ name: 'plan.md', path: PATH, kind: 'file' });
  mocks.metadata.mockResolvedValue({ mode: 'editable' });
  mocks.read.mockResolvedValue({ content: '# Plan\n' });
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
});

test('resolves the plan file by name inside the chat worktree, then switches and opens it there', async () => {
  await open({ threadId: 'thread-agent', folder: 'EXE-42-port', file: 'plan.md' });

  expect(mocks.resolve).toHaveBeenCalledWith('thread-agent', '.exec/plans/EXE-42-port/plan.md');
  // The switch restores that chat's saved tabs first; the plan tab lands on top.
  expect(calls).toEqual(['explicit:thread-agent', 'switch:thread-agent', 'tabs']);
  const tab = tabs.tabs.find((candidate) => candidate.id === tabs.activeId);
  expect(tab).toMatchObject({ kind: 'markdown', path: PATH, threadId: 'thread-agent', content: '# Plan\n' });
});

test('a review report resolves under .exec/reviews in the same worktree', async () => {
  await open({ threadId: 'thread-agent', reviewFile: '20261003-143015-k3x9.md' });
  expect(mocks.resolve).toHaveBeenCalledWith('thread-agent', '.exec/reviews/20261003-143015-k3x9.md');
  mocks.resolve.mockResolvedValueOnce(null);
  await expect(open({ threadId: 'thread-agent', reviewFile: 'gone.md' }))
    .rejects.toThrow('That review is not in this plan\'s workspace.');
});

test('in the active chat it opens the file without switching', async () => {
  await open({ threadId: 'thread-active', folder: 'EXE-42-port', file: 'plan.md' });
  expect(calls).toEqual(['explicit:thread-active', 'route:live', 'tabs']);
});

test('a missing or non-editable file fails before anything changes', async () => {
  mocks.resolve.mockResolvedValueOnce(null);
  await expect(open({ threadId: 'thread-agent', folder: 'EXE-42-port', file: 'plan.md' }))
    .rejects.toThrow('That plan file is not in this plan\'s workspace.');
  mocks.metadata.mockResolvedValueOnce({ mode: 'binary' });
  await expect(open({ threadId: 'thread-agent', folder: 'EXE-42-port', file: 'plan.md' }))
    .rejects.toThrow('That plan file cannot be edited here.');

  expect(calls).toEqual([]);
  expect(tabs.tabs).toEqual([]);
});

test.each(['newer destination', 'account change', 'unmount'] as const)(
  'a pending Plan file open cannot record or reveal after %s', async (change) => {
    let navigation!: ReturnType<typeof useRepositoryUserNavigation>;
    let release!: (value: { content: string }) => void;
    let lifetime = 'account-a:plans';
    const errors = vi.fn();
    recordNavigation.mockClear();
    mocks.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    function ScopedProbe() {
      navigation = useRepositoryUserNavigation([
        { id: 'thread-agent', repositoryId: 'repo' }, { id: 'thread-newer', repositoryId: 'repo' },
      ] as never, errors, lifetime);
      open = useOpenPlanInWorkspace({ ...ports,
        captureExplicitThreadAction: navigation.captureExplicitThreadAction }).openPlanInWorkspace;
      return null;
    }
    await act(async () => root.render(<ScopedProbe />));
    const pending = open({ threadId: 'thread-agent', folder: 'EXE-42-port', file: 'plan.md' });
    await vi.waitFor(() => expect(mocks.read).toHaveBeenCalled());
    if (change === 'newer destination') await navigation.runExplicitThreadAction('thread-newer', () => calls.push('newer'));
    else if (change === 'account change') { lifetime = 'account-b:home'; await act(async () => root.render(<ScopedProbe />)); }
    else await act(async () => root.unmount());
    release({ content: '# Old plan' });
    await pending;
    expect(recordNavigation.mock.calls).toEqual(change === 'newer destination' ? [['repo', 'thread-newer']] : []);
    expect(calls).toEqual(change === 'newer destination' ? ['newer'] : []);
    expect(errors).not.toHaveBeenCalled();
  },
);

test('closing or switching the plan drawer before file read or thread record finishes cancels navigation', async () => {
  let releaseRead!: (value: { content: string }) => void;
  let drawerCurrent = true;
  mocks.read.mockImplementationOnce(() => new Promise((resolve) => { releaseRead = resolve; }));

  const pendingRead = (open as (target: Parameters<typeof open>[0], isCurrent?: () => boolean) => Promise<void>)(
    { threadId: 'thread-agent', folder: 'EXE-1-x', file: 'plan.md' },
    () => drawerCurrent,
  );
  await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
  drawerCurrent = false;
  releaseRead({ content: '# Plan 1\n' });
  await pendingRead;

  expect(calls).toEqual([]);
  expect(tabs.tabs).toEqual([]);

  let rejectRecord!: (reason: Error) => void;
  let secondCurrent = true;
  const scopedPorts: OpenPlanInWorkspacePorts = {
    ...ports,
    captureExplicitThreadAction: () => ({
      current: () => true,
      recordThreadUse: (threadId) => new Promise((_, reject) => {
        calls.push(`explicit:${threadId}`);
        rejectRecord = reject;
      }),
    }),
  };
  function RecordProbe(): null {
    open = useOpenPlanInWorkspace(scopedPorts).openPlanInWorkspace;
    return null;
  }
  await act(async () => root.render(<RecordProbe />));
  const pendingRecord = (open as (target: Parameters<typeof open>[0], isCurrent?: () => boolean) => Promise<void>)(
    { threadId: 'thread-agent', folder: 'EXE-1-x', file: 'plan.md' },
    () => secondCurrent,
  );
  await vi.waitFor(() => expect(calls).toEqual(['explicit:thread-agent']));
  secondCurrent = false;
  rejectRecord(new Error('stale failure'));
  await expect(pendingRecord).resolves.toBeUndefined();
  expect(calls).toEqual(['explicit:thread-agent']);
  expect(tabs.tabs).toEqual([]);
});
