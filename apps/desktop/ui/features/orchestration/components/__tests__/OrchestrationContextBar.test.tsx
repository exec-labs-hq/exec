import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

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
  it('renders the agents and the one state to notice in a single row', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('root-conversation'),
    }));

    expect(html).toContain('h-6');
    expect(html).toContain('2 agents');
    expect(html).toContain('1 working');
    expect(html).not.toContain('animate-pulse');
    expect(html).not.toContain('2 Delegated');
  });

  it('leads with the logo of the agents at work, and has no separate View button', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('root-conversation'),
      onView: () => {},
    }));

    expect(html).toContain('/harness-assets/codex');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('>View<');
  });

  it('offers a quiet dismiss control and no elapsed time', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('root-conversation'),
      onDismiss: () => {},
    }));

    expect(html).toContain('aria-label="Dismiss context"');
    expect(html).toContain('data-variant="ghost"');
    expect(html).not.toMatch(/\d+[hm]\b/u);
  });

  it('opens the agents panel on click and never opens a second popover on hover', async () => {
    const onView = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => root.render(createElement(OrchestrationContextBar, {
      context: context('root-conversation'),
      onView,
    })));

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(trigger.getAttribute('aria-label')).toContain('1 working');
    expect(trigger.getAttribute('aria-label')).toContain('1 done');
    expect(trigger.textContent).toBe('1/2');
    await act(async () => { trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => trigger.click());
    expect(onView).toHaveBeenCalledWith(trigger);

    await act(async () => root.unmount());
    host.remove();
  });

  it('shows both the parent chip and its own direct-child summary for a sub-orchestrator', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('invoicing-conversation'),
      onOpenParent: () => {},
    }));

    expect(html).toContain('aria-label="Open parent root"');
    expect(html).toContain('1 agent');
    expect(html).toContain('1 needs you');
    expect(html).not.toContain('1 Delegated');
  });

  it('shows a leaf worker as upward context and offers a preview-first worker stop', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('pdf-conversation'),
      onOpenParent: () => {},
      onRequestStop: () => {},
    }));

    expect(html).toContain('aria-label="Open parent invoicing"');
    expect(html).toContain('pdf headline');
    expect(html).toContain('Needs you');
    expect(html).toContain('Stop worker');
    expect(html).not.toContain('>View<');
  });

  it('uses scope-specific labels for root and sub-orchestrator stop actions', () => {
    const rootContext = context('root-conversation');
    rootContext.node.worker.liveness = 'waiting_for_children';
    const rootHtml = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: rootContext,
      onRequestStop: () => {},
    }));
    const branchHtml = renderToStaticMarkup(createElement(OrchestrationContextBar, {
      context: context('invoicing-conversation'),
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
      onRequestStop: () => {},
    }));

    expect(branchContext.shape).toBe('leaf');
    expect(html).toContain('Stop branch');
    expect(html).not.toContain('Stop worker');
  });

  it('shows failures as an icon and count while keeping a descriptive accessible name', async () => {
    const failed = context('root-conversation');
    failed.children.forEach((child) => { child.worker.liveness = 'failed'; });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(OrchestrationContextBar, { context: failed, onView: () => {} })));
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(trigger.textContent).toBe('2');
    expect(trigger.getAttribute('aria-label')).toContain('2 failed. Show agents');
    expect(trigger.querySelector('[role="img"][aria-label="2 failed"] svg')).not.toBeNull();
    await act(async () => root.unmount());
    host.remove();
  });
});
