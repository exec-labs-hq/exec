import { WorkspaceChrome } from '../../../features/workspace/public.js';
import { OrchestrationContextBarHost } from '../../../features/orchestration/public.js';
import { revealTab } from '../../../entities/workspace-tab/model/state.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleWorkspaceChromeRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, root, workspace } = ports;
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
          onOpenWorker={(worker) => {
            if (worker.conversationId) {
              void conversation.openSavedConversation({ conversationId: worker.conversationId });
              return;
            }
            workspace.setWorkspaceTabs((current) => revealTab(current, `worker-tab-${worker.id}`));
          }}
        />
      )}
    />
  );
}
