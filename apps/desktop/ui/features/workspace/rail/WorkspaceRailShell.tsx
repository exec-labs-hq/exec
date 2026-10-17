import { useCallback } from 'react';
import { beginRailResize } from '../../../components/layout/beginRailResize.js';
import { RAIL_WIDTH } from '../../../components/layout/rail-width.js';
import type { ReactNode } from 'react';

interface WorkspaceRailShellProps {
  /** Content width in px. Fixed so the rail's content does not reflow while its column animates. */
  width: number;
  onResizeWidth: (width: number) => void;
  header: ReactNode;
  children: ReactNode;
}

/** The persistent right-rail frame and its left-edge resize handle. */
export function WorkspaceRailShell({ width, onResizeWidth, header, children }: WorkspaceRailShellProps): React.JSX.Element {
  const startWidthDrag = useCallback((event: React.PointerEvent) => {
    event.preventDefault();
    const root = document.getElementById('root');
    // Constant for the whole drag, so measure it once instead of on every move.
    const sideWidth = root ? parseFloat(getComputedStyle(root).getPropertyValue('--col-side')) || RAIL_WIDTH.default : RAIL_WIDTH.default;
    const maxAvailable = Math.max(RAIL_WIDTH.min, window.innerWidth - sideWidth - 540);
    const clampedMax = Math.min(RAIL_WIDTH.max, maxAvailable);
    beginRailResize({
      cssVar: '--right-width',
      widthFor: (moveEvent) => Math.min(clampedMax, Math.max(RAIL_WIDTH.min, window.innerWidth - moveEvent.clientX)),
      onCommit: onResizeWidth,
    });
  }, [onResizeWidth]);
  return (
    <aside className="relative min-w-0 overflow-hidden bg-sidebar">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize files panel"
        onPointerDown={startWidthDrag}
        className="absolute left-0 top-0 z-20 h-full w-1.5 cursor-col-resize after:absolute after:content-[''] after:inset-y-0 after:left-1/2 after:w-[3px] after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-primary/40"
      />
      <div className="flex h-full min-h-0 flex-col border-l border-border" style={{ width: `var(--right-width, ${width}px)` }}>
        {header}
        {children}
      </div>
    </aside>
  );
}
