import { useRef } from 'react';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useCanvasAgent, useCanvasTabSettle, type CanvasAgent } from '../../../../features/studio/public.js';

/** Owns scoped-run recovery and retirement; the dock submits ordinary chat with Canvas context, not this start API. */
export function useConsoleCanvasAgent({ workspaceTabsRef, accountId }: {
  workspaceTabsRef: { current: WorkspaceTabsState };
  accountId: string | null;
}): { canvasAgent: CanvasAgent; canvasAgentRef: { current: CanvasAgent } } {
  const account = useRef(accountId);
  account.current = accountId;
  const settle = useCanvasTabSettle();
  const readTab = (id: string): CanvasWorkspaceTab | null => {
    const tab = workspaceTabsRef.current.tabs.find((item) => item.id === id);
    return tab?.kind === 'canvas' ? tab : null;
  };
  const canvasAgent = useCanvasAgent({
    readTab,
    accountKey: () => account.current ?? 'signed-out',
    settleTab: async (id) => {
      const tab = readTab(id);
      if (!tab) throw new Error('This canvas is no longer open.');
      await settle(tab);
    },
  });
  const canvasAgentRef = useRef(canvasAgent);
  canvasAgentRef.current = canvasAgent;
  return { canvasAgent, canvasAgentRef };
}
