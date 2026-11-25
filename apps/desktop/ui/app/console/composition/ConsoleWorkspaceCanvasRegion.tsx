import { WorkspaceScreen, workspaceSplitGridColumns } from '../../../features/workspace/public.js';
import { WorkspaceSplitResizeHandle } from '../shell/WorkspaceSplitResizeHandle.js';
import { EmptyWorkspaceWelcome } from '../shell/EmptyWorkspaceWelcome.js';
import { ExecErrorBoundary } from '../shell/ExecErrorBoundary.js';
import { OrchestrationContextBarHost } from '../../../features/orchestration/public.js';
import { ConsoleComposerRegion } from './ConsoleComposerRegion.js';
import { selectEditorChat } from './model/editor-chat.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { delegatedWorkerOpener } from './runtime/delegatedWorkerOpener.js';

export function ConsoleWorkspaceCanvasRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, root, workspace } = ports;
  const editorChat = root.taskRuntimeState.activeTaskConversationId ? null : selectEditorChat(workspace);
  const openWorker = delegatedWorkerOpener({
    activeThreadId: workspace.activeThread?.id ?? null,
    openSavedConversation: conversation.openSavedConversation,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
  });
  const selectSplitTab = (id: string): void => {
    const selected = workspace.workspaceTabs.tabs.find((tab) => tab.id === id);
    if (selected?.kind === 'canvas') conversation.pinCanvas(id);
    else if (selected && !['terminal', 'browser', 'computer', 'output', 'artifact'].includes(selected.kind)) conversation.releaseCanvasPin();
    workspace.setWorkspaceSplit((current) => (current ? { ...current, tabId: id } : current));
  };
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
          true,
          undefined,
          workspace.workspaceSplit?.side === 'left' ? 'right' : 'left',
        ),
        renderContent: () => ports.render.renderWorkspaceTabContent(workspace.primaryWorkspaceTab!),
      },
      secondary: {
        id: workspace.splitWorkspaceTab.id,
        renderTabStrip: () => ports.render.renderWorkspaceTabStrip(
          workspace.splitWorkspaceTabs,
          workspace.splitWorkspaceTab!.id,
          false,
          selectSplitTab,
          workspace.workspaceSplit?.side === 'left' ? 'left' : 'right',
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
      editor={editorChat ? {
        id: editorChat.editor.id,
        renderTabStrip: () => workspace.hasWorkspaceSplit
          ? ports.render.renderWorkspaceTabStrip(workspace.workspaceTabs.tabs, editorChat.editor.id, true, (id) => {
            const tab = workspace.workspaceTabs.tabs.find((item) => item.id === id);
            const inSplit = workspace.splitWorkspaceTabs?.some((item) => item.id === id)
              ?? (tab?.kind === 'canvas' || tab?.kind === 'artifact' || tab?.kind === 'browser');
            if (inSplit) {
              selectSplitTab(id);
              return;
            }
            workspace.setWorkspaceSplit(null);
            conversation.activateWorkspaceTab(id);
          })
          : null,
        renderContent: () => ports.render.renderWorkspaceTabContent(editorChat.editor, { hideComposerInset: true }),
      } : undefined}
      composer={root.taskRuntimeState.activeTaskConversationId ? undefined : <ConsoleComposerRegion ports={ports} editorChat={editorChat} />}
      renderTaskChat={(conversationId) => ports.render.renderLiveTaskChat(conversationId, (taskPanel, taskTranscript) => (
        <ConsoleComposerRegion ports={ports} taskPanel={taskPanel} taskTranscript={taskTranscript} />
      ))}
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
