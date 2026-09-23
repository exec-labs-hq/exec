import { describe, expect, it } from 'vitest';

import type { RunView, WorkerLiveness, WorkerView } from '../../../../orchestration/model/contracts.js';
import { deriveWorktreeStatus, formatDiffCount, workerItems } from '../worktree-activity.js';

function worker(id: string, liveness: WorkerLiveness): WorkerView {
  return {
    id,
    roleId: 'builtin_investigator',
    roleName: 'Investigator',
    planner: false,
    title: 'repo-purpose',
    mutationCapability: 'read_only',
    liveness,
    generation: 1,
    parentWorkerId: null,
    role: 'worker',
    headline: null,
    interfaceMode: 'managed',
    harnessId: 'codex',
    modelId: null,
    conversationId: `conversation-${id}`,
    lastActivity: null,
    latestReport: null,
    lastEventAtMs: 0,
    startedAtMs: 0,
    endedAtMs: null,
    mayHaveMutated: false,
    failureCode: null,
    holdsWriteLease: false,
  };
}

function run(workers: WorkerView[]): RunView {
  return {
    runId: 'run-1',
    threadId: 'thread-1',
    parentConversationId: 'parent-1',
    parentTitle: 'Parent',
    createdAtMs: 0,
    planDecision: null,
    workers,
  };
}

describe('workerItems', () => {
  it('reports nothing when a worktree has no run', () => {
    expect(workerItems(undefined)).toEqual([]);
  });

  it('never invents an agent for a run with no workers', () => {
    expect(workerItems(run([]))).toEqual([]);
  });

  it('carries the real worker identity through to the popover', () => {
    const [item] = workerItems(run([worker('worker-1', 'working')]));

    expect(item).toMatchObject({
      id: 'worker-1',
      harnessId: 'codex',
      roleName: 'Investigator',
      status: 'working',
      statusLabel: 'Working',
      conversationId: 'conversation-worker-1',
    });
  });

  it('maps thread coding agents when no run exists', () => {
    const items = workerItems(undefined, ['claude_code', 'codex']);
    expect(items).toEqual([
      {
        id: 'agent-claude_code',
        harnessId: 'claude_code',
        roleName: 'Claude Code',
        title: 'Chat session',
        status: 'idle',
        statusLabel: 'Done',
        conversationId: null,
      },
      {
        id: 'agent-codex',
        harnessId: 'codex',
        roleName: 'Codex',
        title: 'Chat session',
        status: 'idle',
        statusLabel: 'Done',
        conversationId: null,
      },
    ]);
  });
});

describe('deriveWorktreeStatus', () => {
  it('is ready, not parked, when there is no delegated work at all', () => {
    expect(deriveWorktreeStatus(undefined, null, [])).toEqual({ state: 'ready', label: 'Done' });
  });

  it('asks for attention when a worker needs the parent', () => {
    const active = run([worker('worker-1', 'needs_parent')]);

    expect(deriveWorktreeStatus(active, null, workerItems(active)).state).toBe('attention');
  });

  it('asks for attention when a worker failed', () => {
    const active = run([worker('worker-1', 'failed')]);

    expect(deriveWorktreeStatus(active, null, workerItems(active)).state).toBe('attention');
  });

  it('is working while any worker is working', () => {
    const active = run([worker('worker-1', 'working'), worker('worker-2', 'ready')]);

    expect(deriveWorktreeStatus(active, null, workerItems(active)).state).toBe('working');
  });

  it('is working while the thread itself is busy without any worker', () => {
    expect(deriveWorktreeStatus(undefined, { activity: 'turn' }, []).state).toBe('working');
  });

  it('parks a run whose workers have all settled', () => {
    const active = run([worker('worker-1', 'ready'), worker('worker-2', 'stopped')]);

    expect(deriveWorktreeStatus(active, null, workerItems(active)).state).toBe('parked');
  });
});

describe('formatDiffCount', () => {
  it('formats small line numbers verbatim', () => {
    expect(formatDiffCount(0)).toBe('0');
    expect(formatDiffCount(1)).toBe('1');
    expect(formatDiffCount(42)).toBe('42');
    expect(formatDiffCount(999)).toBe('999');
  });

  it('formats thousands with k notation', () => {
    expect(formatDiffCount(1000)).toBe('1k');
    expect(formatDiffCount(1200)).toBe('1.2k');
    expect(formatDiffCount(2000)).toBe('2k');
    expect(formatDiffCount(10000)).toBe('10k');
    expect(formatDiffCount(52000)).toBe('52k');
    expect(formatDiffCount(100000)).toBe('100k');
  });

  it('formats millions with m notation', () => {
    expect(formatDiffCount(1000000)).toBe('1m');
    expect(formatDiffCount(1500000)).toBe('1.5m');
  });
});
