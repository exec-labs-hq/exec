import { RailResizeHandle } from '../../../components/layout/RailResizeHandle.js';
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
  return (
    <aside className="relative min-w-0 overflow-hidden bg-sidebar">
      <RailResizeHandle side="right" label="Resize files panel" width={width} onResizeWidth={onResizeWidth} />
      <div className="flex h-full min-h-0 flex-col" style={{ width: `var(--rail-right-visible, ${width}px)` }}>
        {header}
        {children}
      </div>
    </aside>
  );
}
