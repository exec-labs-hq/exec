import { useMemo } from 'react';
import { WorkspaceTabContentAdapter } from '../../../../features/workspace/public.js';
import { DetachedWindowPane } from '../../../../components/standalone-window/DetachedWindowPane.js';
import { writeWorkspaceFile } from '../../../../platform/tauri/files/content.js';
import { updateBrowserTabPage } from '../../../../entities/workspace-tab/model/browser-tabs.js';
import { updateDiffTab } from '../../../../entities/workspace-tab/model/diff-tabs.js';
import { updateEditTab } from '../../../../entities/workspace-tab/model/file-tabs.js';
import { updateMarkdownTab } from '../../../../entities/workspace-tab/model/markdown-tabs.js';
import { openOutputTab } from '../../../../entities/workspace-tab/model/output-tabs.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { useConsoleCanvasComposer } from '../runtime/useConsoleCanvasComposer.js';
import type { useConsoleComposerRuntime } from '../runtime/useConsoleComposerRuntime.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleDocumentRuntime } from '../runtime/useConsoleDocumentRuntime.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useConsoleReviewLauncher } from '../runtime/useConsoleReviewLauncher.js';
import type { useConsoleShellRuntime } from '../runtime/useConsoleShellRuntime.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';
import { TurnArtifactsProvider, TurnResourcesProvider, useForkContinuation } from '../../../../features/conversations/public.js';
import { canvasPreviewPort } from '../../../../features/studio/public.js';
import { useTurnArtifactsPort } from './useTurnArtifactsPort.js';
import { useTurnResourcesPort } from './useTurnResourcesPort.js';

interface WorkspaceTabContentRendererInput {
  canvasComposer: ReturnType<typeof useConsoleCanvasComposer>;
  composer: ReturnType<typeof useConsoleComposerRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  document: ReturnType<typeof useConsoleDocumentRuntime>;
  root: ReturnType<typeof useConsoleRootState>;
  review: ReturnType<typeof useConsoleReviewLauncher>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
}

/** Renders the active workspace tab through the final tab-content adapter. */
export function useWorkspaceTabContentRenderer({
  canvasComposer,
  composer: _composer,
  conversation,
  document,
  root,
  review,
  shell,
  workspace,
  workspaceCommands,
}: WorkspaceTabContentRendererInput) {
  const { forkToManaged, forkToTerminal } = useForkContinuation({
    activeRepositoryId: workspace.activeRepository?.id ?? null,
    activeThreadId: workspace.activeThread?.id ?? null,
    startNewHarnessChat: workspaceCommands.startNewHarnessChat,
    setComposerContext: conversation.setComposerContext,
    requestComposerFocus: () => conversation.setWorkspaceComposerFocusRequest((c: number) => c + 1),
    prefillTerminalAgentPrompt: workspaceCommands.prefillTerminalAgentPrompt,
    notifyError: (message) => shell.setRepositoryFlowError(message),
  });

  const turnArtifacts = useTurnArtifactsPort(workspace.activeThread?.id ?? null, workspaceCommands);
  const turnResources = useTurnResourcesPort(
    workspace.activeThread?.id ?? null, workspace.activeRepository?.id ?? null, shell.navigate, workspaceCommands.openCanvasTab,
  );
  const workspaceFileLinks = useMemo(() => ({
    openWorkspaceFile: workspaceCommands.openWorkspaceFile,
    resolveWorkspaceFileLink: workspaceCommands.resolveWorkspaceFileLink,
    openBrowserUrl: workspaceCommands.openBrowserUrl,
  }), [workspaceCommands.openBrowserUrl, workspaceCommands.openWorkspaceFile, workspaceCommands.resolveWorkspaceFileLink]);

  return (tab: WorkspaceTab, { editor, hideComposerInset = false }: {
    editor?: CanvasWorkspaceTab;
    hideComposerInset?: boolean;
  } = {}): React.JSX.Element => {
    const detachedKey = tab.detachedWindow;
    if (detachedKey) {
      return <DetachedWindowPane detail={tab.title} onReturn={() => void document.returnDetachedTab(detachedKey)} />;
    }
    const composerOwnsTab = !editor && !hideComposerInset && conversation.composerOwnerTab?.id === tab.id;
    return (
      <div className="h-full min-h-0" onPointerDownCapture={() => {
        if (editor) return;
        if (tab.kind === 'canvas') conversation.pinCanvas(tab.id);
        else if (!['terminal', 'browser', 'computer', 'output', 'artifact'].includes(tab.kind)) conversation.releaseCanvasPin();
      }}>
      <TurnArtifactsProvider value={turnArtifacts}>
      <TurnResourcesProvider value={turnResources}>
      <WorkspaceTabContentAdapter
        onCompose={(text) => {
          if (editor) {
            const synchronize = !editor.readOnly && conversation.canvasPromptEnabled;
            if (synchronize) conversation.pinCanvas(editor.id);
            const targetTabId = synchronize ? editor.id : conversation.draftContextId;
            conversation.postComposerDraftRequest({ targetTabId, text, preserveDraft: true });
            conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
            return;
          }
          if (tab.kind === 'canvas' && tab.readOnly) return;
          if (tab.kind === 'canvas' && conversation.canvasPromptEnabled) {
            conversation.pinCanvas(tab.id);
            conversation.postComposerDraftRequest({ targetTabId: tab.id, text, preserveDraft: true });
            conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
            return;
          }
          conversation.promptDestination?.onSelectConversation();
          conversation.activateWorkspaceTab(tab.id);
          // Artifact tabs never own the composer, so their draft belongs to the current prompt target.
          const targetTabId = tab.kind === 'artifact' ? conversation.draftContextId : tab.id;
          conversation.postComposerDraftRequest({ targetTabId, text, replace: true });
          conversation.setWorkspaceComposerFocusRequest((count) => count + 1);
        }}
        onSendMessage={(text) => {
          // Aim the composer at this chat before asking it to send, as Compose does for a draft.
          if (!editor) {
            conversation.promptDestination?.onSelectConversation();
            conversation.activateWorkspaceTab(tab.id);
          }
          conversation.postComposerSubmitRequest(text);
        }}
        tab={tab}
        isVisible={root.routeState.isLive}
        worktreePath={workspace.activeThread?.worktreePath ?? null}
        bottomInset={composerOwnsTab ? conversation.composerClearance.height + conversation.composerClearance.gap : 0}
        snapshots={root.restoredConversationSnapshots}
        resumeState={tab.kind === 'chat' && tab.sessionId ? root.conversationResumeStates[tab.sessionId] : undefined}
        onReconnect={async (conversationId) => { await conversation.resumeManagedConversation(conversationId); }}
        onStartNewChat={workspaceCommands.startNewHarnessChat}
        onCloseConversation={document.closeWorkspaceTab}
        onOpenConversation={(conversationId) => { void conversation.openSavedConversation({ conversationId }); }}
        onOpenOutput={(conversationId, output) => workspace.setWorkspaceTabs((current) => openOutputTab(current, {
          ...output,
          conversationId,
        }))}
        workspaceFileLinks={workspaceFileLinks}
        onOpenBrowserUrl={workspaceCommands.openBrowserUrl}
        onConversationStateChange={(conversationId, state) => {
          root.setHarnessConversationStates((current) => current[conversationId] === state
            ? current
            : { ...current, [conversationId]: state });
          if (['ready', 'idle', 'failed', 'closed'].includes(state)) void root.taskRuntimeState.refreshTasks();
        }}
        onSnapshotLoaded={(conversationId, snapshot) => {
          root.setRestoredConversationSnapshots((current) => ({ ...current, [conversationId]: snapshot }));
        }}
        onViewChanges={workspace.showGitChanges}
        onReviewChanges={review.openWorktreeReview}
        agentOwnedDocumentId={document.documentAgent.state.run?.tabId ?? null}
        documentResult={document.documentAgent.state.results[tab.id]}
        onMarkdownChange={(markdown, content) => workspace.setWorkspaceTabs((current) => (
          updateMarkdownTab(current, markdown.id, { content })
        ))}
        onMarkdownSave={document.saveMarkdownDocument}
        onEditDiagnosticsChange={(edit, hasErrors) => workspace.setWorkspaceTabs((current) => (
          updateEditTab(current, edit.path, { hasErrors })
        ))}
        onEditChange={(edit, content) => workspace.setWorkspaceTabs((current) => updateEditTab(current, edit.path, {
          content,
          dirty: content !== edit.savedContent,
        }))}
        onEditSave={async (edit) => {
          if (edit.content === null) return;
          const metadata = await writeWorkspaceFile(edit.path, edit.content, edit.metadata?.modifiedAt);
          workspace.setWorkspaceTabs((current) => updateEditTab(current, edit.path, {
            dirty: false,
            savedContent: edit.content,
            metadata,
          }));
          root.setChangesVersion((version) => version + 1);
        }}
        onDiffModeChange={(diff, mode) => workspace.setWorkspaceTabs((current) => (
          updateDiffTab(current, diff.path, { mode })
        ))}
        onDiffChange={(diff, content) => workspace.setWorkspaceTabs((current) => updateDiffTab(current, diff.path, {
          content,
          dirty: content !== diff.savedContent,
        }))}
        onDiffSave={async (diff) => {
          if (diff.content === null || diff.mode !== 'edit') return;
          await writeWorkspaceFile(diff.path, diff.content);
          workspace.setWorkspaceTabs((current) => updateDiffTab(current, diff.path, {
            dirty: false,
            savedContent: diff.content,
          }));
          root.setChangesVersion((version) => version + 1);
        }}
        onCloseTerminal={document.closeWorkspaceTab}
        terminalArtifacts={turnArtifacts}
        onOpenCanvas={workspaceCommands.openCanvasTab}
        editorPreview={tab.kind === 'canvas' ? canvasPreviewPort(tab, {
          tabs: workspace.workspaceTabs, setTabs: workspace.setWorkspaceTabs, returnWindow: (key) => void document.returnDetachedTab(key),
        }) : undefined}
        onActivateCanvas={(id) => {
          conversation.pinCanvas(id);
          if (workspace.hasWorkspaceSplit && workspace.splitWorkspaceTabs.some((item) => item.id === id)) {
            workspace.setWorkspaceSplit((current) => (current ? { ...current, tabId: id } : current));
            return;
          }
          conversation.activateWorkspaceTab(id);
        }}
        onCloseCanvas={document.closeWorkspaceTab}
        onPopOutCanvas={document.popOutWorkspaceTab}
        onReturnCanvas={workspaceCommands.returnCanvasTab}
        onIsCanvasFocused={conversation.isCanvasFocused}
        onCanvasFocusPrompt={tab.kind === 'canvas' && conversation.canvasPromptEnabled ? (intent) => canvasComposer.focusPrompt(tab, intent) : undefined}
        onOpenArtifact={workspaceCommands.openArtifactTab}
        onRenameArtifact={workspaceCommands.renameArtifactTab}
        onSaveArtifactDraft={workspaceCommands.saveArtifactDraft}
        onDuplicateArtifact={workspaceCommands.duplicateArtifactTab}
        onSelectArtifactVersion={workspaceCommands.selectArtifactVersion}
        onRestoreArtifactVersion={workspaceCommands.restoreArtifactVersion}
        onNavigate={shell.navigate}
        onBrowserPageChange={(tabId, page) => workspace.setWorkspaceTabs((current) => updateBrowserTabPage(current, tabId, page))}
        onForkToManaged={(harnessId, displayName) => {
          void forkToManaged(harnessId, displayName, tab);
        }}
        onForkToTerminal={(agent) => {
          void forkToTerminal(agent, tab);
        }}
      />
      </TurnResourcesProvider>
      </TurnArtifactsProvider>
      </div>
    );
  };
}
