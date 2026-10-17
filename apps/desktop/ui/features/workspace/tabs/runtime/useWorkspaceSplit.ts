import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  startTransition,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import {
  availableWorkspaceSplitWidth,
  clampWorkspaceSplitLeftWidth,
  getProtectedChatSplitBounds,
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

/**
 * Split panes whose chat pane keeps its opening width instead of shrinking
 * when the other pane, a rail, or the window changes.
 */
const CHAT_PROTECTING_SPLIT_KINDS: ReadonlySet<string> = new Set(['browser', 'computer', 'canvas', 'artifact']);

export interface WorkspaceSplitRuntime extends WorkspaceLayoutSelection {
  effectiveLeftWidth: number | null;
  /** Minimum width of the protected chat pane, or null when the split has none. */
  chatMinWidth: number | null;
  isResizable: boolean;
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
  const [openingWidth, setOpeningWidth] = useState<number | null>(null);
  const [resizedChatWidth, setResizedChatWidth] = useState<number | null>(null);
  const protectsChat = CHAT_PROTECTING_SPLIT_KINDS.has(selection.splitWorkspaceTab?.kind ?? '');
  const side = split?.side ?? 'right';
  // Protect chat at its opening width while reserving room for the other pane.
  const chatDefaultWidth = protectsChat && openingWidth !== null
    ? workspaceSplitLeftWidthForRatio(openingWidth, selection.workspaceSplitDefaultRatio)
    : null;
  const bounds = chatDefaultWidth === null
    ? getWorkspaceSplitBounds(containerWidth)
    : getProtectedChatSplitBounds(containerWidth, chatDefaultWidth, side);
  const chatWidth = resizedChatWidth ?? chatDefaultWidth;
  const preferredLeftWidth = protectsChat
    ? chatWidth === null ? null : side === 'right' ? chatWidth : availableWorkspaceSplitWidth(containerWidth) - chatWidth
    : workspaceSplitLeftWidthForRatio(containerWidth, leftRatio ?? selection.workspaceSplitDefaultRatio);
  const effectiveLeftWidth = containerWidth > 0 && preferredLeftWidth !== null
    ? clampWorkspaceSplitLeftWidth(preferredLeftWidth, bounds)
    : null;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!selection.hasWorkspaceSplit || !container) {
      setContainerWidth(0);
      setLeftRatio(null);
      setOpeningWidth(null);
      setResizedChatWidth(null);
      return;
    }

    const synchronize = (): void => {
      const width = container.clientWidth;
      // Observed on every frame of a rail or window animation. Marking it a
      // transition lets React drop stale widths instead of rendering each one.
      startTransition(() => setContainerWidth((current) => current === width ? current : width));
      // The viewport includes both rails, even while their CSS widths animate.
      // Capture it once so toggles cannot change the left pane's minimum.
      if (width > 0 && protectsChat) {
        setOpeningWidth((current) => current ?? container.ownerDocument.documentElement.clientWidth);
      } else if (!protectsChat) {
        setOpeningWidth(null);
        setResizedChatWidth(null);
      }
    };

    synchronize();
    const observer = new ResizeObserver(synchronize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selection.hasWorkspaceSplit, setContainerWidth, setLeftRatio, protectsChat]);

  const requestResize = useCallback((requested: number): void => {
    const width = containerRef.current?.clientWidth ?? containerWidth;
    if (protectsChat) {
      if (chatDefaultWidth === null) return;
      const nextBounds = getProtectedChatSplitBounds(width, chatDefaultWidth, side);
      const leftWidth = clampWorkspaceSplitLeftWidth(requested, nextBounds);
      // Store the chat pane's width so it survives rail toggles on either side.
      setResizedChatWidth(side === 'right' ? leftWidth : availableWorkspaceSplitWidth(width) - leftWidth);
      return;
    }
    const nextBounds = getWorkspaceSplitBounds(width);
    const nextWidth = clampWorkspaceSplitLeftWidth(requested, nextBounds);
    setLeftRatio(workspaceSplitRatioForLeftWidth(
      width, nextWidth, nextBounds,
    ));
  }, [chatDefaultWidth, containerWidth, protectsChat, setLeftRatio, side]);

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
    chatMinWidth: chatDefaultWidth,
    containerRef,
    effectiveLeftWidth,
    isResizable: bounds.max > bounds.min,
    requestResize,
  };
}
