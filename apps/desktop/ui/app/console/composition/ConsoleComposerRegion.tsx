import { ConsoleComposerSurface } from './ConsoleComposerSurface.js';
import { getHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { interruptHarnessSession, invokeHarnessCommand } from '../../../platform/tauri/harness/sessions.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

/** Supplies the one persistent dock from final runtime ports. */
export function ConsoleComposerRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { composer, conversation, document, root, shell, workspace, workspaceCommands } = ports;
  const promptDocument = conversation.promptDocument;
  const composerOwnerTab = conversation.composerOwnerTab;
  const documentRun = document.documentAgent.state.run;
  return (
    <ConsoleComposerSurface
      active={root.routeState.isLive}
      dockRef={conversation.composerDockRef}
      dockInsets={conversation.composerDockInsets}
      sidebarOpen={workspace.sidebarOpen}
      showRight={workspace.showRight}
      voiceMode={root.voice.status.voiceMode}
      hasTaskConversation={Boolean(root.taskRuntimeState.activeTaskConversationId)}
      hasActiveThread={workspace.activeThread !== null}
      task={{
        scopeId: conversation.activeTask?.scopeId ?? root.taskRuntimeState.taskState.scopeId,
        runtime: composer.taskComposerRuntime,
      }}
      document={promptDocument ? {
        id: promptDocument.id,
        props: {
          threadId: promptDocument.threadId,
          documentTitle: promptDocument.title,
          destination: conversation.promptDestination,
          phase: documentRun?.tabId === promptDocument.id ? documentRun.phase : null,
          activity: documentRun?.tabId === promptDocument.id ? documentRun.activity : null,
          startedAt: documentRun?.tabId === promptDocument.id ? documentRun.startedAt : null,
          busyElsewhere: documentRun !== null && documentRun?.tabId !== promptDocument.id,
          recovery: documentRun?.tabId === promptDocument.id ? documentRun.recovery : null,
          notice: document.documentAgent.state.notice?.tabId === promptDocument.id
            ? document.documentAgent.state.notice.message
            : null,
          canRevert: document.documentAgent.state.undo?.tabId === promptDocument.id
            && document.documentAgent.state.undo.path === promptDocument.path
            && promptDocument.content === promptDocument.savedContent,
          onSubmit: (input) => document.documentAgent.start({ ...input, tabId: promptDocument.id }),
          onStop: document.documentAgent.stop,
          onOpenBusyDocument: document.openDocumentAgentRun,
          onRevert: () => document.documentAgent.revert(promptDocument.id),
          onDismissNotice: document.documentAgent.dismissNotice,
          onOpenAgentSettings: () => shell.navigate('settings:agents'),
          onSubmitToTerminalTab: workspaceCommands.submitTerminalTabPrompt,
        },
      } : null}
      voice={{
        state: root.voice.status.sessionState,
        sessionId: root.voice.status.liveSessionId,
        muted: root.voice.status.muted,
        onMuteChange: root.voice.actions.setMuted,
        onActivate: () => void root.voice.actions.activate(),
        onOpenWork: () => shell.navigate('new'),
        onEscape: () => undefined,
      }}
      isPlanActive={workspace.activeWorkspaceTab?.kind === 'goal'}
      conversation={{
        activeHarnessId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.harnessId : null,
        activeModelId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.selectedModelId : null,
        activeConversationId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
        isWorking: composerOwnerTab?.kind === 'chat'
          && (root.harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'working'
            || root.harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'creating'),
        isUnavailable: root.storageHealth === 'stalled',
        onLoadModels: async (harnessId) => {
          if (!workspace.activeThread) throw new Error('Choose an active worktree before loading models.');
          return (await getHarnessModels(workspace.activeThread.id, harnessId)).models;
        },
        onEnsureSession: composer.ensureHarnessSession,
        onSubmitText: composer.submitHarnessText,
        onModelChange: (newModelId) => {
          if (composerOwnerTab?.kind === 'chat' && composerOwnerTab.id) {
            workspace.setWorkspaceTabs((current) => ({
              ...current,
              tabs: current.tabs.map((tab) => tab.id === composerOwnerTab.id
                ? { ...tab, selectedModelId: newModelId }
                : tab),
            }));
          }
        },
        initialText: conversation.initialText,
        initialPastedTextAttachments: conversation.initialPastedTextAttachments,
        focusRequest: conversation.focusRequest,
        submitRequest: conversation.submitRequest,
        sendFailure: conversation.sendFailure,
        onSendFailureHandled: conversation.onSendFailureHandled,
        onSubmitRequestHandled: conversation.onSubmitRequestHandled,
        contextItems: conversation.contextItems,
        onRemoveContextItem: conversation.onRemoveContextItem,
        onContextCleared: conversation.onContextCleared,
        onContextConsumed: conversation.onContextConsumed,
        onInitialTextApplied: conversation.onInitialTextApplied,
        onInitialPastedTextAttachmentsApplied: conversation.onInitialPastedTextAttachmentsApplied,
        onInvokeCommand: async (conversationId, commandId, commandSlash, argumentText) => {
          await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
        },
        onInterrupt: async (conversationId) => { await interruptHarnessSession(conversationId); },
        onEnterVoice: root.voiceInputEnabled ? () => root.voice.actions.setVoiceMode(true) : undefined,
        onOpenAgentSettings: () => shell.navigate('settings:agents'),
        destination: conversation.promptDestination,
        terminalAgents: conversation.promptTerminalAgents,
        onSubmitToTerminalAgent: workspaceCommands.submitTerminalAgentPrompt,
        onSubmitToTerminalTab: workspaceCommands.submitTerminalTabPrompt,
      }}
    />
  );
}
