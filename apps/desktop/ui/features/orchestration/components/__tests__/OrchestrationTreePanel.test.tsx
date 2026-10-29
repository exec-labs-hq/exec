import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunView, WorkerView } from '../../model/contracts.js';
import { OrchestrationContextForTests } from '../../runtime/useOrchestration.js';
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

  it('reserves the toggle column once and indents only the visible descendants', async () => {
    await act(async () => {
      root.render(<OrchestrationTreePanel run={run} anchor={anchor} onClose={vi.fn()} onOpenNode={vi.fn()} />);
    });

    let rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows).toHaveLength(2);
    // The arrow or its spacer lives in the flex row. Padding is only the outer gutter.
    expect(rows.map((row) => row.style.paddingLeft)).toEqual(['12px', '12px']);
    expect(rows.map((row) => row.getAttribute('aria-level'))).toEqual(['1', '1']);

    const expand = document.querySelector<HTMLButtonElement>('button[aria-label="Expand invoicing"]');
    await act(async () => expand?.click());
    rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((row) => row.style.paddingLeft)).toEqual(['12px', '28px', '12px']);
    expect(rows.map((row) => row.getAttribute('aria-level'))).toEqual(['1', '2', '1']);
  });

  it('keeps a flat list at the same outer gutter without reserving an expand column', async () => {
    const flatRun = { ...run, workers: run.workers.filter((row) => row.id !== 'pdf') };
    await act(async () => {
      root.render(<OrchestrationTreePanel run={flatRun} anchor={anchor} onClose={vi.fn()} onOpenNode={vi.fn()} />);
    });

    const rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((row) => row.style.paddingLeft)).toEqual(['12px', '12px']);
    expect(rows.every((row) => row.firstElementChild?.tagName === 'IMG')).toBe(true);
  });
  it('lets a person select simultaneous external runs and keeps real child navigation', async () => {
    const first: RunView = { ...run, runId: 'external-1', parentConversationId: null,
      externalSessionId: 'session-1', externalClientLabel: 'Cursor project', externalConnectionState: 'active',
      workers: [{ ...worker('root-a', null, 'orchestrator'), interfaceMode: 'external', harnessId: null, conversationId: null },
        worker('child-a', 'root-a', 'worker')],
    };
    const second: RunView = { ...first, runId: 'external-2', externalSessionId: 'session-2', externalClientLabel: 'VS Code project', externalConnectionState: 'needs_attention',
      workers: [{ ...worker('root-b', null, 'orchestrator'), interfaceMode: 'external', harnessId: null, conversationId: null },
        worker('child-b', 'root-b', 'worker')],
    };
    const open = vi.fn();
    const selectRun = vi.fn();
    await act(async () => root.render(<OrchestrationContextForTests.Provider value={{
      runs: [first, second], runsByThread: new Map([[first.threadId, first]]), selectRun,
      nowMs: 0, refresh: vi.fn(), dismissContextBar: vi.fn(), isContextBarDismissed: () => false,
      agentsPanelThreadId: null, requestAgentsPanel: vi.fn(), clearAgentsPanelRequest: vi.fn(),
    }}><OrchestrationTreePanel run={first} anchor={anchor} onClose={vi.fn()} onOpenNode={open} /></OrchestrationContextForTests.Provider>));
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Active run"]')!;
    expect(select.options).toHaveLength(2);
    await act(async () => { select.value = 'external-2'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(selectRun).toHaveBeenCalledWith(first.threadId, 'external-2');
    const panel = document.querySelector('[role="dialog"]')!;
    expect(panel.textContent).toContain('VS Code project');
    expect(panel.textContent).toContain('Needs attention');
    expect(panel.textContent).not.toContain('needs_attention');
    expect(panel.textContent).toContain('child-b');
    expect(panel.textContent).not.toContain('child-a');
    await act(async () => document.querySelector<HTMLElement>('[role="treeitem"]')!.click());
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'child-b', conversationId: 'child-b-conversation' }));
  });

});
