import { ExecErrorBoundary } from '../shell/ExecErrorBoundary.js';
import { ConsoleComposerSurface } from './ConsoleComposerSurface.js';
import { useConversationSwarm } from '../../../features/orchestration/public.js';
import { CANVAS_CONTEXT_ID, canvasChatContext } from '../../../features/studio/public.js';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { getHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { interruptHarnessSession, invokeHarnessCommand } from '../../../platform/tauri/harness/sessions.js';
import type { TaskPanelPresentation } from '../../../features/tasks/public.js';
import type { EditorChatPresentation } from './model/editor-chat.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { VOICE_LABELS as voiceLabels } from '../../../features/voice/public.js';
import { documentComposerStatus, visibleWorkspaceTabIds } from './model/document-composer-status.js';
import { canvasComposerStatus } from './model/canvas-composer-status.js';
import { selectOperationStatus } from './model/canvas-composer-target.js';
import { useEditorChatVoice } from './runtime/useEditorChatVoice.js';

/** Supplies the one persistent dock from final runtime ports. */
export function ConsoleComposerRegion({ ports, editorChat, taskPanel = ports.taskPanel, taskTranscript }: {
  ports: ConsoleCompositionPorts;
  editorChat?: EditorChatPresentation | null;
  taskPanel?: TaskPanelPresentation;
  taskTranscript?: ReactNode;
}): React.JSX.Element {
  const { canvasComposer, composer, conversation, document, root, shell, askAbout, workspace, workspaceCommands } = ports;
  const editorVoice = useEditorChatVoice(editorChat, ports);
  const promptDocument = editorChat ? null : conversation.promptDocument;
  const unrelatedContext = editorChat != null && (editorChat.editor.readOnly || canvasComposer.canvasContextTabId !== editorChat.editor.id);
  const canSynchronizeEditor = editorChat && !editorChat.editor.readOnly && conversation.canvasPromptEnabled;
  const composerOwnerTab = conversation.composerOwnerTab;
  const promptCanvas = conversation.promptCanvas;
  const [removedCanvas, setRemovedCanvas] = useState<string | null>(null);
  const botCanvas = taskPanel.canvas;
  const canvasKey = botCanvas && botCanvas.accountId === root.currentUser?.id && botCanvas.conversationId === root.taskRuntimeState.activeTaskConversationId && root.routeState.isLive
    ? JSON.stringify([root.currentUser?.id, botCanvas.conversationId, botCanvas.projectId]) : null;
  useEffect(() => { setRemovedCanvas(null); }, [canvasKey]);
  const canvasItem = botCanvas && canvasKey && removedCanvas !== canvasKey
    ? canvasChatContext({ ...botCanvas, snapshot: null })
    : null;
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
  // The same talk action as the title bar, offered in both composers and named for the voice in use.
  const voice = root.voiceInputEnabled
    ? { live: root.voice.status.live, onToggle: () => void root.voice.actions.toggle(), labels: voiceLabels }
    : undefined;
  const activeTaskId = root.taskRuntimeState.activeTaskConversationId;
  const activePersonalBotId = activeTaskId && composer.taskComposerRuntime.activeTaskPurpose !== null
    ? activeTaskId : null;
  const taskReadOnly = Boolean(
    activeTaskId && conversation.activeTaskSnapshot?.binding.id === activeTaskId
      && conversation.activeTaskSnapshot.readOnly,
  );
  useLayoutEffect(() => {
    const uid = root.currentUser?.id;
    const next = uid && activePersonalBotId && canvasItem
      ? { accountId: uid, conversationId: activePersonalBotId, text: canvasItem.text }
      : null;
    composer.voiceDestination.setTaskVoiceContext?.(next);
    return () => { composer.voiceDestination.setTaskVoiceContext?.(null); };
  }, [root.currentUser?.id, activePersonalBotId, canvasItem, composer.voiceDestination]);
  const taskVoice = root.voiceInputEnabled && !taskReadOnly
    ? {
      live: root.voice.status.live,
      labels: voiceLabels,
      onToggle: () => {
        const uid = root.currentUser?.id;
        if (!root.voice.status.live && uid && activePersonalBotId) {
          composer.voiceDestination.setTaskVoiceContext?.(
            canvasItem ? { accountId: uid, conversationId: activePersonalBotId, text: canvasItem.text } : null,
          );
          composer.voiceDestination.chooseDestination?.({ kind: 'tasks', conversationId: activePersonalBotId });
        }
        void root.voice.actions.toggle();
      },
    }
    : undefined;
  const operationStatus = selectOperationStatus({
    canvas: canvasComposerStatus({ ...statusInput, agent: document.canvasAgent, targetTabId: promptCanvas?.id ?? null }),
    document: documentComposerStatus({ ...statusInput, agent: document.documentAgent, targetTabId: promptDocument?.id ?? null }),
    canvasRunning: document.canvasAgent.state.run !== null,
    documentRunning: document.documentAgent.state.run !== null,
  });
  return (
    <ConsoleComposerSurface
      active={root.routeState.isLive}
      taskTranscript={taskTranscript}
      editorChat={taskPanel.editor ?? (editorChat ? {
        projectId: JSON.stringify([root.currentUser?.id, editorChat.editor.threadId, editorChat.editor.projectId]),
        title: editorChat.editor.title,
        synced: Boolean(canSynchronizeEditor && !unrelatedContext),
        synchronize: canSynchronizeEditor ? () => {
          if (editorChat.chat) conversation.pinCanvas(editorChat.editor.id);
          else conversation.activateWorkspaceTab(editorChat.editor.id);
        } : undefined,
        renderTranscript: () => editorChat.chat ? (
          <ExecErrorBoundary scope="center" resetKeys={[editorChat.editor.projectId, editorChat.chat.id, editorChat.chat.sessionId]}>
            {ports.render.renderWorkspaceTabContent(editorChat.chat, { editor: editorChat.editor })}
          </ExecErrorBoundary>
        ) : null,
      } : undefined)}
      dockRef={conversation.composerDockRef}
      dockInsets={conversation.composerDockInsets}
      taskPanel={{ hidden: taskPanel.hideComposer, rightInset: taskPanel.composerRightInset }}
      hasTaskConversation={Boolean(root.taskRuntimeState.activeTaskConversationId)}
      hasActiveThread={workspace.activeThread !== null}
      task={{
        runtime: {
          ...composer.taskComposerRuntime,
          voice: taskVoice,
          contextItems: canvasItem ? [canvasItem, ...askAbout.items] : askAbout.items,
          preferredHarnessId: askAbout.forkHarnessId,
          onRemoveContextItem: (id) => {
            if (id === CANVAS_CONTEXT_ID) setRemovedCanvas(canvasKey);
            else askAbout.remove(id);
          },
          onContextCleared: () => {
            setRemovedCanvas(canvasKey);
            askAbout.clear();
          },
          onContextConsumed: askAbout.clear,
        },
      }}
      conversation={{
        density: editorChat ? 'compact' : undefined,
        placeholder: editorChat ? 'Ask about this video…' : undefined,
        workspaceSelector: editorChat ? undefined : composer.promptDestination.workspaceSelector,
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
        canvasContextTabId: unrelatedContext ? null : canvasComposer.canvasContextTabId,
        ...(offerSwarm ? { swarm } : {}),
        selectorAccessory: unrelatedContext ? null : canvasComposer.selectorAccessory,
        mentionSource: unrelatedContext ? null : canvasComposer.mentionSource,
        operationStatus,
        activeHarnessId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.harnessId : null,
        activeModelId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.selectedModelId : null,
        activeConversationId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
        isWorking: !promptDocument && composerOwnerTab?.kind === 'chat'
          && (root.harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'working'
            || root.harnessConversationStates[composerOwnerTab.sessionId ?? ''] === 'creating'),
        isUnavailable: root.storageHealth === 'stalled',
        onLoadModels: async (harnessId) => {
          if (!workspace.activeThread) throw new Error('Choose an active workspace before loading models.');
          return (await getHarnessModels(workspace.activeThread.id, harnessId)).models;
        },
        onEnsureSession: composer.ensureHarnessSession,
        ...(!delegatedChat ? { onKeepChatEngineChange: composer.updateConversationEngine } : {}),
        onSubmitText: async (...args) => {
          await shell.recordThreadUse(args[3].binding.threadId);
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
        contextItems: unrelatedContext ? conversation.contextItems : canvasComposer.contextItems,
        onRemoveContextItem: unrelatedContext ? conversation.onRemoveContextItem : canvasComposer.onRemoveContextItem,
        onContextCleared: conversation.onContextCleared,
        onContextConsumed: unrelatedContext ? conversation.onContextConsumed : canvasComposer.onContextConsumed,
        onInitialTextApplied: conversation.onInitialTextApplied,
        onInitialPastedTextAttachmentsApplied: conversation.onInitialPastedTextAttachmentsApplied,
        onInvokeCommand: async (conversationId, commandId, commandSlash, argumentText) => {
          await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
        },
        onInterrupt: async (conversationId) => { await interruptHarnessSession(conversationId); },
        voice: editorChat ? editorVoice : voice,
        onOpenAgentSettings: () => shell.navigate('settings:agents'),
        destination: editorChat ? undefined : conversation.promptDestination,
        terminalAgents: editorChat ? [] : conversation.promptTerminalAgents,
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
