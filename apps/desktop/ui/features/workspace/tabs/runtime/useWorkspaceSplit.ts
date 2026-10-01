import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react';

import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import {
  clampWorkspaceSplitLeftWidth,
  getWorkspaceSplitBounds,
  selectWorkspaceLayout,
  workspaceSplitLeftWidthForRatio,
  workspaceSplitRatioForLeftWidth,
  type WorkspaceLayoutSelection,
  type WorkspaceSplit,
  type WorkspaceSplitBounds,
} from '../model/selectWorkspaceLayout.js';

export interface WorkspaceSplitStatePort {
  containerWidth: number;
  leftRatio: number | null;
  split: WorkspaceSplit | null;
  tabs: WorkspaceTabsState;
}

export interface WorkspaceSplitActionsPort {
  setContainerWidth: Dispatch<SetStateAction<number>>;
  setLeftRatio: Dispatch<SetStateAction<number | null>>;
  setSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
}

interface UseWorkspaceSplitOptions {
  actions: WorkspaceSplitActionsPort;
  state: WorkspaceSplitStatePort;
}

export interface WorkspaceSplitRuntime extends WorkspaceLayoutSelection {
  effectiveLeftWidth: number | null;
  bounds: WorkspaceSplitBounds;
  containerRef: React.RefObject<HTMLDivElement | null>;
  requestResize: (requested: number) => void;
}

/**
 * Connects root-owned split state to the center container's dimensions. A
 * missing pane closes the split, and a stopped split releases its observer.
 */
export function useWorkspaceSplit({ actions, state }: UseWorkspaceSplitOptions): WorkspaceSplitRuntime {
  const { containerWidth, leftRatio, split, tabs } = state;
  const { setContainerWidth, setLeftRatio, setSplit } = actions;
  const selection = selectWorkspaceLayout(tabs, split);
  const containerRef = useRef<HTMLDivElement>(null);
  const bounds = getWorkspaceSplitBounds(containerWidth);
  const effectiveLeftWidth = containerWidth > 0
    ? workspaceSplitLeftWidthForRatio(
      containerWidth,
      leftRatio ?? selection.workspaceSplitDefaultRatio,
      bounds,
    )
    : null;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!selection.hasWorkspaceSplit || !container) {
      setContainerWidth(0);
      setLeftRatio(null);
      return;
    }

    const synchronize = (): void => {
      const width = container.clientWidth;
      setContainerWidth((current) => current === width ? current : width);
    };

    synchronize();
    const observer = new ResizeObserver(synchronize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selection.hasWorkspaceSplit, setContainerWidth, setLeftRatio]);

  const requestResize = useCallback((requested: number): void => {
    const width = containerRef.current?.clientWidth ?? containerWidth;
    const nextBounds = getWorkspaceSplitBounds(width);
    const nextWidth = clampWorkspaceSplitLeftWidth(requested, nextBounds);
    setLeftRatio(workspaceSplitRatioForLeftWidth(width, nextWidth, nextBounds));
  }, [containerWidth, setLeftRatio]);

  useEffect(() => {
    if (split && (!selection.splitWorkspaceTab || selection.primaryWorkspaceTabs.length === 0)) {
      setSplit(null);
    } else if (split && selection.splitWorkspaceTab && selection.splitWorkspaceTab.id !== split.tabId) {
      // A grouped pane fell back to another tab; record it so state and view agree.
      setSplit({ ...split, tabId: selection.splitWorkspaceTab.id });
    }
  }, [selection.primaryWorkspaceTabs.length, selection.splitWorkspaceTab, setSplit, split]);

  return {
    ...selection,
    bounds,
    containerRef,
    effectiveLeftWidth,
    requestResize,
  };
}
