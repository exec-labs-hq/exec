import { useCallback, useEffect, useRef } from 'react';
import { useDestructiveWorkspaceActions } from '../../../../features/projects/public.js';
import {
  useDocumentWriteRuntime,
  useTabDetachHost,
  useWorkspaceTabLifecycle,
} from '../../../../features/workspace/public.js';
import { closeTerminalThread, suspendTerminalThread } from '../../../../features/terminal/public.js';
import { unbindVoiceConversation } from '../../../../platform/tauri/voice.js';
import { CANVAS_COPY, projectLabel, projectNoun, RenameBusyError, reportCloseFailure } from '../../../../features/studio/public.js';
import { getUnsavedWorkspaceChanges } from '../../../../entities/workspace-tab/model/unsaved-changes.js';
import { settleCanvasForClose } from '../model/canvas-close.js';
import { useConsoleCanvasAgent } from './useConsoleCanvasAgent.js';
import type { useConsoleComposerRuntime } from './useConsoleComposerRuntime.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceCommands } from './useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleDocumentRuntimeInput {
  composer: ReturnType<typeof useConsoleComposerRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
}

/** Composes the final document write and destructive-action ports for the shell. */
export function useConsoleDocumentRuntime({
  composer: _composer,
  conversation,
  root,
  shell,
  workspace,
  workspaceCommands,
}: ConsoleDocumentRuntimeInput) {
  const mounted = useRef(true);
  const account = useRef({ id: root.currentUser?.id ?? null });
  const accountId = root.currentUser?.id ?? null;
  if (account.current.id !== accountId) account.current = { id: accountId };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const unsavedWorkspaceChanges = getUnsavedWorkspaceChanges(
    workspace.workspaceTabs,
    workspace.activeThread?.worktreePath ?? null,
  );
  const documentRuntime = useDocumentWriteRuntime({
    actions: {
      activeThreadId: workspace.activeThreadId,
      activeThreadIdRef: workspace.activeThreadIdRef,
      openThreadWorkspace: workspace.openThreadWorkspace,
      setChangesVersion: root.setChangesVersion,
      setFilesVersion: root.setFilesVersion,
    },
    tabs: { current: workspace.workspaceTabsRef, setCurrent: workspace.setWorkspaceTabs },
  });
  const { canvasAgent, canvasAgentRef } = useConsoleCanvasAgent({
    workspaceTabsRef: workspace.workspaceTabsRef,
    accountId: root.currentUser?.id ?? null,
  });
  const destructive = useDestructiveWorkspaceActions({
    document: {
      // A live Canvas run stops before its replica entry is closed.
      settleForThreads: async (threadIds) =>
        (await documentRuntime.documentAgentRef.current.settleForThreads(threadIds))
        && (await canvasAgentRef.current.settleForThreads(threadIds))
        && workspaceCommands.settleCanvasThreads(threadIds),
    },
    feedback: { setRepositoryFlowError: shell.setRepositoryFlowError },
    navigation: { goHomeForNewWork: shell.goHomeForNewWork },
    operations: { runOperation: shell.runOperation },
    terminal: { closeThread: closeTerminalThread, suspendThread: suspendTerminalThread },
    voice: { release: root.voice.actions.release, unbindConversation: unbindVoiceConversation },
    workspace: {
      activeThreadId: workspace.activeThreadId,
      activeThreadIdRef: workspace.activeThreadIdRef,
      setActiveThreadId: workspace.setActiveThreadId,
      setTabs: workspace.setWorkspaceTabs,
      setValue: root.setWorkspace,
      tabs: workspace.workspaceTabs,
      tabsByThreadRef: workspace.workspaceTabsByThreadRef,
      tabsRef: workspace.workspaceTabsRef,
      value: root.workspace,
    },
  });
  const tabLifecycle = useWorkspaceTabLifecycle({
    dismissWorkspaceTabs: workspaceCommands.dismissWorkspaceTabs,
    documentAgentTabId: documentRuntime.documentAgent.state.run?.tabId ?? null,
    invalidateConversationList: conversation.invalidateConversationList,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    stopDocumentAgent: documentRuntime.documentAgent.stop,
    workspaceTabs: workspace.workspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  const { detachTab: detachWorkspaceTab, returnTab: returnDetachedTab } = useTabDetachHost({
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
    updateThreadTabs: workspace.stageWorkspaceTabsForThread,
    tabs: workspace.workspaceTabs.tabs,
    worktreePath: workspace.activeThread?.worktreePath ?? null,
    onError: shell.setRepositoryFlowError,
  });
  const closeWorkspaceTab = useCallback((id: string): void => {
    const tab = workspace.workspaceTabsRef.current.tabs.find((item) => item.id === id);
    // A tab in its own window closes by coming home first; the window settles its content.
    if (tab?.detachedWindow) { void returnDetachedTab(tab.detachedWindow); return; }
    if (tab?.kind === 'artifact' && tab.draft) {
      // Unsaved drafts persist only when the person explicitly chooses Save or Keep as draft.
      const closeDraft = async (): Promise<void> => {
        const outcome = await workspaceCommands.closeArtifactDraft(id);
        if (outcome === 'closed') tabLifecycle.closeWorkspaceTab(id);
        else if (outcome === 'failed') {
          shell.setRepositoryFlowFailure('Artifact could not be closed. Try again.', closeDraft);
        }
      };
      void closeDraft();
      return;
    }
    if (tab?.kind !== 'canvas') { tabLifecycle.closeWorkspaceTab(id); return; }
    // A canvas in its own window is settled and closed there; ask it to come back first.
    if (tab.detached) { void workspaceCommands.returnCanvasTab(id); return; }
    const threadId = workspace.activeThreadIdRef.current;
    const accountScope = account.current;
    let ownsClose = workspaceCommands.captureCanvasTabClose(id);
    const isCurrent = () => mounted.current && account.current === accountScope
      && workspace.activeThreadIdRef.current === threadId
      && workspace.workspaceTabsRef.current.tabs.some(current => current.id === id
        && current.kind === 'canvas' && current.projectId === tab.projectId && current.threadId === tab.threadId);
    let failureMessage = `${projectLabel(tab)} could not be closed. Try again.`;
    const performClose = async (): Promise<void> => {
      if (!isCurrent() || !ownsClose()) return;
      const decision = await settleCanvasForClose({
        agent: canvasAgentRef.current, tab, confirm: (message) => window.confirm(message),
      });
      if (!isCurrent() || !ownsClose() || decision === 'cancelled') return;
      if (decision === 'stuck') { failureMessage = CANVAS_COPY.closing; throw new Error(failureMessage); }
      if (tab.draft) {
        // Unsaved drafts persist only when the person explicitly chooses Save.
        const outcome = await workspaceCommands.closeCanvasDraft(id);
        if (outcome === 'cancelled') return;
        if (outcome === 'failed') throw new Error(failureMessage);
      } else if (!(await workspaceCommands.closeCanvasTab(id))) throw new Error(failureMessage);
      // Native completion belongs to the captured thread, including its inactive persisted cache.
      if (!mounted.current || account.current !== accountScope || !ownsClose()) return;
      if (!workspace.reconcileCanvasTabClose(threadId, tab)) return;
      if (workspace.activeThreadIdRef.current === threadId && conversation.isCanvasFocused(id))
        conversation.releaseCanvasPin();
    };
    void performClose().catch((error) => {
      reportCloseFailure('close-tab', error);
      if (isCurrent()) shell.setRepositoryFlowFailure(failureMessage, async () => {
        // A failed draft operation may readmit its pane; an explicit retry captures that owner.
        ownsClose = workspaceCommands.captureCanvasTabClose(id);
        await performClose();
      });
    });
  }, [returnDetachedTab, canvasAgentRef, conversation.isCanvasFocused, conversation.releaseCanvasPin, shell.setRepositoryFlowFailure,
    tabLifecycle.closeWorkspaceTab, workspace.reconcileCanvasTabClose, workspace.workspaceTabsRef,
    workspace.activeThreadIdRef,
    workspaceCommands.closeArtifactDraft, workspaceCommands.closeCanvasTab, workspaceCommands.closeCanvasDraft, workspaceCommands.returnCanvasTab,
    workspaceCommands.captureCanvasTabClose]);
  const popOutWorkspaceTab = useCallback((id: string): void => {
    const tab = workspace.workspaceTabsRef.current.tabs.find((item) => item.id === id);
    if (tab?.kind !== 'canvas') return;
    void (async () => {
      const decision = await settleCanvasForClose({
        agent: canvasAgentRef.current, tab, confirm: (message) => window.confirm(message),
        action: 'open it in a new window',
      });
      if (decision === 'cancelled') return;
      if (decision === 'stuck') { shell.setRepositoryFlowError(CANVAS_COPY.closing); return; }
      await workspaceCommands.popOutCanvasTab(id);
    })().catch(() => shell.setRepositoryFlowError('Canvas could not be opened in a new window. Try again.'));
  }, [canvasAgentRef, shell.setRepositoryFlowError, workspace.workspaceTabsRef, workspaceCommands.popOutCanvasTab]);
  const renameWorkspaceTab = useCallback((id: string, title: string): void => {
    const tab = workspace.workspaceTabsRef.current.tabs.find((item) => item.id === id);
    if (tab?.kind === 'artifact') {
      void workspaceCommands.renameArtifactTab(id, title)
        .catch(() => shell.setRepositoryFlowError('The artifact title could not be saved. Try again.'));
      return;
    }
    if (tab?.kind !== 'canvas') { tabLifecycle.renameWorkspaceTab(id, title); return; }
    void workspaceCommands.renameCanvasTab(id, title)
      .catch((error: unknown) => shell.setRepositoryFlowError(
        error instanceof RenameBusyError ? error.message : `The ${projectNoun(tab)} title could not be saved. Try again.`));
  }, [shell.setRepositoryFlowError, tabLifecycle.renameWorkspaceTab,
    workspace.workspaceTabsRef, workspaceCommands.renameArtifactTab, workspaceCommands.renameCanvasTab]);
  return {
    ...destructive,
    ...documentRuntime,
    canvasAgent,
    ...tabLifecycle,
    closeWorkspaceTab,
    popOutWorkspaceTab,
    detachWorkspaceTab,
    returnDetachedTab,
    renameWorkspaceTab,
    unsavedWorkspaceChanges,
  };
}
