import { useCallback, useMemo, useRef, type SetStateAction } from 'react';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { PanelResourceKind } from '../model/resource-panel-types.js';
import type { TaskResourcePanelController } from './useTaskResourcePanel.js';

/**
 * A WorkspaceTabsState projection of the panel's open viewers. Existing tab commands (artifact draft
 * save and close) read and write this instead of workspace tabs, so they never touch project layout.
 */
export function usePanelWorkspaceTabs(controller: TaskResourcePanelController) {
  const latest = useRef(controller);
  latest.current = controller;
  const { entries, activeKey } = controller.state;
  const tabs = useMemo(() => entries.flatMap((entry) => (entry.tab ? [entry.tab] : [])), [entries]);
  const ref = useRef<WorkspaceTabsState>({ tabs, activeId: '' });
  ref.current = { tabs, activeId: entries.find((entry) => entry.key === activeKey)?.tab?.id ?? '' };

  const setWorkspaceTabs = useCallback((update: SetStateAction<WorkspaceTabsState>) => {
    const next = typeof update === 'function' ? update(ref.current) : update;
    const { state, patchTab } = latest.current;
    for (const tab of next.tabs) {
      const previous = ref.current.tabs.find((item) => item.id === tab.id);
      if (previous === tab) continue;
      const entry = state.entries.find((item) => item.tab?.id === tab.id);
      if (entry) patchTab(entry.key, () => tab);
    }
    ref.current = next;
  }, []);

  /** A tab created by a lifecycle command (a duplicated draft) joins the panel as an explicit open. */
  const place = useCallback((tab: WorkspaceTab, kind: PanelResourceKind, resourceId: string): string => {
    latest.current.adoptTab(tab, kind, resourceId);
    return tab.id;
  }, []);

  return { workspaceTabsRef: ref, setWorkspaceTabs, place };
}
