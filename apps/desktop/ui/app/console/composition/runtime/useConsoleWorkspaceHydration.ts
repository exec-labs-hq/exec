import type { Dispatch, SetStateAction } from 'react';
import {
  useWorkspaceDiffTabHydration,
  useWorkspaceFileTabHydration,
} from '../../../../features/workspace/public.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

/** Hydrates restored file and diff tabs within the active workspace ownership. */
export function useConsoleWorkspaceHydration(
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>,
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>,
): void {
  const ports = {
    activeRepository: workspace.activeRepository,
    activeThread: workspace.activeThread,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceSplit: workspace.workspaceSplit,
    workspaceTabs: workspace.workspaceTabs,
  };
  useWorkspaceFileTabHydration({ ...ports, setRepositoryFlowError });
  useWorkspaceDiffTabHydration(ports);
}
