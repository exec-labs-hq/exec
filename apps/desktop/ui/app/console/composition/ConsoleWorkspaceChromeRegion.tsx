import { WorkspaceChrome } from '../../../features/workspace/public.js';
import { PlanWorkStrip } from '../../../features/plans/public.js';
import { OrchestrationStripHost } from '../../../features/orchestration/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleWorkspaceChromeRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, plans, root, workspace } = ports;
  const planWorkContext = conversation.planWorkContext;
  return (
    <WorkspaceChrome
      isLive={root.routeState.isLive}
      hasActiveThread={workspace.activeThread !== null}
      hasWorkspaceSplit={workspace.hasWorkspaceSplit}
      renderTabStrip={() => ports.render.renderWorkspaceTabStrip(
        workspace.workspaceTabs.tabs,
        workspace.workspaceTabs.activeId,
      )}
      renderPlanWorkStrip={() => planWorkContext && !conversation.isPlanWorkStripDismissed(planWorkContext.planId) && (
        <PlanWorkStrip
          context={planWorkContext}
          onOpenPlan={(planId) => { void plans.openPlanInWorkspace(planId); }}
          onDismiss={() => conversation.dismissPlanWorkStrip(planWorkContext.planId)}
        />
      )}
      renderOrchestrationStrip={() => (
        <OrchestrationStripHost
          activeConversationId={workspace.activeWorkspaceTab?.kind === 'chat'
            ? workspace.activeWorkspaceTab.sessionId
            : null}
          onOpenConversation={(conversationId) => { void conversation.openSavedConversation({ conversationId }); }}
        />
      )}
      planBaseDrift={workspace.activeThread && root.planBaseDrift?.threadId === workspace.activeThread.id
        ? root.planBaseDrift
        : null}
    />
  );
}
