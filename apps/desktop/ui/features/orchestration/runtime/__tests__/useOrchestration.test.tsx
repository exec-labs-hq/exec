import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunView, WorkerView } from '../../model/contracts.js';
import { OrchestrationProvider, useOrchestration, type OrchestrationContextValue } from '../useOrchestration.js';

const listActive = vi.fn();
vi.mock('../../api.js', () => ({ orchestrationListActive: () => listActive() }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: async () => () => undefined }));

function worker(id: string, role: WorkerView['role']): WorkerView {
  return {
    id, parentWorkerId: role === 'orchestrator' ? null : 'root', role, headline: null, roleId: 'r',
    roleName: 'Role', planner: false, title: id, mutationCapability: 'read_only', liveness: 'working',
    generation: 1, interfaceMode: 'terminal', harnessId: 'antigravity', modelId: null, conversationId: null,
    lastActivity: null, latestReport: null, lastEventAtMs: 0, startedAtMs: 0, endedAtMs: null,
    mayHaveMutated: false, failureCode: null, holdsWriteLease: false,
  };
}

const run = (runId: string, createdAtMs: number, workers: WorkerView[]): RunView => ({
  runId, threadId: 'wt-ikf4j', parentConversationId: `chat-${runId}`, parentTitle: 'Chat', createdAtMs,
  planDecision: null, workers,
});

describe('OrchestrationProvider', () => {
  let host: HTMLDivElement;
  let root: Root;
  let latest: OrchestrationContextValue;
  function Probe(): null {
    latest = useOrchestration();
    return null;
  }

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('stands for a worktree by the swarm that was just started, not by the oldest idle run in it', async () => {
    // The daemon lists every open run, oldest first. This is the shape of the worktree where the
    // newest swarm's workers never got tabs: a root-only run from days ago came first.
    listActive.mockResolvedValue([
      run('legacy-no-workers', 1, []),
      run('root-only-days-ago', 2, [worker('r1', 'orchestrator')]),
      run('earlier-swarm', 3, [worker('r2', 'orchestrator'), worker('old-builder', 'worker')]),
      run('just-started', 4, [worker('r3', 'orchestrator'), worker('rl_landscape', 'worker'), worker('builder', 'worker')]),
    ]);
    await act(async () => root.render(createElement(OrchestrationProvider, null, createElement(Probe))));
    expect(latest.runsByThread.get('wt-ikf4j')?.runId).toBe('just-started');
  });
  it('retains an explicit external selection across refreshes and falls back after retirement', async () => {
    const first = { ...run('external-1', 1, []), parentConversationId: null, externalSessionId: 'session-1' };
    const second = { ...first, runId: 'external-2', externalSessionId: 'session-2', createdAtMs: 2 };
    listActive.mockResolvedValue([first, second]);
    await act(async () => root.render(createElement(OrchestrationProvider, null, createElement(Probe))));
    await act(async () => latest.selectRun?.(first.threadId, first.runId));
    expect(latest.runsByThread.get(first.threadId)?.runId).toBe(first.runId);
    await act(async () => latest.refresh());
    expect(latest.runsByThread.get(first.threadId)?.runId).toBe(first.runId);
    listActive.mockResolvedValue([second]);
    await act(async () => latest.refresh());
    expect(latest.runsByThread.get(first.threadId)?.runId).toBe(second.runId);
  });

});
