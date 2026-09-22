import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunView, WorkerView } from '../../model/contracts.js';
import { OrchestrationTreePanel } from '../OrchestrationTreePanel.js';

function worker(
  id: string,
  parentWorkerId: string | null,
  role: WorkerView['role'],
  liveness: WorkerView['liveness'] = 'ready',
): WorkerView {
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

describe('OrchestrationTreePanel', () => {
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    anchor = document.createElement('button');
    anchor.getBoundingClientRect = () => new DOMRect(100, 20, 60, 20);
    document.body.append(host, anchor);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
  });

  it('renders only direct rows until an orchestrator is expanded, then opens its selected worker', async () => {
    const onOpenNode = vi.fn();
    const onClose = vi.fn();
    await act(async () => {
      root.render(<OrchestrationTreePanel run={run} anchor={anchor} onClose={onClose} onOpenNode={onOpenNode} />);
    });

    const panel = document.querySelector('[role="dialog"]');
    expect(panel?.textContent).toContain('invoicing');
    expect(panel?.textContent).not.toContain('pdf headline');
    const expand = Array.from(document.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Expand invoicing');
    expect(expand).toBeTruthy();

    await act(async () => expand?.click());
    expect(panel?.textContent).toContain('pdf headline');
    const pdf = Array.from(document.querySelectorAll<HTMLElement>('[role="treeitem"]')).find((item) => item.textContent?.includes('pdf'));
    expect(pdf).toBeTruthy();

    await act(async () => pdf?.click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenNode).toHaveBeenCalledWith(expect.objectContaining({ id: 'pdf' }));
  });
});
