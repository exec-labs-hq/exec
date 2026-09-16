import { useCallback, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { addHarnessDraftChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

interface UseHarnessRecoveryCommandsOptions {
  activeThread: Thread | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** Starts a fresh empty harness draft after the previous session ends. */
export function useHarnessRecoveryCommands({
  activeThread,
  setRouteDirect,
  setWorkspaceTabs,
}: UseHarnessRecoveryCommandsOptions): {
  startNewHarnessChat: (harnessId: string, selectedModelId: string | null) => void;
} {
  /** The replacement keeps the selected harness/model but never transfers old text. */
  const startNewHarnessChat = useCallback((harnessId: string, selectedModelId: string | null): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => addHarnessDraftChat(current, {
      threadId: activeThread.id,
      harnessId,
      selectedModelId,
    }));
    setRouteDirect('live');
  }, [activeThread, setRouteDirect, setWorkspaceTabs]);

  return { startNewHarnessChat };
}
