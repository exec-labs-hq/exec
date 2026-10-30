import { WorkspaceChrome } from '../../../features/workspace/public.js';
import { OrchestrationContextBarHost } from '../../../features/orchestration/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { delegatedWorkerOpener } from './runtime/delegatedWorkerOpener.js';

export function ConsoleWorkspaceChromeRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, root, workspace } = ports;
  const openWorker = delegatedWorkerOpener({
    activeThreadId: workspace.activeThread?.id ?? null,
    openSavedConversation: conversation.openSavedConversation,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
  });
  return (
    <WorkspaceChrome
      isLive={root.routeState.isLive}
      hasActiveThread={workspace.activeThread !== null}
      hasWorkspaceSplit={workspace.hasWorkspaceSplit}
      renderTabStrip={() => ports.render.renderWorkspaceTabStrip(
        workspace.workspaceTabs.tabs,
        workspace.workspaceTabs.activeId,
      )}
      renderContextBar={() => (
        <OrchestrationContextBarHost
          activeTab={workspace.activeWorkspaceTab}
          activeConversationId={workspace.activeWorkspaceTab?.kind === 'chat'
            ? workspace.activeWorkspaceTab.sessionId
            : null}
          onOpenConversation={(conversationId) => { void conversation.openSavedConversation({ conversationId }); }}
          onOpenWorker={openWorker}
        />
      )}
    />
  );
}
