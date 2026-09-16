import { useDestructiveWorkspaceActions } from '../../../../features/projects/public.js';
import {
  useDocumentWriteRuntime,
  useWorkspaceTabLifecycle,
} from '../../../../features/workspace/public.js';
import { closeTerminalThread } from '../../../../features/terminal/public.js';
import { unbindVoiceConversation } from '../../../../platform/tauri/voice.js';
import { getUnsavedWorkspaceChanges } from '../../../../entities/workspace-tab/model/unsaved-changes.js';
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
  composer,
  conversation,
  root,
  shell,
  workspace,
  workspaceCommands,
}: ConsoleDocumentRuntimeInput) {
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
  const destructive = useDestructiveWorkspaceActions({
    document: { settleForThreads: documentRuntime.documentAgentRef.current.settleForThreads },
    feedback: { setRepositoryFlowError: shell.setRepositoryFlowError },
    navigation: { confirmLeave: shell.confirmLeave, navigate: shell.navigate, setRouteDirect: root.setRouteDirect },
    operations: { runOperation: shell.runOperation },
    terminal: { closeThread: closeTerminalThread },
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
    confirmLeave: shell.confirmLeave,
    dismissWorkspaceTabs: workspaceCommands.dismissWorkspaceTabs,
    documentAgentTabId: documentRuntime.documentAgent.state.run?.tabId ?? null,
    invalidateConversationList: conversation.invalidateConversationList,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    stopDocumentAgent: documentRuntime.documentAgent.stop,
    workspaceTabs: workspace.workspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  return {
    ...destructive,
    ...documentRuntime,
    ...tabLifecycle,
    unsavedWorkspaceChanges,
  };
}
