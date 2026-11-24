import { useCallback, type Dispatch, type SetStateAction } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import { openDraftMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

interface UseMarkdownTabCommandsOptions {
  activeThread: { id: string } | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** Opens a local Markdown draft in the active workspace without writing a file. */
export function useMarkdownTabCommands({
  activeThread,
  setRouteDirect,
  setWorkspaceTabs,
}: UseMarkdownTabCommandsOptions): { createMarkdownTab: () => void } {
  const createMarkdownTab = useCallback((): void => {
    if (!activeThread) {
      showErrorToast('Open a project before creating a Markdown file.', 'workspace:new-md');
      return;
    }
    setWorkspaceTabs((current) => openDraftMarkdownTab(current, activeThread.id));
    setRouteDirect('live');
  }, [activeThread, setRouteDirect, setWorkspaceTabs]);

  return { createMarkdownTab };
}
