import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { registerComposerDropZone } from '../../../platform/tauri/drop-zones.js';

export interface WorkspaceComposerDockProps {
  active: boolean;
  dockRef: RefObject<HTMLDivElement | null>;
  dockInsets: { left: number; right: number } | null;
  sidebarOpen: boolean;
  showRight: boolean;
  taskOrNoThread: boolean;
  hasDocument: boolean;
  renderTaskSurface: () => ReactNode;
  renderDocumentSurface: () => ReactNode;
  renderConversationSurface: () => ReactNode;
  /** Task-owned geometry: the dock hides (still mounted) or clears a right-hand panel. */
  presentation?: { hidden?: boolean; rightInset?: number };
}

/**
 * Owns the one docked composer anchor. Callers retain each mode's controller
 * and pass lazy slots so inactive composer modes never render.
 */
export function WorkspaceComposerDock({
  active,
  dockRef,
  dockInsets,
  sidebarOpen,
  showRight,
  taskOrNoThread,
  hasDocument,
  renderTaskSurface,
  renderDocumentSurface,
  renderConversationSurface,
  presentation,
}: WorkspaceComposerDockProps): React.JSX.Element | null {
  const zoneRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!active || !zoneRef.current) return;
    return registerComposerDropZone(zoneRef.current);
  }, [active]);

  if (!active) return null;

  const surface = taskOrNoThread
    ? renderTaskSurface()
    : hasDocument
      ? renderDocumentSurface()
      : renderConversationSurface();

  return (
    /* Workspace-owned voice anchor: follows the center column as either side
       panel opens, closes, or resizes. Visibility is not tied to window focus. */
    <div
      ref={dockRef}
      hidden={dockInsets === null || presentation?.hidden === true}
      style={dockInsets ? { left: dockInsets.left, right: dockInsets.right + (presentation?.rightInset ?? 0) } : undefined}
      className="pointer-events-none absolute bottom-0 z-20 flex min-w-0 flex-col items-center px-4 sm:px-6"
    >
      <div
        ref={zoneRef}
        className={
          'pointer-events-auto mx-auto flex w-full min-w-0 min-w-[min(100%,480px)] flex-col items-center ' +
          // Keep the prompt at a comfortable typing width instead of
          // letting it stretch across a bare center column. The cap steps
          // down as the side rails close: both rails open keeps the roomy
          // 860px, one open trims to 840px, and none open settles at 820px.
          (sidebarOpen && showRight
            ? 'max-w-[860px]'
            : sidebarOpen || showRight
              ? 'max-w-[840px]'
              : 'max-w-[820px]')
        }
      >
        {surface}
      </div>
    </div>
  );
}
