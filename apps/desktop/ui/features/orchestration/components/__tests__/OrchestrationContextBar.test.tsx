import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { RunView, WorkerView } from '../../model/contracts.js';
import { orchestrationTreeContext } from '../../model/tree.js';
import { OrchestrationContextBar } from '../OrchestrationContextBar.js';

type DurableWorker = WorkerView & {
  parentWorkerId: string | null;
  role: 'orchestrator' | 'worker';
  headline: string | null;
};

function worker(id: string, parentWorkerId: string | null, role: DurableWorker['role'], liveness: WorkerView['liveness'] = 'ready'): DurableWorker {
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

function context(conversationId: string) {
  const run: RunView = {
    runId: 'run-1',
    threadId: 'thread-1',
    parentConversationId: 'root-conversation',
    parentTitle: 'Root',
    createdAtMs: 0,
    planDecision: null,
    workers: [
      worker('root', null, 'orchestrator'),
      worker('invoicing', 'root', 'orchestrator', 'working'),
      worker('payments', 'root', 'orchestrator'),
      worker('pdf', 'invoicing', 'worker', 'needs_parent'),
    ],
  };
  const value = orchestrationTreeContext(run, conversationId);
  if (!value) throw new Error('Expected a durable tree context');
  return value;
}

describe('OrchestrationContextBar', () => {
  it('renders the parent summary in one fixed 32px context row', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('root-conversation'),
      nowMs: 0,
    }));

    expect(html).toContain('h-8');
    expect(html).toContain('root headline');
    expect(html).not.toContain('2 Delegated');
  });

  it('shows both the parent chip and its own direct-child summary for a sub-orchestrator', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('invoicing-conversation'),
      nowMs: 0,
      onOpenParent: () => {},
    }));

    expect(html).toContain('aria-label="Open parent root"');
    expect(html).toContain('invoicing headline');
    expect(html).not.toContain('1 Delegated');
  });

  it('shows a leaf worker as upward context and offers a preview-first worker stop', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('pdf-conversation'),
      nowMs: 0,
      onOpenParent: () => {},
      onRequestStop: () => {},
    }));

    expect(html).toContain('aria-label="Open parent invoicing"');
    expect(html).toContain('needs you · pdf headline');
    expect(html).toContain('Stop worker');
    expect(html).not.toContain('>View<');
  });

  it('uses scope-specific labels for root and sub-orchestrator stop actions', () => {
    const rootContext = context('root-conversation');
    rootContext.node.worker.liveness = 'waiting_for_children';
    const rootHtml = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: rootContext,
      nowMs: 0,
      onRequestStop: () => {},
    }));
    const branchHtml = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('invoicing-conversation'),
      nowMs: 0,
      onRequestStop: () => {},
    }));

    expect(rootHtml).toContain('Stop all work');
    expect(branchHtml).toContain('Stop branch');
  });

  it('keeps a childless sub-orchestrator as a branch stop target', () => {
    const run: RunView = {
      runId: 'run-2',
      threadId: 'thread-2',
      parentConversationId: 'root-conversation',
      parentTitle: 'Root',
      createdAtMs: 0,
      planDecision: null,
      workers: [
        worker('root', null, 'orchestrator', 'waiting_for_children'),
        worker('branch', 'root', 'orchestrator', 'working'),
      ],
    };
    const branchContext = orchestrationTreeContext(run, 'branch-conversation');
    if (!branchContext) throw new Error('Expected a sub-orchestrator context');

    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: branchContext,
      nowMs: 0,
      onRequestStop: () => {},
    }));

    expect(branchContext.shape).toBe('leaf');
    expect(html).toContain('Stop branch');
    expect(html).not.toContain('Stop worker');
  });
});
