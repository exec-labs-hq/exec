import { useCallback, type Dispatch, type SetStateAction } from 'react';

import { closeTab, renameTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { renameHarnessConversation } from '../../../platform/tauri/harness/conversations.js';

interface UseWorkspaceTabLifecycleOptions {
  confirmLeave: () => Promise<boolean>;
  dismissWorkspaceTabs: (ids: readonly string[]) => Promise<boolean>;
  documentAgentTabId: string | null;
  invalidateConversationList: () => void;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  stopDocumentAgent: () => void;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsRef: { current: WorkspaceTabsState };
}

/** Closes workspace views and durably renames saved conversation tabs. */
export function useWorkspaceTabLifecycle({
  confirmLeave,
  dismissWorkspaceTabs,
  documentAgentTabId,
  invalidateConversationList,
  setRepositoryFlowError,
  setWorkspaceTabs,
  stopDocumentAgent,
  workspaceTabs,
  workspaceTabsRef,
}: UseWorkspaceTabLifecycleOptions): {
  closeWorkspaceTab: (id: string) => void;
  renameWorkspaceTab: (id: string, title: string) => void;
} {
  const closeWorkspaceTab = useCallback((id: string): void => {
    // A document an agent is writing cannot be dismissed: the turn has to be
    // stopped and the document put back first, and both need the tab to exist.
    // Closing is therefore a request to stop, and the second one closes it.
    if (documentAgentTabId === id) {
      stopDocumentAgent();
      return;
    }
    const tab = workspaceTabsRef.current.tabs.find((candidate) => candidate.id === id);
    const close = (): void => {
      void dismissWorkspaceTabs([id]).then((dismissed) => {
        if (dismissed) {
          setWorkspaceTabs((current) => closeTab(current, id));
        } else if (tab?.kind === 'browser') {
          setRepositoryFlowError("The browser tab is still open. Try closing it again.");
        }
      }).catch(() => {
        setRepositoryFlowError("The browser tab couldn't be closed. Try again.");
      });
    };
    if (tab?.kind === 'goal' && workspaceTabsRef.current.activeId === id) {
      void confirmLeave().then((mayLeave) => { if (mayLeave) close(); });
      return;
    }
    close();
  }, [confirmLeave, dismissWorkspaceTabs, documentAgentTabId, setWorkspaceTabs, stopDocumentAgent, workspaceTabsRef]);

  const renameWorkspaceTab = useCallback((id: string, title: string): void => {
    const tab = workspaceTabs.tabs.find((item) => item.id === id);
    if (!tab || tab.title === title) return;

    setWorkspaceTabs((current) => renameTab(current, id, title));
    if (tab.kind !== 'chat' || !tab.sessionId) return;

    void renameHarnessConversation(tab.sessionId, title)
      .then(invalidateConversationList)
      .catch(() => {
        // Do not leave a local title that did not commit to the conversation
        // store. The exact native failure is deliberately not rendered here.
        setWorkspaceTabs((current) => {
          const currentTab = current.tabs.find((item) => item.id === id);
          return currentTab?.title === title ? renameTab(current, id, tab.title) : current;
        });
        setRepositoryFlowError("The conversation title couldn't be saved. Try again.");
      });
  }, [invalidateConversationList, setRepositoryFlowError, setWorkspaceTabs, workspaceTabs]);

  return { closeWorkspaceTab, renameWorkspaceTab };
}
