import { describe, expect, it } from 'vitest';

import type { RunView, WorkerLiveness, WorkerView } from '../contracts.js';
import {
  directChildrenSummary,
  orchestrationRunTree,
  orchestrationTreeContext,
  rollupLiveness,
} from '../tree.js';

type DurableWorker = WorkerView & {
  parentWorkerId: string | null;
  role: 'orchestrator' | 'worker';
  headline: string | null;
};

function worker(
  id: string,
  parentWorkerId: string | null,
  role: DurableWorker['role'],
  liveness: WorkerLiveness = 'ready',
): DurableWorker {
  return {
    id,
    parentWorkerId,
    role,
    headline: `${id} headline`,
    roleId: `role-${id}`,
    roleName: id,
    planner: false,
    title: id,
    mutationCapability: 'read_only',
    liveness,
    generation: 1,
    interfaceMode: 'managed',
    harnessId: 'codex',
    modelId: null,
    conversationId: `${id}-conversation`,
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
    parentConversationId: 'root-conversation',
    parentTitle: 'Root',
    createdAtMs: 0,
    planDecision: null,
    workers,
  };
}

describe('orchestrationRunTree', () => {
  it('only accepts the durable parent, role, and headline fields', () => {
    const legacy = worker('root', null, 'orchestrator');
    delete (legacy as Partial<DurableWorker>).parentWorkerId;

    expect(orchestrationRunTree(run([legacy]))).toBeNull();
  });

  it('keeps direct children separate from deeper descendants', () => {
    const tree = orchestrationRunTree(run([
      worker('root', null, 'orchestrator'),
      worker('invoicing', 'root', 'orchestrator', 'working'),
      worker('payments', 'root', 'orchestrator'),
      worker('pdf', 'invoicing', 'worker', 'needs_parent'),
    ]));

    expect(tree?.root.children.map((node) => node.worker.id)).toEqual(['invoicing', 'payments']);
    expect(directChildrenSummary(tree?.root.children ?? [])).toBe('2 areas · invoicing working · payments ready');
    expect(rollupLiveness(tree!.root)).toBe('needs_parent');
  });

  it('shows durable stopping ahead of ordinary active work without hiding waiting', () => {
    const tree = orchestrationRunTree(run([
      worker('root', null, 'orchestrator', 'waiting_for_children'),
      worker('worker', 'root', 'worker', 'stopping'),
    ]));

    expect(tree?.root.worker.liveness).toBe('waiting_for_children');
    expect(rollupLiveness(tree!.root)).toBe('stopping');
  });

  it('returns the parent, sub-orchestrator, and leaf presentations from the same durable tree', () => {
    const snapshot = run([
      worker('root', null, 'orchestrator'),
      worker('invoicing', 'root', 'orchestrator', 'working'),
      worker('pdf', 'invoicing', 'worker', 'working'),
    ]);

    expect(orchestrationTreeContext(snapshot, 'root-conversation')?.shape).toBe('parent');
    expect(orchestrationTreeContext(snapshot, 'invoicing-conversation')?.shape).toBe('sub-orchestrator');
    expect(orchestrationTreeContext(snapshot, 'pdf-conversation')?.shape).toBe('leaf');
    expect(orchestrationTreeContext(snapshot, 'pdf')?.shape).toBe('leaf');
    expect(orchestrationTreeContext(snapshot, 'pdf')?.parent?.worker.id).toBe('invoicing');
  });

  it('rejects a stale or malformed hierarchy instead of re-parenting it in the UI', () => {
    expect(orchestrationRunTree(run([
      worker('root', null, 'orchestrator'),
      worker('orphan', 'missing', 'worker'),
    ]))).toBeNull();
    expect(orchestrationRunTree(run([
      worker('root', null, 'orchestrator'),
      worker('one', 'root', 'orchestrator'),
      worker('two', 'one', 'orchestrator'),
      worker('three', 'two', 'orchestrator'),
      worker('four', 'three', 'worker'),
    ]))).toBeNull();
  });
});
