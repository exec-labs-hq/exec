import { useCallback } from 'react';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useStudioWorkspace } from '../../runtime/workspace-context.js';

/**
 * Admits a tab's completed local edits to the host before the agent reads the canvas. A tab with no
 * live session has nothing unadmitted; a settle that cannot prove admission rejects.
 */
export function useCanvasTabSettle(): (tab: CanvasWorkspaceTab) => Promise<void> {
  const owner = useStudioWorkspace();
  return useCallback(async (tab) => { await owner.lookup(tab)?.settle(); }, [owner]);
}
