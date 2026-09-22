import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RunView, WorkerView } from '../../model/contracts.js';
import { orchestrationTreeContext } from '../../model/tree.js';
import { ContextDetailModal } from '../ContextDetailModal.js';

type DurableWorker = WorkerView & {
  parentWorkerId: string | null;
  role: 'orchestrator' | 'worker';
  headline: string | null;
};

function createWorker(
  id: string,
  parentWorkerId: string | null,
  role: DurableWorker['role'],
  overrides: Partial<WorkerView> = {},
): DurableWorker {
  return {
    id,
    parentWorkerId,
    role,
    headline: `${id} truncated headline...`,
    roleId: `role-${id}`,
    roleName: id,
    planner: false,
    title: `Worker ${id}`,
    mutationCapability: 'read_only',
    liveness: 'ready',
    generation: 1,
    interfaceMode: 'managed',
    harnessId: 'codex',
    modelId: null,
    conversationId: `${id}-conversation`,
    lastActivity: null,
    latestReport: null,
    task: null,
    lastEventAtMs: 0,
    startedAtMs: 0,
    endedAtMs: null,
    mayHaveMutated: false,
    failureCode: null,
    holdsWriteLease: false,
    ...overrides,
  };
}

describe('ContextDetailModal', () => {
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    anchor = document.createElement('button');
    anchor.getBoundingClientRect = () => new DOMRect(100, 30, 120, 24);
    document.body.append(host, anchor);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
  });

  it('prioritizes full latestReport over truncated headline for workers', () => {
    const fullReport = 'Full untruncated report with complete analysis and findings.';
    const run: RunView = {
      runId: 'run-1',
      threadId: 'thread-1',
      parentConversationId: 'root-conversation',
      parentTitle: 'Root',
      createdAtMs: 0,
      planDecision: null,
      workers: [
        createWorker('root', null, 'orchestrator'),
        createWorker('investigate', 'root', 'worker', {
          headline: 'Repo investigation complete. Truncated...',
          latestReport: fullReport,
        }),
      ],
    };

    const treeContext = orchestrationTreeContext(run, 'investigate-conversation');
    if (!treeContext) throw new Error('Expected tree context');

    act(() => {
      root.render(
        createElement(ContextDetailModal, {
          context: treeContext,
          anchor,
          open: true,
          onClose: () => {},
        }),
      );
    });

    const bodyHtml = document.body.innerHTML;
    expect(bodyHtml).toContain(fullReport);
    expect(bodyHtml).not.toContain('Repo investigation complete. Truncated...');
    expect(bodyHtml).toContain('exec-scrollable');
    expect(bodyHtml).toContain('max-h-56');
  });

  it('falls back to worker.task when latestReport is not yet available', () => {
    const assignedTask = 'Investigate full repository architecture and document schema.';
    const run: RunView = {
      runId: 'run-1',
      threadId: 'thread-1',
      parentConversationId: 'root-conversation',
      parentTitle: 'Root',
      createdAtMs: 0,
      planDecision: null,
      workers: [
        createWorker('root', null, 'orchestrator'),
        createWorker('investigate', 'root', 'worker', {
          headline: 'Starting worker...',
          latestReport: null,
          task: assignedTask,
        }),
      ],
    };

    const treeContext = orchestrationTreeContext(run, 'investigate-conversation');
    if (!treeContext) throw new Error('Expected tree context');

    act(() => {
      root.render(
        createElement(ContextDetailModal, {
          context: treeContext,
          anchor,
          open: true,
          onClose: () => {},
        }),
      );
    });

    const bodyHtml = document.body.innerHTML;
    expect(bodyHtml).toContain(assignedTask);
  });
});
