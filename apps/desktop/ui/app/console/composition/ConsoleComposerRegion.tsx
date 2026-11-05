import { ConsoleComposerSurface } from './ConsoleComposerSurface.js';
import { useConversationSwarm } from '../../../features/orchestration/public.js';
import { getHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { interruptHarnessSession, invokeHarnessCommand } from '../../../platform/tauri/harness/sessions.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { documentComposerStatus, visibleWorkspaceTabIds } from './model/document-composer-status.js';
import { canvasComposerStatus } from './model/canvas-composer-status.js';
import { selectOperationStatus } from './model/canvas-composer-target.js';

/** Supplies the one persistent dock from final runtime ports. */
export function ConsoleComposerRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { canvasComposer, composer, conversation, document, root, shell, taskPanel, askAbout, workspace, workspaceCommands } = ports;
  const promptDocument = conversation.promptDocument;
  const composerOwnerTab = conversation.composerOwnerTab;
  const promptCanvas = conversation.promptCanvas;
  // Swarm belongs to the chat a person is typing in. An agent's own chat has no switch of its own: it
  // is held to the chat that started it. A document request has no chat to switch.
  const delegatedChat = composerOwnerTab?.kind === 'chat' && composerOwnerTab.delegation !== undefined;
  const swarm = useConversationSwarm(
    composerOwnerTab?.kind === 'chat' && !delegatedChat ? composerOwnerTab.sessionId ?? null : null,
    root.currentUser?.id ?? null,
  );
  const offerSwarm = !promptDocument && !delegatedChat;
  const statusInput = {
    tabs: workspace.workspaceTabs.tabs,
    threadId: workspace.activeThread?.id ?? null,
    visibleTabIds: visibleWorkspaceTabIds({
      hasWorkspaceSplit: workspace.hasWorkspaceSplit,
      primaryWorkspaceTab: workspace.primaryWorkspaceTab,
      splitWorkspaceTab: workspace.splitWorkspaceTab,
      activeId: workspace.workspaceTabs.activeId,
    }),
    onOpen: conversation.activateWorkspaceTab,
    onOpenAgentSettings: () => shell.navigate('settings:agents'),
    onRestorePrompt: (instruction: string) => root.homeDraft.seedPendingComposerDraft(instruction, []),
  };
  const operationStatus = selectOperationStatus({
    canvas: canvasComposerStatus({ ...statusInput, agent: document.canvasAgent, targetTabId: promptCanvas?.id ?? null }),
    document: documentComposerStatus({ ...statusInput, agent: document.documentAgent, targetTabId: promptDocument?.id ?? null }),
    canvasRunning: document.canvasAgent.state.run !== null,
    documentRunning: document.documentAgent.state.run !== null,
  });
  return (
    <ConsoleComposerSurface
      active={root.routeState.isLive}
      dockRef={conversation.composerDockRef}
      dockInsets={conversation.composerDockInsets}
      taskPanel={{ hidden: taskPanel.hideComposer, rightInset: taskPanel.composerRightInset }}
      sidebarOpen={workspace.sidebarOpen}
      showRight={workspace.showRight}
      voiceMode={root.voice.status.voiceMode}
      hasTaskConversation={Boolean(root.taskRuntimeState.activeTaskConversationId)}
      hasActiveThread={workspace.activeThread !== null}
      task={{
        scopeId: conversation.activeTask?.scopeId ?? root.taskRuntimeState.taskState.scopeId,
        runtime: {
          ...composer.taskComposerRuntime,
          contextItems: askAbout.items,
          preferredHarnessId: askAbout.forkHarnessId,
          onRemoveContextItem: askAbout.remove,
          onContextCleared: askAbout.clear,
          onContextConsumed: askAbout.clear,
        },
      }}
      voice={{
        state: root.voice.status.sessionState,
        sessionId: root.voice.status.liveSessionId,
        muted: root.voice.status.muted,
        onMuteChange: root.voice.actions.setMuted,
        onActivate: () => void root.voice.actions.activate(),
        onOpenWork: () => shell.navigate('new'),
        onEscape: () => undefined,
      }}
      conversation={{
        documentTarget: promptDocument ? {
          tabId: promptDocument.id,
          title: promptDocument.title,
          busy: document.documentAgent.state.run !== null,
          ...(document.documentAgent.state.run ? { onStop: document.documentAgent.stop } : {}),
          onSubmit: async (input) => {
            if (!document.documentAgent.start({ ...input, tabId: promptDocument.id })) {
              throw new Error(document.documentAgent.state.run
                ? 'This document is already being edited.'
                : 'This document is no longer open.');
            }
          },
        } : null,
        canvasContextTabId: canvasComposer.canvasContextTabId,
        ...(offerSwarm ? { swarm } : {}),
        selectorAccessory: canvasComposer.selectorAccessory,
        mentionSource: canvasComposer.mentionSource,
        operationStatus,
        activeHarnessId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.harnessId : null,
        activeModelId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.selectedModelId : null,
        activeConversationId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
        isWorking: !promptDocument && composerOwnerTab?.kind === 'chat'
          && (root.harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'working'
            || root.harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'creating'),
        isUnavailable: root.storageHealth === 'stalled',
        onLoadModels: async (harnessId) => {
          if (!workspace.activeThread) throw new Error('Choose an active worktree before loading models.');
          return (await getHarnessModels(workspace.activeThread.id, harnessId)).models;
        },
        onEnsureSession: composer.ensureHarnessSession,
        onSubmitText: async (...args) => {
          await shell.recordThreadUse(args[3].binding.threadId);
          await canvasComposer.saveBeforeSend();
          return composer.submitHarnessText(...args);
        },
        onModelChange: (newModelId) => {
          if (!promptDocument && composerOwnerTab?.kind === 'chat' && composerOwnerTab.id) {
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
        draftRequest: conversation.draftRequest,
        draftContextId: conversation.draftContextId,
        onDraftRequestHandled: conversation.onDraftRequestHandled,
        submitRequest: conversation.submitRequest,
        sendFailure: conversation.sendFailure,
        onSendFailureHandled: conversation.onSendFailureHandled,
        onSubmitRequestHandled: conversation.onSubmitRequestHandled,
        contextItems: canvasComposer.contextItems,
        onRemoveContextItem: canvasComposer.onRemoveContextItem,
        onContextCleared: conversation.onContextCleared,
        onContextConsumed: canvasComposer.onContextConsumed,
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
        onSubmitToTerminalAgent: async (...args) => {
          if (workspace.activeThread) await shell.recordThreadUse(workspace.activeThread.id);
          await workspaceCommands.submitTerminalAgentPrompt(...args);
        },
        onSubmitToTerminalTab: async (...args) => {
          await shell.recordThreadUse(args[0].threadId);
          await workspaceCommands.submitTerminalTabPrompt(...args);
        },
      }}
    />
  );
}
