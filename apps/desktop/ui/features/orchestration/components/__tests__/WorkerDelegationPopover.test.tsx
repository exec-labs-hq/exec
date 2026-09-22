import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkerView } from '../../model/contracts.js';
import { WorkerDelegationPopover } from '../WorkerDelegationPopover.js';

function mockWorker(
  id: string,
  title: string,
  roleName: string,
  liveness: WorkerView['liveness'] = 'ready',
): WorkerView {
  return {
    id,
    parentWorkerId: 'root',
    role: 'worker',
    headline: `${title} working on task`,
    roleId: `role-${id}`,
    roleName,
    planner: false,
    title,
    mutationCapability: 'read_only',
    liveness,
    generation: 1,
    interfaceMode: 'managed',
    harnessId: 'claude_code',
    modelId: null,
    conversationId: `${id}-conv`,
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

describe('WorkerDelegationPopover', () => {
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    anchor = document.createElement('button');
    anchor.getBoundingClientRect = () => new DOMRect(200, 40, 80, 28);
    document.body.append(host, anchor);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
  });

  it('renders delegated workers list with status tokens and navigates on click', async () => {
    const onOpenWorker = vi.fn();
    const onClose = vi.fn();
    const workers = [
      mockWorker('w1', 'Parser Worker', 'AST Specialist', 'working'),
      mockWorker('w2', 'Auth Worker', 'Security Reviewer', 'needs_parent'),
    ];

    await act(async () => {
      root.render(
        <WorkerDelegationPopover
          open={true}
          anchor={anchor}
          workers={workers}
          onClose={onClose}
          onOpenWorker={onOpenWorker}
        />,
      );
    });

    const menu = document.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu?.textContent).toContain('Delegated workers');
    expect(menu?.textContent).toContain('2 agents');
    expect(menu?.textContent).toContain('Parser Worker');
    expect(menu?.textContent).toContain('Auth Worker');

    const items = document.querySelectorAll('[role="menuitem"]');
    expect(items).toHaveLength(2);

    await act(async () => {
      (items[0] as HTMLButtonElement).click();
    });

    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenWorker).toHaveBeenCalledWith(workers[0]);
  });
});
