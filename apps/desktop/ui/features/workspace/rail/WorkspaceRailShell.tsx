import { useCallback } from 'react';
import type { ReactNode } from 'react';

interface WorkspaceRailShellProps {
  onResizeWidth: (width: number) => void;
  header: ReactNode;
  children: ReactNode;
}

/** The persistent right-rail frame and its left-edge resize handle. */
export function WorkspaceRailShell({ onResizeWidth, header, children }: WorkspaceRailShellProps): React.JSX.Element {
  const startWidthDrag = useCallback((event: React.PointerEvent) => {
    event.preventDefault();
    const root = document.getElementById('root');
    if (root) root.dataset.resizing = 'true';
    const onMove = (moveEvent: PointerEvent): void => {
      const sideWidth = root ? parseFloat(getComputedStyle(root).getPropertyValue('--col-side')) || 260 : 260;
      const maxAvailable = Math.max(260, window.innerWidth - sideWidth - 540);
      const clampedMax = Math.min(640, maxAvailable);
      onResizeWidth(Math.min(clampedMax, Math.max(260, window.innerWidth - moveEvent.clientX)));
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
      if (root) delete root.dataset.resizing;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    document.body.style.cursor = 'col-resize';
  }, [onResizeWidth]);
  return (
    <aside className="relative flex min-h-0 flex-col border-l border-border bg-sidebar">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize files panel"
        onPointerDown={startWidthDrag}
        className="absolute -left-[3px] top-0 z-20 h-full w-1.5 cursor-col-resize after:absolute after:content-[''] after:inset-y-0 after:left-1/2 after:w-[3px] after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-text-primary/30"
      />
      {header}
      {children}
    </aside>
  );
}
