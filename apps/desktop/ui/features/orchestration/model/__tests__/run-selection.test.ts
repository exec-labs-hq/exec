import { describe, expect, it } from 'vitest';

import type { RunView, WorkerView } from '../contracts.js';
import { currentRunPerThread, runBarDismissKey, runForTab, selectedRunsPerThread } from '../run-selection.js';

function worker(id: string, role: WorkerView['role'], overrides: Partial<WorkerView> = {}): WorkerView {
  return {
    id, parentWorkerId: role === 'orchestrator' ? null : 'root', role, headline: null, roleId: 'r',
    roleName: 'Role', planner: false, title: `Title ${id}`, mutationCapability: 'read_only',
    liveness: 'working', generation: 1, interfaceMode: 'managed', harnessId: 'pi', modelId: null,
    conversationId: null, lastActivity: null, latestReport: null, lastEventAtMs: 0, startedAtMs: 0,
    endedAtMs: null, mayHaveMutated: false, failureCode: null, holdsWriteLease: false, ...overrides,
  };
}

function run(runId: string, createdAtMs: number, parent: string, workers: WorkerView[], threadId = 'wt'): RunView {
  return { runId, threadId, parentConversationId: parent, parentTitle: 'Chat', createdAtMs, planDecision: null, workers };
}

const root = (id: string): WorkerView => worker(id, 'orchestrator');

/** The shape of the real worktree: oldest first, many idle roots, then the swarm that just started. */
const REAL_THREAD = [
  run('legacy-empty', 1, 'c0', []),
  run('root-only-oct21', 2, 'c1', [root('r1')]),
  run('old-swarm', 3, 'c2', [root('r2'), worker('w-old', 'worker')]),
  run('new-swarm', 4, 'c3', [root('r3'), worker('w-new', 'worker')]),
  run('chat-that-only-read-the-catalog', 5, 'c4', [root('r4')]),
];

describe('currentRunPerThread', () => {
  it('picks the newest run that delegated, not the oldest one in the worktree', () => {
    expect(currentRunPerThread(REAL_THREAD).get('wt')?.runId).toBe('new-swarm');
  });

  it('does not depend on the order the daemon listed the runs in', () => {
    expect(currentRunPerThread([...REAL_THREAD].reverse()).get('wt')?.runId).toBe('new-swarm');
  });

  it('falls back to the newest run when nothing in the thread has delegated', () => {
    const runs = [run('a', 1, 'c1', [root('r1')]), run('b', 2, 'c2', [root('r2')])];
    expect(currentRunPerThread(runs).get('wt')?.runId).toBe('b');
  });

  it('keeps each thread separate', () => {
    const runs = [run('a', 1, 'c1', [root('r1'), worker('w1', 'worker')], 't1'), run('b', 2, 'c2', [root('r2'), worker('w2', 'worker')], 't2')];
    const result = currentRunPerThread(runs);
    expect([result.get('t1')?.runId, result.get('t2')?.runId]).toEqual(['a', 'b']);
  });
});

describe('runForTab', () => {
  const none = { targetId: null, activeConversationId: null, tabTitle: null };

  it("gives a chat its own run even when an older run lists a worker with the same title", () => {
    const runs = [
      run('old', 1, 'c-old', [root('r1'), worker('w1', 'worker', { title: 'Same title' })]),
      run('mine', 2, 'c-mine', [root('r2')]),
    ];
    const found = runForTab(runs, { targetId: 'c-mine', activeConversationId: 'c-mine', tabTitle: 'Same title' });
    expect(found?.runId).toBe('mine');
  });

  it('gives a worker tab the run that holds the worker', () => {
    const found = runForTab(REAL_THREAD, { ...none, targetId: 'w-old' });
    expect(found?.runId).toBe('old-swarm');
  });

  it('gives a tab that belongs to no run nothing, instead of another chat’s orchestration', () => {
    expect(runForTab(REAL_THREAD, { ...none, activeConversationId: 'brand-new-chat', tabTitle: 'New chat' })).toBeNull();
  });

  it('takes the newest when several runs match at the same step', () => {
    const runs = [
      run('first', 1, 'c1', [root('r1'), worker('w', 'worker', { conversationId: 'shared' })]),
      run('second', 2, 'c2', [root('r2'), worker('w2', 'worker', { conversationId: 'shared' })]),
    ];
    expect(runForTab(runs, { ...none, targetId: 'shared' })?.runId).toBe('second');
  });

  it('does not hand a chat another chat’s run because that chat’s root has the same title', () => {
    const theirRoot = worker('r1', 'orchestrator', { title: 'Same first prompt' });
    const runs = [run('theirs', 1, 'c-theirs', [theirRoot, worker('w1', 'worker')])];
    const found = runForTab(runs, { targetId: 'c-mine', activeConversationId: 'c-mine', tabTitle: 'Same first prompt' });
    expect(found).toBeNull();
  });

  it('falls back to a worker of the same title only when nothing else matches', () => {
    const runs = [run('r', 1, 'c', [root('r1'), worker('w1', 'worker', { title: 'Builder' })])];
    expect(runForTab(runs, { ...none, tabTitle: 'Builder' })?.runId).toBe('r');
  });
});

describe('runBarDismissKey', () => {
  const base = run('run-1', 1, 'c', [root('r'), worker('w1', 'worker')]);

  it('stays the same while nothing new starts, so a closed strip stays closed', () => {
    expect(runBarDismissKey(base)).toBe(runBarDismissKey({ ...base, workers: [...base.workers] }));
  });

  it('changes when another agent starts in the same run, so the strip returns for the new orchestration', () => {
    const next = { ...base, workers: [...base.workers, worker('w2', 'worker')] };
    expect(runBarDismissKey(next)).not.toBe(runBarDismissKey(base));
  });

  it('does not change for an agent that is only queued', () => {
    const queued = { ...base, workers: [...base.workers, worker('q', 'worker', { liveness: 'queued' })] };
    expect(runBarDismissKey(queued)).toBe(runBarDismissKey(base));
  });
});

describe('external run selection', () => {
  it('retains simultaneous external owners and does not associate their root with a chat', () => {
    const first: RunView = { ...run('external-1', 5, 'unused', []), parentConversationId: null, externalSessionId: 'session-1' };
    const second: RunView = { ...first, runId: 'external-2', externalSessionId: 'session-2', createdAtMs: 6 };
    expect(selectedRunsPerThread([first, second], new Map([['wt', 'external-1']])).get('wt')?.runId).toBe('external-1');
    expect(runForTab([first, second], { targetId: null, activeConversationId: null, tabTitle: null })).toBeNull();
    expect(selectedRunsPerThread([second], new Map([['wt', 'external-1']])).get('wt')?.runId).toBe('external-2');
  });
});
