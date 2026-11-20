import { useMemo } from 'react';

import { updateCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { StudioWorkspaceProvider } from '../../studio/public.js';
import type { TaskResourcePanelController } from '../runtime/useTaskResourcePanel.js';

/**
 * The panel's own Canvas owner, scoped to this account and chat. It admits only canvases the panel
 * holds, and reports renames and saves back to those entries, so a personal Canvas never shares a
 * lifetime with the project's tabs.
 */
export function TaskResourceScope({ controller, accountId, conversationId, onMutate, children }: {
  controller: TaskResourcePanelController;
  accountId: string | null;
  conversationId: string;
  onMutate?: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const { entries } = controller.state;
  const tabs = useMemo(
    () => entries.flatMap((entry) => (entry.tab?.kind === 'canvas' ? [entry.tab as CanvasWorkspaceTab] : [])),
    [entries],
  );
  const accountKey = accountId ?? 'signed-out';
  return (
    <StudioWorkspaceProvider
      tabs={tabs}
      accountKey={accountKey}
      lifetimeKey={JSON.stringify([accountKey, conversationId])}
      onTabChange={({ tabId, ...change }) => {
        const entry = controller.state.entries.find((item) => item.tab?.id === tabId);
        if (entry) controller.patchTab(entry.key, (tab) =>
          updateCanvasTab({ tabs: [tab], activeId: tab.id }, tabId, change).tabs[0] ?? tab);
        onMutate?.();
      }}
    >
      {children}
    </StudioWorkspaceProvider>
  );
}
