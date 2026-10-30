import { WorkspaceScreen } from '../../../features/workspace/public.js';
import { WorkspaceSplitResizeHandle } from '../shell/WorkspaceSplitResizeHandle.js';
import { EmptyWorkspaceWelcome } from '../shell/EmptyWorkspaceWelcome.js';
import { ExecErrorBoundary } from '../shell/ExecErrorBoundary.js';
import { OrchestrationContextBarHost } from '../../../features/orchestration/public.js';
import { workspaceSplitGridColumns } from '../../../features/workspace/tabs/model/selectWorkspaceLayout.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { delegatedWorkerOpener } from './runtime/delegatedWorkerOpener.js';

export function ConsoleWorkspaceCanvasRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, root, workspace } = ports;
  const openWorker = delegatedWorkerOpener({
    activeThreadId: workspace.activeThread?.id ?? null,
    openSavedConversation: conversation.openSavedConversation,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
  });
  const split = workspace.hasWorkspaceSplit && workspace.workspaceSplit && workspace.splitWorkspaceTab && workspace.primaryWorkspaceTab
    ? {
      side: workspace.workspaceSplit.side,
      containerRef: workspace.containerRef,
      gridTemplateColumns: workspace.effectiveLeftWidth === null
        ? null
        : workspaceSplitGridColumns(
          workspace.workspaceSplit.side,
          workspace.effectiveLeftWidth,
          workspace.bounds,
          workspace.chatMinWidth,
        ),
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
        renderTabStrip: () => ports.render.renderWorkspaceTabStrip(
          workspace.splitWorkspaceTabs,
          workspace.splitWorkspaceTab!.id,
          false,
          (id) => {
            const selected = workspace.workspaceTabs.tabs.find((tab) => tab.id === id);
            if (selected?.kind === 'canvas') conversation.pinCanvas(id);
            else if (selected && !['terminal', 'browser', 'computer', 'output', 'artifact'].includes(selected.kind)) conversation.releaseCanvasPin();
            workspace.setWorkspaceSplit((current) => (current ? { ...current, tabId: id } : current));
          },
        ),
        renderContent: () => ports.render.renderWorkspaceTabContent(workspace.splitWorkspaceTab!),
      },
      renderPrimaryChrome: () => (
        <OrchestrationContextBarHost
              activeTab={workspace.primaryWorkspaceTab}
              activeConversationId={workspace.primaryWorkspaceTab!.kind === 'chat'
                ? workspace.primaryWorkspaceTab!.sessionId
                : null}
              onOpenConversation={(conversationId) => { void conversation.openSavedConversation({ conversationId }); }}
              onOpenWorker={openWorker}
        />
      ),
      renderDivider: () => workspace.effectiveLeftWidth === null || !workspace.isResizable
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
          onCompose={(text) => {
            conversation.postComposerDraftRequest({
              targetTabId: conversation.draftContextId, text, replace: true,
            });
            conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
          }}
          bottomInset={conversation.composerClearance.height + conversation.composerClearance.gap}
        />
      )}
      renderErrorBoundary={(resetKeys, content) => (
        <ExecErrorBoundary scope="center" resetKeys={resetKeys}>{content}</ExecErrorBoundary>
      )}
    />
  );
}
