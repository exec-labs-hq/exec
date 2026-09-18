import { WorkspaceScreen } from '../../../features/workspace/public.js';
import { WorkspaceSplitResizeHandle } from '../shell/WorkspaceSplitResizeHandle.js';
import { EmptyWorkspaceWelcome } from '../shell/EmptyWorkspaceWelcome.js';
import { ExecErrorBoundary } from '../shell/ExecErrorBoundary.js';
import { OrchestrationStripHost } from '../../../features/orchestration/public.js';
import { activateTab } from '../../../entities/workspace-tab/model/state.js';
import { PlanWorkStrip } from '../../../features/plans/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleWorkspaceCanvasRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, plans, root, workspace } = ports;
  const split = workspace.hasWorkspaceSplit && workspace.workspaceSplit && workspace.splitWorkspaceTab && workspace.primaryWorkspaceTab
    ? {
      side: workspace.workspaceSplit.side,
      containerRef: workspace.containerRef,
      gridTemplateColumns: workspace.effectiveLeftWidth === null
        ? null
        : `minmax(${workspace.bounds.min}px, ${workspace.effectiveLeftWidth}px) 1px minmax(${workspace.bounds.min}px, 1fr)`,
      primary: {
        id: workspace.primaryWorkspaceTab.id,
        renderTabStrip: () => ports.render.renderWorkspaceTabStrip(
          workspace.primaryWorkspaceTabs,
          workspace.primaryWorkspaceTab!.id,
        ),
        renderContent: () => ports.render.renderWorkspaceTabContent(workspace.primaryWorkspaceTab!),
      },
      secondary: {
        id: workspace.splitWorkspaceTab.id,
        renderTabStrip: () => ports.render.renderWorkspaceTabStrip([workspace.splitWorkspaceTab!], workspace.splitWorkspaceTab!.id, false),
        renderContent: () => ports.render.renderWorkspaceTabContent(workspace.splitWorkspaceTab!),
      },
      renderPrimaryChrome: () => (
        <>
          {conversation.planWorkContext && !conversation.isPlanWorkStripDismissed(conversation.planWorkContext.planId) && (
            <PlanWorkStrip
              context={conversation.planWorkContext}
              onOpenPlan={(planId) => { void plans.openPlanInWorkspace(planId); }}
              onDismiss={() => conversation.dismissPlanWorkStrip(conversation.planWorkContext!.planId)}
            />
          )}
          <OrchestrationStripHost
            activeConversationId={workspace.primaryWorkspaceTab!.kind === 'chat'
              ? workspace.primaryWorkspaceTab!.sessionId
              : null}
            onOpenConversation={(conversationId) => { void conversation.openSavedConversation({ conversationId }); }}
            onOpenWorker={(worker) => {
              if (worker.conversationId) {
                void conversation.openSavedConversation({ conversationId: worker.conversationId });
                return;
              }
              workspace.setWorkspaceTabs((current) => activateTab(current, `worker-tab-${worker.id}`));
            }}
          />
          {root.planBaseDrift && root.planBaseDrift.threadId === workspace.activeThread?.id && (
            <p className="shrink-0 border-b border-border px-3 py-1.5 type-caption text-muted-foreground">
              Base moved since this plan was written ({root.planBaseDrift.plannedCommit.slice(0, 7)} to {root.planBaseDrift.currentCommit.slice(0, 7)}).
            </p>
          )}
        </>
      ),
      renderDivider: () => workspace.effectiveLeftWidth === null
        ? <div aria-hidden="true" className="bg-border" />
        : <WorkspaceSplitResizeHandle
            width={workspace.effectiveLeftWidth}
            bounds={workspace.bounds}
            onRequestWidth={workspace.requestResize}
          />,
    }
    : null;
  return (
    <WorkspaceScreen
      isLive={root.routeState.isLive}
      activeThreadId={workspace.activeThread?.id}
      activeTaskConversationId={root.taskRuntimeState.activeTaskConversationId}
      hasActiveThread={workspace.activeThread !== null}
      activeWorkspaceTabId={workspace.activeWorkspaceTab?.id ?? null}
      split={split}
      renderTaskChat={ports.render.renderLiveTaskChat}
      renderActiveWorkspaceTab={() => workspace.activeWorkspaceTab
        ? ports.render.renderWorkspaceTabContent(workspace.activeWorkspaceTab)
        : null}
      renderEmptyWorkspace={() => (
        <EmptyWorkspaceWelcome
          repositoryName={workspace.activeRepository?.name ?? null}
          branch={workspace.activeThread?.branch ?? null}
        />
      )}
      renderErrorBoundary={(resetKeys, content) => (
        <ExecErrorBoundary scope="center" resetKeys={resetKeys}>{content}</ExecErrorBoundary>
      )}
    />
  );
}
