import { useMemo, type MutableRefObject } from 'react';

import { MAX_RETAINED_TERMINALS } from '../../../entities/workspace-tab/model/limits.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import {
  useTerminalTabRetention,
  type RetainedTerminalTab,
} from './useTerminalTabRetention.js';

interface UseRetainedTerminalTabsOptions {
  activeThreadId: string | null;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: MutableRefObject<Record<string, WorkspaceTabsState>>;
}

/**
 * Keeps open terminal tabs alive while their views are unmounted.
 *
 * Active-workspace terminals have retention priority. Background workspaces
 * fill only the remaining bounded capacity, without changing tab ownership.
 */
export function useRetainedTerminalTabs({
  activeThreadId,
  workspaceTabs,
  workspaceTabsByThreadRef,
}: UseRetainedTerminalTabsOptions): void {
  const retainedTabs = useMemo(() => {
    const activeTerminals: RetainedTerminalTab[] = [];
    const seen = new Set<string>();

    for (const tab of workspaceTabs.tabs) {
      if (tab.kind !== 'terminal') continue;
      const key = `${tab.threadId}:${tab.slotId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      activeTerminals.push({
        threadId: tab.threadId,
        slotId: tab.slotId,
        cwd: tab.cwd,
        launch: tab.launch,
      });
    }

    const backgroundTerminals: RetainedTerminalTab[] = [];
    for (const threadTabs of Object.values(workspaceTabsByThreadRef.current)) {
      for (const tab of threadTabs.tabs) {
        if (tab.kind !== 'terminal') continue;
        const key = `${tab.threadId}:${tab.slotId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        backgroundTerminals.push({
          threadId: tab.threadId,
          slotId: tab.slotId,
          cwd: tab.cwd,
          launch: tab.launch,
        });
      }
    }

    const cappedActive = activeTerminals.slice(-MAX_RETAINED_TERMINALS);
    const remainingSlots = MAX_RETAINED_TERMINALS - cappedActive.length;
    const cappedBackground = remainingSlots > 0 ? backgroundTerminals.slice(-remainingSlots) : [];
    return [...cappedActive, ...cappedBackground];
  }, [workspaceTabs.tabs, activeThreadId]);

  useTerminalTabRetention(retainedTabs);
}
