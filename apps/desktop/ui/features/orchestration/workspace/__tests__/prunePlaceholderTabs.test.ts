import { describe, expect, it } from 'vitest';

import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { RunView, WorkerView } from '../../model/contracts.js';
import { pruneOrphanedPlaceholderTabs } from '../prunePlaceholderTabs.js';

const run = (workerIds: string[]): RunView => ({
  runId: 'run-1', threadId: 'thread-1', parentConversationId: 'root', parentTitle: 'Chat', createdAtMs: 0,
  planDecision: null, workers: workerIds.map((id) => ({ id }) as WorkerView),
});

type Tab = WorkspaceTabsState['tabs'][number];
const delegation = (workerId: string) => ({ workerId, roleName: 'Builder' });
const chat = (id: string, workerId: string, sessionId: string | null, threadId = 'thread-1'): Tab =>
  ({ id, kind: 'chat', title: id, sessionId, threadId, delegation: delegation(workerId) }) as Tab;
const terminal = (id: string, workerId: string, ptyId: string | null): Tab =>
  ({ id, kind: 'terminal', title: id, slotId: ptyId ?? `queued-${workerId}`, threadId: 'thread-1', cwd: '',
    delegation: delegation(workerId), launch: { kind: 'worker', workerId, roleId: 'r', roleName: 'Builder', ptyId } }) as Tab;
const state = (...tabs: Tab[]): WorkspaceTabsState => ({ tabs, activeId: tabs[0]?.id ?? '' });
const ids = (value: WorkspaceTabsState): string[] => value.tabs.map((tab) => tab.id);

describe('pruneOrphanedPlaceholderTabs', () => {
  it('closes an unattached chat or terminal placeholder whose worker is gone', () => {
    const next = pruneOrphanedPlaceholderTabs(
      state(chat('c', 'gone-a', null), terminal('t', 'gone-b', null), chat('keep', 'live', 'conv')),
      run(['live']),
    );
    expect(ids(next)).toEqual(['keep']);
  });

  it('keeps a placeholder whose worker is still listed', () => {
    const before = state(chat('c', 'live', null), terminal('t', 'live', null));
    expect(pruneOrphanedPlaceholderTabs(before, run(['live']))).toBe(before);
  });

  it('keeps anything that attached to a session, and every other thread', () => {
    const before = state(chat('c', 'gone', 'conv'), terminal('t', 'gone', 'pty-1'), chat('other', 'gone', null, 'thread-2'));
    expect(pruneOrphanedPlaceholderTabs(before, run([]))).toBe(before);
  });
});
